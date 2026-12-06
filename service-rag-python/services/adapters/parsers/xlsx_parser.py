"""Excel (``.xlsx``) parser adapter using ``openpyxl(read_only=True)``."""

from __future__ import annotations

import io
from typing import FrozenSet, List, Optional

import openpyxl

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import build_normalized_document
from services.adapters.preprocessors.tabular_serializer import (
    escape_table_cell,
    serialize_table,
)
from services.ports.parser import BaseDocumentParser


class XlsxParser(BaseDocumentParser):
    """Extracts per-sheet table segments preserving ``sheet_name`` and ``row_range``."""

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
        tabular_mode: str = "markdown_table",
    ) -> NormalizedDocument:
        warnings: List[str] = []
        segments: List[ExtractedSegment] = []
        sheets_with_tables = 0

        wb = openpyxl.load_workbook(
            io.BytesIO(file_bytes), read_only=True, data_only=True
        )
        try:
            for sheet_name in wb.sheetnames:
                ws = wb[sheet_name]
                header: Optional[List[str]] = None
                batch: List[List[str]] = []
                data_row_count = 0

                def flush_batch(
                    sheet: str,
                    hdr: List[str],
                    rows_batch: List[List[str]],
                    start_num: int,
                ) -> None:
                    title = sheet if tabular_mode == "row_kv_records" else f"Sheet: {sheet}"
                    rendered = serialize_table(
                        hdr,
                        rows_batch,
                        mode=tabular_mode,
                        title=title,
                    )
                    row_end = start_num + len(rows_batch) - 1
                    segments.append(
                        ExtractedSegment(
                            text=rendered,
                            metadata={
                                "sheet_name": sheet,
                                "row_range": f"{start_num}-{row_end}",
                            },
                        )
                    )

                for raw_row in ws.iter_rows(values_only=True):
                    formatted = [escape_table_cell(c) for c in raw_row]
                    if not any(formatted):
                        continue
                    while formatted and not formatted[-1]:
                        formatted.pop()

                    if header is None:
                        header = formatted
                        continue

                    batch.append(formatted)
                    if len(batch) >= self._rows_per_segment:
                        flush_batch(sheet_name, header, batch, data_row_count + 1)
                        data_row_count += len(batch)
                        batch = []

                if header is None:
                    warnings.append(f"Sheet '{sheet_name}' is empty and was skipped.")
                    continue

                if batch:
                    flush_batch(sheet_name, header, batch, data_row_count + 1)
                    data_row_count += len(batch)
                    sheets_with_tables += 1
                elif data_row_count > 0:
                    sheets_with_tables += 1
                elif data_row_count == 0:
                    title = (
                        sheet_name
                        if tabular_mode == "row_kv_records"
                        else f"Sheet: {sheet_name}"
                    )
                    rendered = serialize_table(
                        header, [], mode=tabular_mode, title=title
                    )
                    segments.append(
                        ExtractedSegment(
                            text=rendered,
                            metadata={"sheet_name": sheet_name, "row_range": "header"},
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
            metadata={"tables_extracted": sheets_with_tables},
        )
