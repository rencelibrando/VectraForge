"""Heading-aware token-budgeted chunker keeping section headings attached to body chunks."""

from __future__ import annotations

import re
from typing import Any, Dict, List, Optional, Tuple

from schemas.contracts import DocumentChunk, NormalizedDocument
from services.adapters.chunkers.recursive_chunker import (
    DEFAULT_SEPARATORS,
    _pack_units_with_overlap,
    _split_atomic_units,
)
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    count_tokens,
    iter_effective_segments,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker

_HEADING_LINE_RE = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")


def _extract_heading_sections(
    text: str, base_metadata: Dict[str, Any]
) -> List[Tuple[Optional[str], str, Dict[str, Any]]]:
    """Split a segment into ``(heading_title, body_text, metadata)`` tuples."""
    default_heading = base_metadata.get("section_heading")
    lines = text.splitlines()
    sections: List[Tuple[Optional[str], str, Dict[str, Any]]] = []

    active_heading: Optional[str] = str(default_heading).strip() if default_heading else None
    body_lines: List[str] = []

    def flush() -> None:
        body = "\n".join(body_lines).strip()
        if body:
            meta = dict(base_metadata)
            if active_heading:
                meta["section_heading"] = active_heading
            sections.append((active_heading, body, meta))
        body_lines.clear()

    for line in lines:
        m = _HEADING_LINE_RE.match(line.strip())
        if m:
            flush()
            active_heading = m.group(2).strip()
            continue
        body_lines.append(line)

    flush()
    if not sections and active_heading:
        meta = dict(base_metadata)
        meta["section_heading"] = active_heading
        sections.append((active_heading, f"## {active_heading}", meta))
    return sections


class HeadingChunker(BaseChunker):
    """Keeps section headings attached to every emitted body chunk and metadata."""

    strategy_name: str = "heading"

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
        chunk_idx = 0

        for seg in segments:
            sections = _extract_heading_sections(seg.text, dict(seg.metadata))
            for heading, body, meta in sections:
                prefix = f"## {heading}\n\n" if heading and not body.startswith("#") else ""
                prefix_tokens = count_tokens(prefix) if prefix else 0

                # Reserve budget for heading prefix plus small BPE join margin
                if prefix and prefix_tokens + 2 < chunk_size - 8:
                    body_budget = chunk_size - prefix_tokens - 2
                    body_overlap = min(chunk_overlap, max(0, body_budget - 1))
                else:
                    prefix = ""
                    body_budget = chunk_size
                    body_overlap = chunk_overlap

                units = _split_atomic_units(body, body_budget, DEFAULT_SEPARATORS)
                pieces = _pack_units_with_overlap(units, body_budget, body_overlap)
                for piece, piece_tokens in pieces:
                    full_chunk = f"{prefix}{piece}".strip() if prefix else piece.strip()
                    if not full_chunk:
                        continue
                    known_tokens = count_tokens(full_chunk) if prefix else piece_tokens
                    results.append(
                        build_document_chunk(
                            doc=doc,
                            chunk_index=chunk_idx,
                            content=full_chunk,
                            metadata=dict(meta),
                            index_version=index_version,
                            embedding_model_id=embedding_model_id,
                            embedding_dim=embedding_dim,
                            token_count=known_tokens,
                        )
                    )
                    chunk_idx += 1

        return results
