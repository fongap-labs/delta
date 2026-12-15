"""PDF page and text operations with a bounded text result.

Reads one JSON request from stdin and writes one JSON result to stdout:

    {"mode": "merge", "input": "a.pdf", "extra": ["b.pdf"], "output": "merged.pdf"}
    {"mode": "extract", "input": "a.pdf", "pages": "1-3,5", "output": "part.pdf"}
    {"mode": "text", "input": "a.pdf", "pages": "1-2"}

Merge and extract write a new file and never modify their inputs. Text mode
returns the extracted text with a bounded length.
"""

import json
import sys

from pypdf import PdfReader, PdfWriter

MAX_TEXT_CHARS = 20000


def _pages(spec, total):
    """Resolve a page specification like '1-3,5' to zero-based indexes."""
    if not spec:
        return list(range(total))
    indexes = []
    for part in spec.split(","):
        piece = part.strip()
        if not piece:
            continue
        if "-" in piece:
            start, end = piece.split("-", 1)
            indexes.extend(range(int(start) - 1, int(end)))
        else:
            indexes.append(int(piece) - 1)
    for index in indexes:
        if index < 0 or index >= total:
            raise SystemExit(f"page {index + 1} is outside the document's {total} pages")
    return indexes


def main() -> int:
    request = json.load(sys.stdin)
    mode = request["mode"]
    if mode == "text":
        reader = PdfReader(request["input"])
        indexes = _pages(request.get("pages"), len(reader.pages))
        extracted = [(index, reader.pages[index].extract_text() or "") for index in indexes]
        text = "\n".join(value for _, value in extracted)
        # A page without a text layer is likely scanned: report it so the caller
        # renders it for visual understanding instead of treating it as empty.
        empty_pages = [index + 1 for index, value in extracted if value.strip() == ""]
        truncated = len(text) > MAX_TEXT_CHARS
        json.dump({"status": "ok", "mode": mode, "pages": [index + 1 for index in indexes],
                   "text": text[:MAX_TEXT_CHARS], "truncated": truncated,
                   "emptyPages": empty_pages}, sys.stdout)
        sys.stdout.write("\n")
        return 0
    writer = PdfWriter()
    if mode == "merge":
        sources = [request["input"], *request.get("extra", [])]
        for path in sources:
            for page in PdfReader(path).pages:
                writer.add_page(page)
        pages = None
    elif mode == "extract":
        reader = PdfReader(request["input"])
        indexes = _pages(request.get("pages"), len(reader.pages))
        for index in indexes:
            writer.add_page(reader.pages[index])
        pages = [index + 1 for index in indexes]
    elif mode == "rotate":
        angle = int(request["angle"])
        if angle % 90 != 0:
            raise SystemExit("rotation angle must be a multiple of 90")
        reader = PdfReader(request["input"])
        indexes = _pages(request.get("pages"), len(reader.pages))
        selected = set(indexes)
        for index, page in enumerate(reader.pages):
            if index in selected:
                page.rotate(angle)
            writer.add_page(page)
        pages = [index + 1 for index in indexes]
    else:
        raise SystemExit(f"unsupported mode: {mode}")
    with open(request["output"], "wb") as destination:
        writer.write(destination)
    json.dump({"status": "ok", "mode": mode, "pages": pages, "pageCount": len(writer.pages)}, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
