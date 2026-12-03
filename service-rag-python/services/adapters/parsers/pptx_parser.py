"""PowerPoint (``.pptx``) parser adapter extracting slide text, tables, and speaker notes."""

from __future__ import annotations

import io
from typing import FrozenSet, List, Optional

from pptx import Presentation

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import build_normalized_document
from services.ports.parser import BaseDocumentParser


class PptxParser(BaseDocumentParser):
    """Extracts one segment per slide preserving ``slide_number``, title, and speaker notes."""

    supported_extensions: FrozenSet[str] = frozenset({".pptx"})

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
        segments: List[ExtractedSegment] = []

        prs = Presentation(io.BytesIO(file_bytes))
        for slide_idx, slide in enumerate(prs.slides, start=1):
            slide_title: Optional[str] = None
            if slide.shapes.title and slide.shapes.title.text:
                slide_title = slide.shapes.title.text.strip() or None

            parts: List[str] = []
            if slide_title:
                parts.append(f"## Slide {slide_idx}: {slide_title}")

            for shape in slide.shapes:
                if shape.has_text_frame:
                    txt = "\n".join(
                        p.text.strip()
                        for p in shape.text_frame.paragraphs
                        if p.text and p.text.strip()
                    ).strip()
                    if txt and txt != slide_title:
                        parts.append(txt)
                if shape.has_table:
                    tbl_rows: List[str] = []
                    col_count = 0
                    for row in shape.table.rows:
                        cells = [" ".join(c.text.split()).replace("|", "\\|") for c in row.cells]
                        if any(cells):
                            col_count = max(col_count, len(cells))
                            tbl_rows.append("| " + " | ".join(cells) + " |")
                    if tbl_rows:
                        if len(tbl_rows) > 1 and col_count > 0:
                            tbl_rows.insert(1, "| " + " | ".join(["---"] * col_count) + " |")
                        parts.append("\n".join(tbl_rows))

            if slide.has_notes_slide and slide.notes_slide and slide.notes_slide.notes_text_frame:
                notes_text = slide.notes_slide.notes_text_frame.text.strip()
                if notes_text:
                    parts.append(f"Speaker Notes: {notes_text}")

            slide_content = "\n\n".join(parts).strip()
            if slide_content:
                meta: dict = {"slide_number": slide_idx}
                if slide_title:
                    meta["section_heading"] = slide_title
                segments.append(ExtractedSegment(text=slide_content, metadata=meta))

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type
            or "application/vnd.openxmlformats-officedocument.presentationml.presentation",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
