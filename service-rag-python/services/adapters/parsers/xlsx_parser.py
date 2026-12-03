"""Excel (``.xlsx``) parser adapter using ``openpyxl(read_only=True)``."""

from __future__ import annotations

import io
from typing import FrozenSet, List, Optional

import openpyxl

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import build_normalized_document
from services.ports.parser import BaseDocumentParser


def _fmt_cell(val: object) -> str:
    if val is None:
        return ""
    return " ".join(str(val).split()).replace("|", "\\|")


class XlsxParser(BaseDocumentParser):
    """Extracts per-sheet Markdown table segments preserving ``sheet_name`` and ``row_range``."""

    supported_extensions: FrozenSet[str] = frozenset({".xlsx"})

    def __init__(
        self,
        *,
        rows_per_segment: int = 40,
        max_extracted_chars: Optional[int] = None,
    ) -> None:
        self._rows_per_segment = max(1, int(rows_per_segment))
        self._max_extracted_chars = max_extracted_chars

    def parse(
        self,
        file_bytes: bytes,
        filename: str,
        *,
        document_id: str = "",
        workspace_id: str = "",
        kb_id: str = "",
        mime_type: Optional[str] = None,
    ) -> NormalizedDocument:
        warnings: List[str] = []
        segments: List[ExtractedSegment] = []

        wb = openpyxl.load_workbook(
            io.BytesIO(file_bytes), read_only=True, data_only=True
        )
        try:
            for sheet_name in wb.sheetnames:
                ws = wb[sheet_name]
                rows: List[List[str]] = []
                for raw_row in ws.iter_rows(values_only=True):
                    formatted = [_fmt_cell(c) for c in raw_row]
                    if any(formatted):
                        # Trim trailing empty cells for compact tables
                        while formatted and not formatted[-1]:
                            formatted.pop()
                        rows.append(formatted)

                if not rows:
                    warnings.append(f"Sheet '{sheet_name}' is empty and was skipped.")
                    continue

                header = rows[0]
                col_count = max(len(r) for r in rows)
                header_padded = (header + [""] * col_count)[:col_count]
                header_line = "| " + " | ".join(header_padded) + " |"
                sep_line = "| " + " | ".join(["---"] * col_count) + " |"

                data_rows = rows[1:]
                if not data_rows:
                    segments.append(
                        ExtractedSegment(
                            text=f"## Sheet: {sheet_name}\n\n{header_line}",
                            metadata={"sheet_name": sheet_name, "row_range": "header"},
                        )
                    )
                    continue

                for start_idx in range(0, len(data_rows), self._rows_per_segment):
                    batch = data_rows[start_idx : start_idx + self._rows_per_segment]
                    lines = [f"## Sheet: {sheet_name}", "", header_line, sep_line]
                    for r in batch:
                        padded = (r + [""] * col_count)[:col_count]
                        lines.append("| " + " | ".join(padded) + " |")
                    row_start = start_idx + 1
                    row_end = start_idx + len(batch)
                    segments.append(
                        ExtractedSegment(
                            text="\n".join(lines),
                            metadata={
                                "sheet_name": sheet_name,
                                "row_range": f"{row_start}-{row_end}",
                            },
                        )
                    )
        finally:
            wb.close()

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type
            or "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
