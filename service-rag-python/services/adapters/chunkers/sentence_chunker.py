"""Sentence-boundary token-budgeted chunker ideal for FAQs and dense policies."""

from __future__ import annotations

import re
from typing import List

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

            current: List[str] = []

            def emit(text_val: str) -> None:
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
                    )
                )
                chunk_idx += 1

            for sent in sentences:
                if count_tokens(sent) > chunk_size:
                    if current:
                        emit(" ".join(current))
                        current = []
                    for piece in slice_by_tokens(sent, chunk_size, chunk_overlap):
                        emit(piece)
                    continue

                candidate = " ".join([*current, sent])
                if count_tokens(candidate) <= chunk_size:
                    current.append(sent)
                else:
                    if current:
                        emit(" ".join(current))
                        # Retain trailing complete sentences within chunk_overlap budget
                        overlap_sents: List[str] = []
                        if chunk_overlap > 0:
                            for prev in reversed(current):
                                trial = " ".join([prev, *overlap_sents])
                                if count_tokens(trial) <= chunk_overlap:
                                    overlap_sents.insert(0, prev)
                                else:
                                    break
                        while overlap_sents and count_tokens(
                            " ".join([*overlap_sents, sent])
                        ) > chunk_size:
                            overlap_sents.pop(0)
                        current = [*overlap_sents, sent]
                    else:
                        current = [sent]

            if current:
                emit(" ".join(current))

        return results
