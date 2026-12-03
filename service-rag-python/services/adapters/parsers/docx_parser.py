"""DOCX parser adapter using true document-order XML body traversal.

Iterates ``doc.element.body`` children in original order so headings, paragraphs,
and Markdown-rendered tables stay in their exact narrative positions instead of
dumping all tables at the bottom of the document.
"""

from __future__ import annotations

import io
from typing import FrozenSet, List, Optional

import docx
from docx.oxml.table import CT_Tbl
from docx.oxml.text.paragraph import CT_P
from docx.table import Table
from docx.text.paragraph import Paragraph

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import build_normalized_document
from services.ports.parser import BaseDocumentParser


def _format_table_markdown(table: Table) -> str:
    rows_md: List[str] = []
    col_count = 0
    for row in table.rows:
        cells = [
            " ".join(c.text.split()).replace("|", "\\|")
            for c in row.cells
        ]
        if any(cells):
            col_count = max(col_count, len(cells))
            rows_md.append("| " + " | ".join(cells) + " |")
    if not rows_md:
        return ""
    if len(rows_md) > 1 and col_count > 0:
        header_sep = "| " + " | ".join(["---"] * col_count) + " |"
        rows_md.insert(1, header_sep)
    return "\n".join(rows_md)


def _heading_level(paragraph: Paragraph) -> Optional[int]:
    style_name = (paragraph.style.name or "").strip().lower() if paragraph.style else ""
    if style_name == "title" or style_name.startswith("heading 1"):
        return 1
    if style_name.startswith("heading 2"):
        return 2
    if style_name.startswith("heading 3"):
        return 3
    if style_name.startswith("heading 4"):
        return 4
    return None


class DocxParser(BaseDocumentParser):
    """Extracts structured segments from OOXML ``.docx`` files in original XML order."""

    supported_extensions: FrozenSet[str] = frozenset({".docx"})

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

        document = docx.Document(io.BytesIO(file_bytes))

        current_heading: Optional[str] = None
        current_blocks: List[str] = []

        def flush_section() -> None:
            if not current_blocks:
                return
            meta = {"section_heading": current_heading} if current_heading else {}
            segments.append(
                ExtractedSegment(text="\n\n".join(current_blocks), metadata=meta)
            )
            current_blocks.clear()

        for child in document.element.body.iterchildren():
            if isinstance(child, CT_P):
                para = Paragraph(child, document)
                text = para.text.strip()
                if not text:
                    continue
                level = _heading_level(para)
                if level is not None:
                    flush_section()
                    current_heading = text
                    hashes = "#" * level
                    current_blocks.append(f"{hashes} {text}")
                else:
                    current_blocks.append(text)
            elif isinstance(child, CT_Tbl):
                table = Table(child, document)
                table_md = _format_table_markdown(table)
                if table_md:
                    current_blocks.append(table_md)

        flush_section()

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type
            or "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
