"""CSV export with spreadsheet formula-injection protection (OWASP CSV injection)."""
from __future__ import annotations

import csv
import io
from typing import Any, Iterable

from fastapi.responses import Response

_DANGEROUS_PREFIXES = ("=", "+", "-", "@", "\t", "\r")


def safe_cell(value: Any) -> str:
    s = "" if value is None else str(value)
    if s and s[0] in _DANGEROUS_PREFIXES:
        return "'" + s
    return s


def to_csv(headers: list[str], rows: Iterable[Iterable[Any]]) -> str:
    buf = io.StringIO()
    w = csv.writer(buf, quoting=csv.QUOTE_MINIMAL, lineterminator="\r\n")
    w.writerow(headers)
    for r in rows:
        w.writerow([safe_cell(c) for c in r])
    return buf.getvalue()


def csv_response(filename: str, headers: list[str], rows: Iterable[Iterable[Any]]) -> Response:
    body = "﻿" + to_csv(headers, rows)  # BOM so Excel detects UTF-8 (Urdu names etc.)
    return Response(
        content=body.encode("utf-8"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"},
    )
