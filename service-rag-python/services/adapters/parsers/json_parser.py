"""JSON parser adapter transforming objects and arrays into readable structured blocks."""

from __future__ import annotations

import json
from typing import Any, FrozenSet, List, Optional

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import (
    build_normalized_document,
    decode_text_bytes,
)
from services.ports.parser import BaseDocumentParser


def _render_value(value: Any, indent: int = 0) -> str:
    prefix = "  " * indent
    if isinstance(value, dict):
        lines: List[str] = []
        for k, v in value.items():
            if isinstance(v, (dict, list)):
                lines.append(f"{prefix}{k}:")
                lines.append(_render_value(v, indent + 1))
            else:
                lines.append(f"{prefix}{k}: {v}")
        return "\n".join(lines)
    if isinstance(value, list):
        lines = []
        for item in value:
            if isinstance(item, (dict, list)):
                lines.append(f"{prefix}-")
                lines.append(_render_value(item, indent + 1))
            else:
                lines.append(f"{prefix}- {item}")
        return "\n".join(lines)
    return f"{prefix}{value}"


class JsonParser(BaseDocumentParser):
    """Parses JSON objects and arrays into structured key/value and record segments."""

    supported_extensions: FrozenSet[str] = frozenset({".json"})

    def __init__(
        self,
        *,
        records_per_segment: int = 20,
        max_extracted_chars: Optional[int] = None,
    ) -> None:
        self._records_per_segment = max(1, int(records_per_segment))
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
        raw_text, decode_warn = decode_text_bytes(file_bytes)
        if decode_warn:
            warnings.append(decode_warn)

        data = json.loads(raw_text)
        segments: List[ExtractedSegment] = []

        if isinstance(data, list):
            for start_idx in range(0, len(data), self._records_per_segment):
                batch = data[start_idx : start_idx + self._records_per_segment]
                rendered = "\n\n".join(_render_value(item) for item in batch)
                if rendered.strip():
                    segments.append(
                        ExtractedSegment(
                            text=rendered,
                            metadata={
                                "row_range": f"{start_idx + 1}-{start_idx + len(batch)}"
                            },
                        )
                    )
        elif isinstance(data, dict):
            for key, value in data.items():
                heading = str(key)
                rendered = f"## {heading}\n\n{_render_value(value)}"
                segments.append(
                    ExtractedSegment(
                        text=rendered,
                        metadata={"section_heading": heading},
                    )
                )
        else:
            rendered = str(data).strip()
            if rendered:
                segments.append(ExtractedSegment(text=rendered, metadata={}))

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type or "application/json",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
