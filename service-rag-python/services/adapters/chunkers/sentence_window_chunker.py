"""C3: Sentence-window chunker storing surrounding sentences in chunk metadata."""

from __future__ import annotations

from typing import List, Optional, Tuple

from schemas.contracts import DocumentChunk, KbChunkingConfig, NormalizedDocument
from services.adapters.chunkers.hierarchical_context_chunker import build_breadcrumb_prefix
from services.adapters.chunkers.sentence_chunker import _split_sentences
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    count_tokens,
    iter_effective_segments,
    slice_by_tokens,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker, ChunkingContext


def _clamp_window_sentences(
    sentences: List[str],
    *,
    max_tokens: int,
    keep_tail: bool,
) -> str:
    """Join surrounding sentences while keeping metadata size strictly bounded."""
    if not sentences or max_tokens <= 0:
        return ""
    ordered = reversed(sentences) if keep_tail else sentences
    chosen: List[str] = []
    acc_tokens = 0
    for sent in ordered:
        toks = count_tokens(sent)
        if chosen and acc_tokens + toks + 1 > max_tokens:
            break
        if not chosen and toks > max_tokens:
            return slice_by_tokens(sent, max_tokens, 0)[-1 if keep_tail else 0]
        if keep_tail:
            chosen.insert(0, sent)
        else:
            chosen.append(sent)
        acc_tokens += toks + (1 if len(chosen) > 1 else 0)
    return " ".join(chosen).strip()


class SentenceWindowChunker(BaseChunker):
    """Embeds crisp 1-5 sentence cores while preserving +/-N sentence context windows."""

    strategy_name: str = "sentence_window"

    def chunk(
        self,
        doc: NormalizedDocument,
        chunk_size: int = 512,
        chunk_overlap: int = 64,
        *,
        index_version: int = 1,
        embedding_model_id: str = "",
        embedding_dim: int = 768,
        chunking_config: Optional[KbChunkingConfig] = None,
    ) -> List[DocumentChunk]:
        validate_chunk_params(chunk_size, chunk_overlap)
        segments = iter_effective_segments(doc)
        if not segments:
            return []

        cfg = chunking_config or KbChunkingConfig()
        core_count = max(1, min(5, int(cfg.window_sentences_core)))
        radius = max(1, min(8, int(cfg.window_radius)))
        max_window_tokens = min(1024, max(128, chunk_size * 2))

        results: List[DocumentChunk] = []
        chunk_idx = 0

        for seg in segments:
            sentences = _split_sentences(seg.text)
            if not sentences:
                continue

            # Partition sentences into core groups respecting both core_count and chunk_size
            groups: List[Tuple[int, int, str, int]] = []  # (start_idx, end_idx, text, tokens)
            i = 0
            while i < len(sentences):
                end = min(len(sentences), i + core_count)
                while end > i + 1:
                    cand = " ".join(sentences[i:end])
                    if count_tokens(cand) <= chunk_size:
                        break
                    end -= 1
                core_text = " ".join(sentences[i:end]).strip()
                core_tokens = count_tokens(core_text)
                groups.append((i, end, core_text, core_tokens))
                i = end

            base_meta = dict(seg.metadata)
            breadcrumb = build_breadcrumb_prefix(doc, base_meta)

            for start_idx, end_idx, core_text, core_tokens in groups:
                before_sents = sentences[max(0, start_idx - radius) : start_idx]
                after_sents = sentences[end_idx : min(len(sentences), end_idx + radius)]
                window_before = _clamp_window_sentences(
                    before_sents, max_tokens=max_window_tokens, keep_tail=True
                )
                window_after = _clamp_window_sentences(
                    after_sents, max_tokens=max_window_tokens, keep_tail=False
                )

                pieces = (
                    [(core_text, core_tokens)]
                    if core_tokens <= chunk_size
                    else [(p, count_tokens(p)) for p in slice_by_tokens(core_text, chunk_size, chunk_overlap)]
                )
                for piece, tok in pieces:
                    if not piece.strip():
                        continue
                    meta = dict(base_meta)
                    if window_before:
                        meta["window_before"] = window_before
                    if window_after:
                        meta["window_after"] = window_after
                    meta["window_radius"] = radius
                    meta["window_core_sentences"] = end_idx - start_idx
                    results.append(
                        build_document_chunk(
                            doc=doc,
                            chunk_index=chunk_idx,
                            content=piece,
                            embed_content=f"{breadcrumb}\n\n{piece}",
                            metadata=meta,
                            index_version=index_version,
                            embedding_model_id=embedding_model_id,
                            embedding_dim=embedding_dim,
                            token_count=tok,
                        )
                    )
                    chunk_idx += 1

        return results

    async def achunk(
        self,
        doc: NormalizedDocument,
        chunk_size: int = 512,
        chunk_overlap: int = 64,
        *,
        index_version: int = 1,
        embedding_model_id: str = "",
        embedding_dim: int = 768,
        context: Optional[ChunkingContext] = None,
    ) -> List[DocumentChunk]:
        from core.runtime_executors import run_cpu

        cfg = context.chunking_config if context is not None else None
        return await run_cpu(
            self.chunk,
            doc,
            chunk_size,
            chunk_overlap,
            index_version=index_version,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
            chunking_config=cfg,
        )
