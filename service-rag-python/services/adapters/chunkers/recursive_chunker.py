"""Recursive hierarchical token-budgeted chunker (default strategy)."""

from __future__ import annotations

from typing import List, Sequence

from schemas.contracts import DocumentChunk, NormalizedDocument
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    count_tokens,
    decode_tokens,
    encode_tokens,
    iter_effective_segments,
    slice_by_tokens,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker

DEFAULT_SEPARATORS: tuple[str, ...] = (
    "\n## ",
    "\n### ",
    "\n\n",
    "\n",
    ". ",
    " ",
)


def _split_atomic_units(
    text: str,
    chunk_size: int,
    separators: Sequence[str],
) -> List[str]:
    cleaned = text.strip()
    if not cleaned:
        return []
    if count_tokens(cleaned) <= chunk_size:
        return [cleaned]

    for idx, sep in enumerate(separators):
        if sep in cleaned:
            raw_parts = cleaned.split(sep)
            units: List[str] = []
            for i, part in enumerate(raw_parts):
                piece = part if i == 0 else (f"{sep.lstrip()}{part}" if sep.startswith("\n#") else part)
                piece = piece.strip()
                if not piece:
                    continue
                if count_tokens(piece) <= chunk_size:
                    units.append(piece)
                else:
                    units.extend(_split_atomic_units(piece, chunk_size, separators[idx + 1 :]))
            if units:
                return units

    return slice_by_tokens(cleaned, chunk_size, 0)


def _pack_units_with_overlap(
    units: List[str],
    chunk_size: int,
    chunk_overlap: int,
) -> List[str]:
    if not units:
        return []

    chunks: List[str] = []
    current_parts: List[str] = []

    def join_parts(parts: List[str]) -> str:
        return "\n\n".join(parts).strip()

    for unit in units:
        candidate = join_parts([*current_parts, unit]) if current_parts else unit
        if count_tokens(candidate) <= chunk_size:
            current_parts.append(unit)
            continue

        if current_parts:
            emitted = join_parts(current_parts)
            chunks.append(emitted)

            if chunk_overlap > 0:
                tail_tokens = encode_tokens(emitted)[-chunk_overlap:]
                overlap_text = decode_tokens(tail_tokens).strip()
                if overlap_text and count_tokens(f"{overlap_text}\n\n{unit}") <= chunk_size:
                    current_parts = [overlap_text, unit]
                else:
                    current_parts = [unit]
            else:
                current_parts = [unit]
        else:
            # Single unit already exceeds chunk_size (defensive fallback)
            chunks.extend(slice_by_tokens(unit, chunk_size, chunk_overlap))
            current_parts = []

    if current_parts:
        emitted = join_parts(current_parts)
        if emitted:
            chunks.append(emitted)

    return chunks


class RecursiveChunker(BaseChunker):
    """Splits hierarchically by headings, paragraphs, lines, sentences, and spaces using ``tiktoken``."""

    strategy_name: str = "recursive"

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
            units = _split_atomic_units(seg.text, chunk_size, DEFAULT_SEPARATORS)
            pieces = _pack_units_with_overlap(units, chunk_size, chunk_overlap)
            for piece in pieces:
                if not piece.strip():
                    continue
                results.append(
                    build_document_chunk(
                        doc=doc,
                        chunk_index=chunk_idx,
                        content=piece,
                        metadata=dict(seg.metadata),
                        index_version=index_version,
                        embedding_model_id=embedding_model_id,
                        embedding_dim=embedding_dim,
                    )
                )
                chunk_idx += 1

        return results
