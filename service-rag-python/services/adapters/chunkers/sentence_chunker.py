"""Sentence-boundary token-budgeted chunker ideal for FAQs and dense policies."""

from __future__ import annotations

import re
from typing import List, Tuple

from schemas.contracts import DocumentChunk, NormalizedDocument
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    count_tokens,
    iter_effective_segments,
    slice_by_tokens,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker

_SENTENCE_SPLIT_RE = re.compile(r"(?<=[.!?])\s+|\n{2,}")


def _split_sentences(text: str) -> List[str]:
    raw_parts = _SENTENCE_SPLIT_RE.split(text.strip())
    return [" ".join(p.split()) for p in raw_parts if p and p.strip()]


class SentenceChunker(BaseChunker):
    """Groups complete sentences up to ``chunk_size`` tokens with sentence-level overlap."""

    strategy_name: str = "sentence"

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
            sentences = _split_sentences(seg.text)
            if not sentences:
                continue

            sent_with_counts: List[Tuple[str, int]] = [
                (sent, count_tokens(sent)) for sent in sentences
            ]
            current: List[Tuple[str, int]] = []
            current_tokens = 0
            unverified_joins = 0

            def emit(text_val: str, known_tokens: int | None = None) -> None:
                nonlocal chunk_idx
                results.append(
                    build_document_chunk(
                        doc=doc,
                        chunk_index=chunk_idx,
                        content=text_val,
                        metadata=dict(seg.metadata),
                        index_version=index_version,
                        embedding_model_id=embedding_model_id,
                        embedding_dim=embedding_dim,
                        token_count=known_tokens,
                    )
                )
                chunk_idx += 1

            for sent, s_tok in sent_with_counts:
                if s_tok > chunk_size:
                    if current:
                        joined = " ".join(s for s, _ in current)
                        emit(joined, count_tokens(joined))
                        current = []
                        current_tokens = 0
                        unverified_joins = 0
                    for piece in slice_by_tokens(sent, chunk_size, chunk_overlap):
                        emit(piece)
                    continue

                if not current:
                    current = [(sent, s_tok)]
                    current_tokens = s_tok
                    unverified_joins = 0
                    continue

                est_total = current_tokens + s_tok + 1
                max_drift = (unverified_joins + 1) * 2
                if est_total + max_drift <= chunk_size:
                    current.append((sent, s_tok))
                    current_tokens = est_total
                    unverified_joins += 1
                    continue

                candidate = " ".join([*(s for s, _ in current), sent])
                exact_candidate = count_tokens(candidate)
                if exact_candidate <= chunk_size:
                    current.append((sent, s_tok))
                    current_tokens = exact_candidate
                    unverified_joins = 0
                    continue

                joined = " ".join(s for s, _ in current)
                emit(joined, count_tokens(joined))

                overlap_sents: List[Tuple[str, int]] = []
                overlap_est = 0
                if chunk_overlap > 0:
                    for prev_s, prev_t in reversed(current):
                        next_ov = overlap_est + prev_t + (1 if overlap_sents else 0)
                        if next_ov <= chunk_overlap:
                            overlap_sents.insert(0, (prev_s, prev_t))
                            overlap_est = next_ov
                        else:
                            break
                while overlap_sents:
                    ov_candidate = " ".join([*(s for s, _ in overlap_sents), sent])
                    exact_ov = count_tokens(ov_candidate)
                    if exact_ov <= chunk_size:
                        current = [*overlap_sents, (sent, s_tok)]
                        current_tokens = exact_ov
                        unverified_joins = 0
                        break
                    overlap_sents.pop(0)
                else:
                    current = [(sent, s_tok)]
                    current_tokens = s_tok
                    unverified_joins = 0

            if current:
                joined = " ".join(s for s, _ in current)
                emit(joined, count_tokens(joined))

        return results
