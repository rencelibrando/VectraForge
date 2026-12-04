"""Recursive hierarchical token-budgeted chunker (default strategy)."""

from __future__ import annotations

from typing import List, Sequence, Tuple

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
_PARA_SEP_TOKENS = 1


def _split_atomic_units(
    text: str,
    chunk_size: int,
    separators: Sequence[str],
    *,
    known_tokens: int | None = None,
) -> List[Tuple[str, int]]:
    cleaned = text.strip()
    if not cleaned:
        return []
    tok_count = known_tokens if known_tokens is not None else count_tokens(cleaned)
    if tok_count <= chunk_size:
        return [(cleaned, tok_count)]

    for idx, sep in enumerate(separators):
        if sep in cleaned:
            raw_parts = cleaned.split(sep)
            units: List[Tuple[str, int]] = []
            for i, part in enumerate(raw_parts):
                piece = (
                    part
                    if i == 0
                    else (f"{sep.lstrip()}{part}" if sep.startswith("\n#") else part)
                )
                piece = piece.strip()
                if not piece:
                    continue
                piece_tokens = count_tokens(piece)
                if piece_tokens <= chunk_size:
                    units.append((piece, piece_tokens))
                else:
                    units.extend(
                        _split_atomic_units(
                            piece,
                            chunk_size,
                            separators[idx + 1 :],
                            known_tokens=piece_tokens,
                        )
                    )
            if units:
                return units

    return [(piece, count_tokens(piece)) for piece in slice_by_tokens(cleaned, chunk_size, 0)]


def _pack_units_with_overlap(
    units: List[Tuple[str, int]],
    chunk_size: int,
    chunk_overlap: int,
) -> List[Tuple[str, int]]:
    if not units:
        return []

    chunks: List[Tuple[str, int]] = []
    current_parts: List[str] = []
    current_est_tokens = 0
    unverified_joins = 0

    def join_parts(parts: List[str]) -> str:
        return "\n\n".join(parts).strip()

    for unit, unit_tokens in units:
        if not current_parts:
            if unit_tokens <= chunk_size:
                current_parts = [unit]
                current_est_tokens = unit_tokens
                unverified_joins = 0
            else:
                for piece in slice_by_tokens(unit, chunk_size, chunk_overlap):
                    chunks.append((piece, count_tokens(piece)))
            continue

        # Fast-path O(1) token accumulation with conservative BPE join drift bound;
        # verify exact token count only near the chunk_size boundary.
        next_est = current_est_tokens + _PARA_SEP_TOKENS + unit_tokens
        max_drift = (unverified_joins + 1) * 2
        if next_est + max_drift <= chunk_size:
            current_parts.append(unit)
            current_est_tokens = next_est
            unverified_joins += 1
            continue

        candidate = join_parts([*current_parts, unit])
        exact_candidate_tokens = count_tokens(candidate)
        if exact_candidate_tokens <= chunk_size:
            current_parts.append(unit)
            current_est_tokens = exact_candidate_tokens
            unverified_joins = 0
            continue

        emitted = join_parts(current_parts)
        emitted_ids = encode_tokens(emitted)
        chunks.append((emitted, len(emitted_ids)))

        if chunk_overlap > 0:
            tail_tokens = emitted_ids[-chunk_overlap:]
            overlap_text = decode_tokens(tail_tokens).strip()
            if overlap_text:
                exact_ov = count_tokens(f"{overlap_text}\n\n{unit}")
                if exact_ov <= chunk_size:
                    current_parts = [overlap_text, unit]
                    current_est_tokens = exact_ov
                    unverified_joins = 0
                    continue
        current_parts = [unit]
        current_est_tokens = unit_tokens
        unverified_joins = 0

    if current_parts:
        emitted = join_parts(current_parts)
        if emitted:
            exact_final = count_tokens(emitted)
            chunks.append((emitted, exact_final))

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
            for piece, tok_count in pieces:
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
                        token_count=tok_count,
                    )
                )
                chunk_idx += 1

        return results
