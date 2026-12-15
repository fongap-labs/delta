"""Presentation text editing with a change report.

Reads one JSON request from stdin and writes one JSON result to stdout:

    {"input": "in.pptx", "output": "out.pptx", "operations": [
        {"op": "replace_text", "find": "old", "replace": "new"},
        {"op": "set_text", "slide": 1, "shape": 2, "text": "replacement"}]}

Edits apply to a copy; the input file is never modified. The report names each
changed shape with its previous and new text.
"""

import json
import sys

from pptx import Presentation


def _shapes(deck):
    for slide_number, slide in enumerate(deck.slides, start=1):
        for shape_index, shape in enumerate(slide.shapes, start=1):
            if getattr(shape, "has_text_frame", False):
                yield slide_number, shape_index, shape.text_frame


def _replace_in_frame(frame, find, replacement):
    """Replace every occurrence, keeping the first run's formatting per paragraph."""
    changed = 0
    for paragraph in frame.paragraphs:
        for run in paragraph.runs:
            if find in run.text:
                run.text = run.text.replace(find, replacement)
                changed += 1
        while find in paragraph.text and changed == 0:
            merged = paragraph.text.replace(find, replacement, 1)
            runs = paragraph.runs
            if not runs:
                break
            runs[0].text = merged
            for run in runs[1:]:
                run.text = ""
            changed += 1
            break
    return changed


def main() -> int:
    request = json.load(sys.stdin)
    deck = Presentation(request["input"])
    changes = []
    shapes = []
    for operation in request["operations"]:
        kind = operation["op"]
        if kind == "list_shapes":
            for slide_number, shape_index, frame in _shapes(deck):
                shapes.append({"slide": slide_number, "shape": shape_index, "text": frame.text})
            continue
        if kind == "replace_text":
            find = operation["find"]
            replacement = operation.get("replace", "")
            for slide_number, shape_index, frame in _shapes(deck):
                before = frame.text
                if _replace_in_frame(frame, find, replacement) > 0:
                    changes.append({"op": kind, "slide": slide_number, "shape": shape_index, "before": before, "after": frame.text})
        elif kind == "set_text":
            slide = deck.slides[operation["slide"] - 1]
            shape = slide.shapes[operation["shape"] - 1]
            if not getattr(shape, "has_text_frame", False):
                raise SystemExit(f"shape {operation['shape']} of slide {operation['slide']} has no text frame")
            before = shape.text_frame.text
            shape.text_frame.text = operation["text"]
            changes.append({"op": kind, "slide": operation["slide"], "shape": operation["shape"], "before": before, "after": shape.text_frame.text})
        else:
            raise SystemExit(f"unsupported operation: {kind}")
    deck.save(request["output"])
    json.dump({"status": "ok", "changes": changes, "shapes": shapes}, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
