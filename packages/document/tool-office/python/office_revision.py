"""Tracked-change editing for Word documents.

Reads one JSON request from stdin and writes one JSON result to stdout:

    {"input": "in.docx", "output": "out.docx", "author": "Delta",
     "operations": [{"op": "replace", "find": "old", "replace": "new"},
                    {"op": "insert_after", "find": "anchor", "text": "added"},
                    {"op": "delete", "find": "remove me"},
                    {"op": "accept_all"} | {"op": "reject_all"}]}

Every text edit is recorded as a Word revision (w:ins / w:del) with the
declared author, so a reviewer can accept or reject it. Formatting comes from
the run that held the matched text. The input file is never modified.
"""

import copy
import json
import sys
from datetime import datetime, timezone

from docx import Document
from docx.oxml.ns import qn

W_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"


def _now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


def _paragraph_elements(document):
    body = document.element.body
    return body.iter(qn("w:p"))


def _run_properties(paragraph_element):
    """Return the rPr of the first run carrying formatting, if any."""
    for run in paragraph_element.iter(qn("w:r")):
        properties = run.find(qn("w:rPr"))
        if properties is not None:
            return copy.deepcopy(properties)
    return None


def _make_run(text, properties, is_deleted):
    from docx.oxml import OxmlElement

    element = OxmlElement("w:r")
    if properties is not None:
        element.append(copy.deepcopy(properties))
    content = OxmlElement("w:delText" if is_deleted else "w:t")
    content.set(qn("xml:space"), "preserve")
    content.text = text
    element.append(content)
    return element


def _revision(paragraph, kind, author, timestamp):
    from docx.oxml import OxmlElement

    wrapper = OxmlElement(f"w:{kind}")
    wrapper.set(qn("w:id"), str(_next_revision_id()))
    wrapper.set(qn("w:author"), author)
    wrapper.set(qn("w:date"), timestamp)
    return wrapper


_revision_counter = [1000]


def _next_revision_id() -> int:
    _revision_counter[0] += 1
    return _revision_counter[0]


def _remaining_revision_ids(document) -> None:
    """Continue ids after any revision already stored in the document."""
    highest = 0
    for element in document.element.body.iter():
        value = element.get(qn("w:id"))
        if value is not None and value.isdigit():
            highest = max(highest, int(value))
    _revision_counter[0] = highest


def _rewrite_paragraph(paragraph, find, replacement, mode, author, timestamp):
    """Replace the first plain-text occurrence inside one paragraph.

    The paragraph's runs are flattened to text segments; the matched span is
    rebuilt as tracked deletion plus tracked insertion, and everything outside
    the span keeps its original runs.
    """
    # A paragraph that already carries revisions is left untouched: rewriting
    # it would flatten earlier w:ins/w:del wrappers. Apply one text edit per
    # paragraph per invocation, or accept/reject first.
    if any(True for _ in paragraph.iter(qn("w:ins"))) or any(True for _ in paragraph.iter(qn("w:del"))):
        return False

    runs = [run for run in paragraph.iter(qn("w:r"))]
    texts = []
    offsets = []
    position = 0
    for run in runs:
        text = "".join(node.text or "" for node in run.iter(qn("w:t")))
        offsets.append((position, position + len(text), run))
        texts.append(text)
        position += len(text)
    full = "".join(texts)
    start = full.find(find)
    if start < 0:
        return False
    end = start + len(find)
    properties = None
    for run in runs:
        if run.find(qn("w:rPr")) is not None:
            properties = copy.deepcopy(run.find(qn("w:rPr")))
            break
    anchor = None
    for low, high, run in offsets:
        if low <= start < high:
            anchor = run
            break
    if anchor is None:
        return False
    before = full[:start]
    after = full[end:]
    parent = anchor.getparent()
    insert_at = list(parent).index(anchor)
    for run in runs:
        run.getparent().remove(run)
    built = []
    if before:
        built.append(_make_run(before, properties, False))
    if mode in ("replace", "delete"):
        deletion = _revision(paragraph, "del", author, timestamp)
        deletion.append(_make_run(find, properties, True))
        built.append(deletion)
    elif mode == "insert_after":
        built.append(_make_run(find, properties, False))
    if mode == "replace" and replacement:
        insertion = _revision(paragraph, "ins", author, timestamp)
        insertion.append(_make_run(replacement, properties, False))
        built.append(insertion)
    if mode == "insert_after" and replacement:
        insertion = _revision(paragraph, "ins", author, timestamp)
        insertion.append(_make_run(replacement, properties, False))
        built.append(insertion)
    if after:
        built.append(_make_run(after, properties, False))
    for element in built:
        parent.insert(insert_at, element)
        insert_at += 1
    return True


COMMENT_CONTENT_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml"


def _comments_part(document):
    from docx.opc.constants import RELATIONSHIP_TYPE as RT

    try:
        return document.part.part_related_by(RT.COMMENTS)
    except KeyError:
        return None


