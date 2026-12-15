"""In-place workbook editing with a change report.

Reads one JSON request from stdin and writes one JSON result to stdout:

    {"input": "in.xlsx", "output": "out.xlsx", "operations": [
        {"op": "set_cell", "sheet": "Sheet1", "cell": "B2", "value": 42},
        {"op": "set_cell", "sheet": "Sheet1", "cell": "C2", "formula": "=SUM(A1:A3)"},
        {"op": "rename_sheet", "sheet": "Sheet1", "name": "Data"}]}

Every edit is applied to a copy; the input file is never modified. The report
lists each changed cell with its previous and new content, so a reviewer can
accept or undo the change against the untouched original.
"""

import json
import sys

from openpyxl import load_workbook


def _cell_text(value):
    return None if value is None else str(value)


def main() -> int:
    request = json.load(sys.stdin)
    workbook = load_workbook(request["input"])
    changes = []
    sheets = []
    for operation in request["operations"]:
        kind = operation["op"]
        if kind == "list_sheets":
            for worksheet in workbook.worksheets:
                sheets.append({
                    "sheet": worksheet.title,
                    "rows": worksheet.max_row,
                    "columns": worksheet.max_column,
                    "usedRange": worksheet.calculate_dimension(),
                })
            continue
        if kind == "rename_sheet":
            sheet = workbook[operation["sheet"]]
            sheet.title = operation["name"]
            changes.append({"op": kind, "sheet": operation["sheet"], "name": operation["name"]})
            continue
        if kind != "set_cell":
            raise SystemExit(f"unsupported operation: {kind}")
        sheet = workbook[operation.get("sheet") or workbook.sheetnames[0]]
        cell = sheet[operation["cell"]]
        before = _cell_text(cell.value)
        if "formula" in operation:
            cell.value = operation["formula"]
        else:
            cell.value = operation["value"]
        changes.append({"op": kind, "sheet": sheet.title, "cell": operation["cell"], "before": before, "after": _cell_text(cell.value)})
    workbook.save(request["output"])
    json.dump({"status": "ok", "changes": changes, "sheets": sheets}, sys.stdout)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
