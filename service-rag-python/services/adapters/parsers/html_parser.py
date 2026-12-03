"""HTML parser adapter using BeautifulSoup4 (strips scripts/styles, preserves headings)."""

from __future__ import annotations

from typing import FrozenSet, List, Optional

from bs4 import BeautifulSoup, Tag

from schemas.contracts import ExtractedSegment, NormalizedDocument
from services.adapters.parsers.common import (
    build_normalized_document,
    decode_text_bytes,
)
from services.ports.parser import BaseDocumentParser

_STRIP_TAGS = ("script", "style", "noscript", "svg", "iframe", "template")
_HEADING_TAGS = {"h1": "#", "h2": "##", "h3": "###", "h4": "####"}
_BLOCK_TAGS = {"p", "li", "blockquote", "pre", "tr", "dt", "dd"}


class HtmlParser(BaseDocumentParser):
    """Extracts clean section-structured text from HTML files."""

    supported_extensions: FrozenSet[str] = frozenset({".html"})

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
        raw_html, decode_warn = decode_text_bytes(file_bytes)
        if decode_warn:
            warnings.append(decode_warn)

        soup = BeautifulSoup(raw_html, "html.parser")
        for tag in soup.find_all(_STRIP_TAGS):
            tag.decompose()

        root = soup.body or soup
        segments: List[ExtractedSegment] = []
        current_heading: Optional[str] = None
        current_blocks: List[str] = []

        def flush() -> None:
            if not current_blocks:
                return
            meta = {"section_heading": current_heading} if current_heading else {}
            segments.append(
                ExtractedSegment(text="\n\n".join(current_blocks), metadata=meta)
            )
            current_blocks.clear()

        for node in root.find_all(list(_HEADING_TAGS.keys()) + list(_BLOCK_TAGS)):
            if not isinstance(node, Tag):
                continue
            # Avoid duplicating nested block text (e.g. <p> inside <li>)
            if node.find_parent(list(_BLOCK_TAGS)) is not None:
                continue
            text = " ".join(node.get_text(" ", strip=True).split())
            if not text:
                continue
            if node.name in _HEADING_TAGS:
                flush()
                current_heading = text
                current_blocks.append(f"{_HEADING_TAGS[node.name]} {text}")
            elif node.name == "tr":
                cells = [
                    " ".join(c.get_text(" ", strip=True).split()).replace("|", "\\|")
                    for c in node.find_all(["th", "td"])
                ]
                if any(cells):
                    current_blocks.append("| " + " | ".join(cells) + " |")
            else:
                current_blocks.append(text)

        flush()

        # Fallback if HTML had plain text without semantic block tags
        if not segments:
            fallback = " ".join(root.get_text(" ", strip=True).split())
            if fallback:
                segments.append(ExtractedSegment(text=fallback, metadata={}))

        return build_normalized_document(
            document_id=document_id,
            workspace_id=workspace_id,
            kb_id=kb_id,
            filename=filename,
            mime_type=mime_type or "text/html",
            segments=segments,
            warnings=warnings,
            max_chars=self._max_extracted_chars,
        )