def _comments(document):
    """Every stored comment with its author, date, and text."""
    part = _comments_part(document)
    if part is None:
        return []
    from docx.oxml import parse_xml

    root = parse_xml(part.blob)
    return [
        {
            "id": int(comment.get(qn("w:id")) or 0),
            "author": comment.get(qn("w:author")) or "",
            "date": comment.get(qn("w:date")) or "",
            "text": "".join(node.text or "" for node in comment.iter(qn("w:t"))),
        }
        for comment in root.iter(qn("w:comment"))
    ]


def _add_comment(document, find, text, author, timestamp):
    """Anchor a new comment around the first run containing find."""
    from xml.sax.saxutils import escape

    from docx.opc.constants import RELATIONSHIP_TYPE as RT
    from docx.opc.packuri import PackURI
    from docx.opc.part import Part
    from docx.oxml import parse_xml
    from docx.oxml.ns import nsdecls
    from lxml import etree

    target = None
    for paragraph in document.element.body.iter(qn("w:p")):
        for run in paragraph.iter(qn("w:r")):
            if find in "".join(node.text or "" for node in run.iter(qn("w:t"))):
                target = run
                break
        if target is not None:
            break
    if target is None:
        return False
    part = _comments_part(document)
    if part is None:
        root = parse_xml(f'<w:comments {nsdecls("w")}/>')
        part = Part(PackURI("/word/comments.xml"), COMMENT_CONTENT_TYPE, b"", document.part.package)
        document.part.relate_to(part, RT.COMMENTS)
    else:
        root = parse_xml(part.blob)
    next_id = max([int(comment.get(qn("w:id")) or 0) for comment in root.iter(qn("w:comment"))] + [0]) + 1
    root.append(parse_xml(
        f'<w:comment {nsdecls("w")} w:id="{next_id}" w:author="{escape(author)}" w:date="{timestamp}">'
        f'<w:p><w:r><w:t xml:space="preserve">{escape(text)}</w:t></w:r></w:p></w:comment>'
    ))
    part._blob = etree.tostring(root, xml_declaration=True, encoding="UTF-8", standalone=True)
    parent = target.getparent()
    index = list(parent).index(target)
    parent.insert(index, parse_xml(f'<w:commentRangeStart {nsdecls("w")} w:id="{next_id}"/>'))
    parent.insert(index + 2, parse_xml(f'<w:commentRangeEnd {nsdecls("w")} w:id="{next_id}"/>'))
    parent.insert(index + 3, parse_xml(f'<w:r {nsdecls("w")}><w:commentReference w:id="{next_id}"/></w:r>'))
    return True


def _accept_all(document):
    body = document.element.body
    for deletion in list(body.iter(qn("w:del"))):
        parent = deletion.getparent()
        if parent is not None:
            parent.remove(deletion)
    for insertion in list(body.iter(qn("w:ins"))):
        parent = insertion.getparent()
        index = list(parent).index(insertion)
        for child in list(insertion):
            parent.insert(index, child)
            index += 1
        parent.remove(insertion)


def _reject_all(document):
    body = document.element.body
    for insertion in list(body.iter(qn("w:ins"))):
        parent = insertion.getparent()
        if parent is not None:
            parent.remove(insertion)
    for deletion in list(body.iter(qn("w:del"))):
        parent = deletion.getparent()
        if parent is None:
            continue
        index = list(parent).index(deletion)
        for child in list(deletion):
            for text in child.iter(qn("w:delText")):
                text.tag = qn("w:t")
            parent.insert(index, child)
            index += 1
        parent.remove(deletion)


def main() -> int:
    request = json.load(sys.stdin)
    source = request["input"]
    destination = request["output"]
    author = request.get("author", "Delta")
    timestamp = _now()
    document = Document(source)
    _remaining_revision_ids(document)
    applied = []
    for operation in request["operations"]:
        kind = operation["op"]
        if kind in ("accept_all", "reject_all"):
            _accept_all(document) if kind == "accept_all" else _reject_all(document)
            applied.append({"op": kind})
            continue
        if kind == "list_comments":
            applied.append({"op": kind})
            continue
        if kind == "add_comment":
            matched = _add_comment(document, operation["find"], operation["text"], author, timestamp)
            applied.append({"op": kind, "find": operation["find"], "matched": matched})
            continue
        find = operation["find"]
        if kind == "replace":
            mode, replacement = "replace", operation.get("replace", "")
        elif kind == "insert_after":
            mode, replacement = "insert_after", operation["text"]
        elif kind == "delete":
            mode, replacement = "delete", ""
        else:
            raise SystemExit(f"unsupported operation: {kind}")
        matched = False
        for paragraph in _paragraph_elements(document):
            if _rewrite_paragraph(paragraph, find, replacement, mode, author, timestamp):
                matched = True
                break
        applied.append({"op": kind, "find": find, "matched": matched})
    document.save(destination)
    json.dump({"status": "ok", "author": author, "applied": applied, "comments": _comments(document)}, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
