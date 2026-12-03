"""Plain text (``.txt``) and Markdown (``.md``) parser adapter."""

from __future__ import annotations

import re
from pathlib import Path
from typing import FrozenSet, List, Optional

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import (
    build_normalized_document,
    decode_text_bytes,
)
from services.ports.parser import BaseDocumentParser

_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")


class TextMarkdownParser(BaseDocumentParser):
    """Parses UTF-8 plain text and heading-structured Markdown documents."""

    supported_extensions: FrozenSet[str] = frozenset({".txt", ".md"})

    def __init__(self, *, max_extracted_chars: Optional[int] = None) -> None:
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

        ext = Path(filename or "").suffix.lower()
        default_mime = "text/markdown" if ext == ".md" else "text/plain"
        segments: List[ExtractedSegment] = []

        if ext == ".md":
            current_heading: Optional[str] = None
            current_lines: List[str] = []
            in_code_fence = False

            def flush() -> None:
                joined = "\n".join(current_lines).strip()
                if joined:
                    meta = {"section_heading": current_heading} if current_heading else {}
                    segments.append(ExtractedSegment(text=joined, metadata=meta))
                current_lines.clear()

            for line in text.splitlines():
                stripped = line.strip()
                if stripped.startswith("```") or stripped.startswith("~~~"):
                    in_code_fence = not in_code_fence
                    current_lines.append(line)
                    continue

                if not in_code_fence:
                    match = _MD_HEADING_RE.match(line)
                    if match:
                        flush()
                        current_heading = match.group(2).strip()
                        current_lines.append(line)
                        continue

                current_lines.append(line)

            flush()
        else:
            cleaned = text.strip()
            if cleaned:
                segments.append(ExtractedSegment(text=cleaned, metadata={}))

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type or default_mime,
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
