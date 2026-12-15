"""Deterministic tabular analysis over CSV and Excel input.

Reads one JSON request from stdin and writes one JSON result to stdout:

    {"input": "sales.csv"}
    {"input": "book.xlsx", "sheet": "Data", "groupBy": "region", "metric": "amount"}

The model never computes the numbers itself: pandas performs the arithmetic and
the result reports the shape, per-column missing counts and dtypes, a numeric
summary, and an optional grouped aggregate. Input files are only read.
"""

import json
import math
import sys

import pandas as pd


def _clean(value):
    """Convert numpy scalars to JSON-safe values."""
    if value is None:
        return None
    if isinstance(value, float) and (math.isnan(value) or math.isinf(value)):
        return None
    if hasattr(value, "item"):
        return _clean(value.item())
    return value


def _frame(request):
    source = request["input"]
    if source.lower().endswith((".xlsx", ".xlsm", ".xls")):
        return pd.read_excel(source, sheet_name=request.get("sheet") or 0)
    return pd.read_csv(source)


def main() -> int:
    request = json.load(sys.stdin)
    frame = _frame(request)
    result = {
        "rows": int(frame.shape[0]),
        "columns": [str(column) for column in frame.columns],
        "missing": {str(column): int(count) for column, count in frame.isna().sum().items()},
        "dtypes": {str(column): str(dtype) for column, dtype in frame.dtypes.items()},
    }
    numeric = frame.select_dtypes("number").describe().to_dict()
    result["numeric"] = {
        str(column): {stat: _clean(value) for stat, value in stats.items()}
        for column, stats in numeric.items()
    }
    numeric_frame = frame.select_dtypes("number")
    if numeric_frame.shape[1] > 1:
        result["correlations"] = {
            str(left): {str(right): _clean(value) for right, value in row.items()}
            for left, row in numeric_frame.corr().to_dict().items()
        }
    x_column = request.get("x")
    y_column = request.get("y")
    if x_column is not None or y_column is not None:
        if x_column is None or y_column is None:
            raise SystemExit("regression requires both x and y")
        for column in (x_column, y_column):
            if column not in frame.columns:
                raise SystemExit(f"unknown regression column: {column}")
        pair = frame[[x_column, y_column]].dropna()
        if len(pair) < 2:
            raise SystemExit("regression requires at least two complete rows")
        import numpy

        xs = pair[x_column].astype(float).to_numpy()
        ys = pair[y_column].astype(float).to_numpy()
        slope, intercept = numpy.polyfit(xs, ys, 1)
        residual = ((ys - (slope * xs + intercept)) ** 2).sum()
        total = ((ys - ys.mean()) ** 2).sum()
        result["regression"] = {
            "x": x_column, "y": y_column, "rows": int(len(pair)),
            "slope": float(slope), "intercept": float(intercept),
            "r2": float(1 - residual / total) if total else 1.0,
        }
    group = request.get("groupBy")
    if group is not None:
        if group not in frame.columns:
            raise SystemExit(f"unknown group column: {group}")
        metric = request.get("metric")
        grouped = frame.groupby(group, dropna=False)
        if metric is None:
            summary = grouped.size().rename("rows").to_frame()
        else:
            if metric not in frame.columns:
                raise SystemExit(f"unknown metric column: {metric}")
            summary = grouped[metric].agg(["count", "sum", "mean", "min", "max"])
        top = request.get("top")
        if isinstance(top, int) and top > 0:
            summary = summary.head(top)
        result["grouped"] = {
            str(index): {str(key): _clean(value) for key, value in row.items()}
            for index, row in summary.iterrows()
        }
    json.dump(result, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
