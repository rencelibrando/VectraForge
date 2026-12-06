"""CSV parser adapter prepending headers to each row-range segment."""

from __future__ import annotations

import csv
import io
from typing import FrozenSet, List, Optional

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import (
    build_normalized_document,
    decode_text_bytes,
)
from services.adapters.preprocessors.tabular_serializer import (
    escape_table_cell,
    serialize_table,
)
from services.ports.parser import BaseDocumentParser


class CsvParser(BaseDocumentParser):
    """Parses CSV files into row-batched Markdown tables or row KV records."""

    supported_extensions: FrozenSet[str] = frozenset({".csv"})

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
        text, decode_warn = decode_text_bytes(file_bytes)
        if decode_warn:
            warnings.append(decode_warn)

        reader = csv.reader(io.StringIO(text))
        all_rows = [
            [escape_table_cell(c) for c in row]
            for row in reader
            if any(str(c).strip() for c in row)
        ]

        segments: List[ExtractedSegment] = []
        if not all_rows:
            warnings.append("CSV file contains no readable rows.")
        elif len(all_rows) == 1:
            header = all_rows[0]
            rendered = serialize_table(header, [], mode=tabular_mode)
            segments.append(
                ExtractedSegment(
                    text=rendered,
                    metadata={"row_range": "header"},
                )
            )
        else:
            header = all_rows[0]
            data_rows = all_rows[1:]
            for start_idx in range(0, len(data_rows), self._rows_per_segment):
                batch = data_rows[start_idx : start_idx + self._rows_per_segment]
                rendered = serialize_table(header, batch, mode=tabular_mode)
                row_start = start_idx + 1
                row_end = start_idx + len(batch)
                segments.append(
                    ExtractedSegment(
                        text=rendered,
                        metadata={"row_range": f"{row_start}-{row_end}"},
                    )
                )

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type or "text/csv",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
            metadata={"tables_extracted": 1 if len(all_rows) > 1 else 0},
        )
