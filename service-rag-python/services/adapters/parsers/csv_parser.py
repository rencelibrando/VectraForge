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
from services.ports.parser import BaseDocumentParser


def _escape_cell(val: str) -> str:
    return " ".join(str(val or "").split()).replace("|", "\\|")


class CsvParser(BaseDocumentParser):
    """Parses CSV files into row-batched Markdown tables with headers on every segment."""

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
    ) -> NormalizedDocument:
        warnings: List[str] = []
        text, decode_warn = decode_text_bytes(file_bytes)
        if decode_warn:
            warnings.append(decode_warn)

        reader = csv.reader(io.StringIO(text))
        all_rows = [
            [_escape_cell(c) for c in row]
            for row in reader
            if any(str(c).strip() for c in row)
        ]

        segments: List[ExtractedSegment] = []
        if not all_rows:
            warnings.append("CSV file contains no readable rows.")
        elif len(all_rows) == 1:
            header = all_rows[0]
            segments.append(
                ExtractedSegment(
                    text="| " + " | ".join(header) + " |",
                    metadata={"row_range": "header"},
                )
            )
        else:
            header = all_rows[0]
            data_rows = all_rows[1:]
            col_count = len(header)
            header_line = "| " + " | ".join(header) + " |"
            sep_line = "| " + " | ".join(["---"] * col_count) + " |"

            for start_idx in range(0, len(data_rows), self._rows_per_segment):
                batch = data_rows[start_idx : start_idx + self._rows_per_segment]
                lines = [header_line, sep_line]
                for r in batch:
                    padded = (r + [""] * col_count)[:col_count]
                    lines.append("| " + " | ".join(padded) + " |")
                row_start = start_idx + 1
                row_end = start_idx + len(batch)
                segments.append(
                    ExtractedSegment(
                        text="\n".join(lines),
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
        )
