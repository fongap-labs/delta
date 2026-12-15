"""Cross-document fact extraction and discrepancy report.

Reads one JSON request from stdin and writes one JSON result to stdout:

    {"inputs": ["plan.docx", "budget.xlsx"], "terms": ["budget 120", "owner"]}

Each file is read with its native library and flattened to located text
segments. For every term the report lists per-file occurrence counts and the
first locations, plus the files where the term is absent, so conflicting or
missing facts are visible with their source location. Input files are only read.
"""

import json
import sys

from docx import Document
from openpyxl import load_workbook
from pptx import Presentation
from pypdf import PdfReader


def _docx(path):
    document = Document(path)
    for index, paragraph in enumerate(document.paragraphs, start=1):
        if paragraph.text.strip():
            yield f"p{index}", paragraph.text
    for table_index, table in enumerate(document.tables, start=1):
        for row_index, row in enumerate(table.rows, start=1):
            for cell_index, cell in enumerate(row.cells, start=1):
                if cell.text.strip():
                    yield f"table{table_index}!r{row_index}c{cell_index}", cell.text


def _xlsx(path):
    workbook = load_workbook(path, read_only=True, data_only=True)
    for sheet in workbook.worksheets:
        for row in sheet.iter_rows():
            for cell in row:
                if isinstance(cell.value, str) and cell.value.strip():
                    yield f"{sheet.title}!{cell.coordinate}", cell.value


def _pptx(path):
    deck = Presentation(path)
    for slide_number, slide in enumerate(deck.slides, start=1):
        for shape_index, shape in enumerate(slide.shapes, start=1):
            if getattr(shape, "has_text_frame", False) and shape.text_frame.text.strip():
                yield f"slide{slide_number}!shape{shape_index}", shape.text_frame.text


def _pdf(path):
    for page_number, page in enumerate(PdfReader(path).pages, start=1):
        text = page.extract_text() or ""
        if text.strip():
            yield f"page{page_number}", text


def _plain(path):
    with open(path, encoding="utf-8", errors="replace") as handle:
        for line_number, line in enumerate(handle, start=1):
            if line.strip():
                yield f"line{line_number}", line


def _segments(path):
    lowered = path.lower()
    if lowered.endswith(".docx"):
        return _docx(path)
    if lowered.endswith(".xlsx"):
        return _xlsx(path)
    if lowered.endswith(".pptx"):
        return _pptx(path)
    if lowered.endswith(".pdf"):
        return _pdf(path)
    return _plain(path)


def main() -> int:
    request = json.load(sys.stdin)
    inputs = request["inputs"]
    terms = request["terms"]
    files = []
    contents = {}
    for path in inputs:
        segments = list(_segments(path))
        contents[path] = segments
        files.append({"path": path, "segments": len(segments), "chars": sum(len(text) for _, text in segments)})
    report = []
    for term in terms:
        needle = term.lower()
        occurrences = []
        missing = []
        for path in inputs:
            hits = [(location, text) for location, text in contents[path] if needle in text.lower()]
            if not hits:
                missing.append(path)
                continue
            occurrences.append({
                "file": path,
                "count": sum(text.lower().count(needle) for _, text in hits),
                "locations": [location for location, _ in hits][:5],
            })
        report.append({"term": term, "occurrences": occurrences, "missingIn": missing})
    json.dump({"status": "ok", "files": files, "terms": report}, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
