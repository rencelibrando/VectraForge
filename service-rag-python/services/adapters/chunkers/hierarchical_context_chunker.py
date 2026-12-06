"""C1: Hierarchical context chunker tracking live heading paths and breadcrumb embed_content."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

from schemas.contracts import DocumentChunk, NormalizedDocument
from services.adapters.chunkers.structure_aware_chunker import split_text_structure_aware
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    iter_effective_segments,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker

_MD_HEADING_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")


def build_breadcrumb_prefix(
    doc: NormalizedDocument,
    metadata: Dict[str, Any],
    heading_path: Optional[List[str]] = None,
) -> str:
    """Format a deterministic document/section/page breadcrumb for ``embed_content``."""
    doc_label = str(
        metadata.get("doc_title")
        or doc.metadata.get("doc_title")
        or doc.filename
        or doc.document_id
    ).strip()
    parts: List[str] = [f"Document: {doc_label}"]

    clean_path = [str(h).strip() for h in (heading_path or []) if str(h).strip()]
    if not clean_path and metadata.get("section_heading"):
        clean_path = [str(metadata["section_heading"]).strip()]
    if clean_path:
        parts.append(f"Section: {' > '.join(clean_path)}")

    page_num = metadata.get("page_number")
    if page_num is not None:
        parts.append(f"Page {page_num}")
    elif metadata.get("sheet_name"):
        parts.append(f"Sheet {metadata['sheet_name']}")
    elif metadata.get("slide_number") is not None:
        parts.append(f"Slide {metadata['slide_number']}")

    return "[" + " | ".join(parts) + "]"


def _split_segment_with_heading_stack(
    text: str,
    base_metadata: Dict[str, Any],
    heading_stack: List[Tuple[int, str]],
) -> List[Tuple[List[str], str, Dict[str, Any]]]:
    """Split a segment on Markdown headings while maintaining a live cross-segment stack."""
    lines = (text or "").splitlines()
    sections: List[Tuple[List[str], str, Dict[str, Any]]] = []
    body_lines: List[str] = []

    def current_path() -> List[str]:
        path = [title for _, title in heading_stack]
        if not path and base_metadata.get("section_heading"):
            return [str(base_metadata["section_heading"]).strip()]
        return path

    def flush() -> None:
        body = "\n".join(body_lines).strip()
        if not body:
            body_lines.clear()
            return
        path = current_path()
        meta = dict(base_metadata)
        if path:
            meta["heading_path"] = list(path)
            meta["section_heading"] = path[-1]
        sections.append((path, body, meta))
        body_lines.clear()

    for line in lines:
        m = _MD_HEADING_RE.match(line.strip())
        if m:
            flush()
            level = len(m.group(1))
            title = m.group(2).strip()
            while heading_stack and heading_stack[-1][0] >= level:
                heading_stack.pop()
            heading_stack.append((level, title))
            continue
        body_lines.append(line)

    flush()
    if not sections and heading_stack:
        path = current_path()
        meta = dict(base_metadata)
        meta["heading_path"] = list(path)
        meta["section_heading"] = path[-1]
        sections.append((path, f"# {path[-1]}", meta))
    return sections


class HierarchicalContextChunker(BaseChunker):
    """Maintains an H1 > H2 > H3 stack across segments and builds breadcrumb ``embed_content``."""

    strategy_name: str = "hierarchical_context"

    def chunk(
        self,
        doc: NormalizedDocument,
        chunk_size: int = 512,
        chunk_overlap: int = 64,
        *,
        index_version: int = 1,
        embedding_model_id: str = "",
        embedding_dim: int = 768,
    ) -> List[DocumentChunk]:
        validate_chunk_params(chunk_size, chunk_overlap)
        segments = iter_effective_segments(doc)
        if not segments:
            return []

        results: List[DocumentChunk] = []
        heading_stack: List[Tuple[int, str]] = []
        chunk_idx = 0

        for seg in segments:
            sections = _split_segment_with_heading_stack(
                seg.text, dict(seg.metadata), heading_stack
            )
            for heading_path, body, meta in sections:
                pieces = split_text_structure_aware(body, chunk_size, chunk_overlap)
                breadcrumb = build_breadcrumb_prefix(doc, meta, heading_path)
                for piece, tok_count in pieces:
                    clean = piece.strip()
                    if not clean:
                        continue
                    results.append(
                        build_document_chunk(
                            doc=doc,
                            chunk_index=chunk_idx,
                            content=clean,
                            embed_content=f"{breadcrumb}\n\n{clean}",
                            metadata=dict(meta),
                            index_version=index_version,
                            embedding_model_id=embedding_model_id,
                            embedding_dim=embedding_dim,
                            token_count=tok_count,
                        )
                    )
                    chunk_idx += 1

        return results
