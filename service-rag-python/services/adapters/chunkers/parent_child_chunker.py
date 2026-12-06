"""C2 / I3: Parent-Child hierarchical chunker linking sharp child vectors to rich parent blocks."""

from __future__ import annotations

from typing import List, Optional, Tuple

from schemas.contracts import DocumentChunk, KbChunkingConfig, NormalizedDocument
from services.adapters.chunkers.hierarchical_context_chunker import (
    _split_segment_with_heading_stack,
    build_breadcrumb_prefix,
)
from services.adapters.chunkers.structure_aware_chunker import split_text_structure_aware
from services.adapters.chunkers.tokenizer import (
    build_document_chunk,
    iter_effective_segments,
    validate_chunk_params,
)
from services.ports.chunker import BaseChunker, ChunkingContext


class ParentChildChunker(BaseChunker):
    """Emits ``parent`` chunks (``embedding=None``) and linked ``child`` chunks for precise search."""

    strategy_name: str = "parent_child"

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
        chunk_id_prefix: Optional[str] = None,
    ) -> List[DocumentChunk]:
        validate_chunk_params(chunk_size, chunk_overlap)
        segments = iter_effective_segments(doc)
        if not segments:
            return []

        cfg = chunking_config or KbChunkingConfig()
        parent_size = max(100, int(cfg.parent_chunk_size))
        parent_overlap = min(int(cfg.parent_chunk_overlap), max(0, parent_size - 1))

        # Respect explicit small chunk_size caps (e.g. model max_tokens or strict tests)
        if chunking_config is None:
            child_size = min(int(cfg.child_chunk_size), int(chunk_size))
        else:
            child_size = int(cfg.child_chunk_size)
        child_size = max(16, child_size)
        child_overlap = min(int(cfg.child_chunk_overlap), max(0, child_size - 1))

        if parent_size <= child_size:
            parent_size = max(child_size + 32, parent_size)
            parent_overlap = min(parent_overlap, max(0, parent_size - 1))

        id_base = chunk_id_prefix or f"{doc.document_id}_v{index_version}"
        results: List[DocumentChunk] = []
        heading_stack: List[Tuple[int, str]] = []
        chunk_idx = 0

        for seg in segments:
            sections = _split_segment_with_heading_stack(
                seg.text, dict(seg.metadata), heading_stack
            )
            for heading_path, body, meta in sections:
                parent_pieces = split_text_structure_aware(
                    body, parent_size, parent_overlap
                )
                breadcrumb = build_breadcrumb_prefix(doc, meta, heading_path)

                for parent_text, parent_tokens in parent_pieces:
                    clean_parent = parent_text.strip()
                    if not clean_parent:
                        continue

                    parent_id = f"{id_base}_c{chunk_idx}"
                    parent_meta = dict(meta)
                    results.append(
                        build_document_chunk(
                            doc=doc,
                            chunk_index=chunk_idx,
                            chunk_id=parent_id,
                            chunk_role="parent",
                            parent_chunk_id=None,
                            content=clean_parent,
                            embed_content=f"{breadcrumb}\n\n{clean_parent}",
                            metadata=parent_meta,
                            index_version=index_version,
                            embedding_model_id=embedding_model_id,
                            embedding_dim=embedding_dim,
                            token_count=parent_tokens,
                        )
                    )
                    chunk_idx += 1

                    child_pieces = split_text_structure_aware(
                        clean_parent, child_size, child_overlap
                    )
                    if not child_pieces:
                        child_pieces = [(clean_parent, parent_tokens)]

                    for child_text, child_tokens in child_pieces:
                        clean_child = child_text.strip()
                        if not clean_child:
                            continue
                        child_id = f"{id_base}_c{chunk_idx}"
                        child_meta = dict(parent_meta)
                        child_meta["parent_chunk_id"] = parent_id
                        results.append(
                            build_document_chunk(
                                doc=doc,
                                chunk_index=chunk_idx,
                                chunk_id=child_id,
                                chunk_role="child",
                                parent_chunk_id=parent_id,
                                content=clean_child,
                                embed_content=f"{breadcrumb}\n\n{clean_child}",
                                metadata=child_meta,
                                index_version=index_version,
                                embedding_model_id=embedding_model_id,
                                embedding_dim=embedding_dim,
                                token_count=child_tokens,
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
        prefix = context.chunk_id_prefix if context is not None else None
        return await run_cpu(
            self.chunk,
            doc,
            chunk_size,
            chunk_overlap,
            index_version=index_version,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
            chunking_config=cfg,
            chunk_id_prefix=prefix,
        )
