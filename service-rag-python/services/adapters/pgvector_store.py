"""PostgreSQL + pgvector concrete adapter implementing ``BaseVectorStore``.

Encapsulates all ``public.document_chunks`` persistence and ``public.match_kb_chunks``
hybrid search SQL so higher-level RAG orchestration depends solely on the
abstract ``BaseVectorStore`` port.
"""

from __future__ import annotations

import math
from contextlib import AbstractContextManager
from typing import Any, Callable, Dict, List, Optional, Sequence

from psycopg2 import pool as pg_pool
from psycopg2.extras import Json, RealDictCursor, execute_values

from core.db import create_db_pool, get_db_connection, run_db
from schemas.contracts import (
    SUPPORTED_EMBEDDING_DIMS,
    DocumentChunk,
    RetrievedChunk,
)
from services.ports.vector_store import BaseVectorStore


def format_pgvector_literal(values: Sequence[float], expected_dim: int) -> str:
    """Validate and serialize a float vector as a pgvector literal string."""
    if expected_dim not in SUPPORTED_EMBEDDING_DIMS:
        raise ValueError(
            f"Unsupported embedding_dim {expected_dim}; expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}"
        )
    if len(values) != expected_dim:
        raise ValueError(
            f"Vector dimension mismatch: got {len(values)}, expected {expected_dim}"
        )

    parts: List[str] = []
    for idx, raw in enumerate(values):
        val = float(raw)
        if not math.isfinite(val):
            raise ValueError(f"Non-finite vector value at index {idx}: {raw!r}")
        parts.append(repr(val))
    return "[" + ",".join(parts) + "]"


class PgVectorStore(BaseVectorStore):
    """Multi-tenant, multi-dimension, versioned PostgreSQL/pgvector store."""

    def __init__(
        self,
        *,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        dsn: Optional[str] = None,
        connection_factory: Optional[Callable[[], AbstractContextManager[Any]]] = None,
    ) -> None:
        self._owns_pool = False
        self._connection_factory = connection_factory
        if connection_pool is not None:
            self._pool: Optional[pg_pool.ThreadedConnectionPool] = connection_pool
        elif dsn is not None:
            self._pool = create_db_pool(dsn=dsn)
            self._owns_pool = True
        else:
            self._pool = None

    def close(self) -> None:
        """Close the pool if this adapter instance created and owns it."""
        if self._owns_pool and self._pool is not None and not self._pool.closed:
            self._pool.closeall()

    def _connect(self) -> AbstractContextManager[Any]:
        if self._connection_factory is not None:
            return self._connection_factory()
        return get_db_connection(self._pool)

    async def upsert_chunks(self, chunks: List[DocumentChunk]) -> int:
        if not chunks:
            return 0

        # Deduplicate by chunk_id (last write wins) and validate shape cheaply on the event loop;
        # full finite check and pgvector literal serialization run once off-loop in _upsert_chunks_sync.
        deduped: Dict[str, DocumentChunk] = {}
        for chunk in chunks:
            if chunk.embedding is None:
                raise ValueError(
                    f"Chunk '{chunk.chunk_id}' is missing an embedding vector."
                )
            if chunk.embedding_dim not in SUPPORTED_EMBEDDING_DIMS:
                raise ValueError(
                    f"Unsupported embedding_dim {chunk.embedding_dim}; "
                    f"expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}"
                )
            if len(chunk.embedding) != chunk.embedding_dim:
                raise ValueError(
                    f"Vector dimension mismatch: got {len(chunk.embedding)}, "
                    f"expected {chunk.embedding_dim}"
                )
            deduped[chunk.chunk_id] = chunk

        ordered_chunks = list(deduped.values())
        return await run_db(self._upsert_chunks_sync, ordered_chunks)

    def _upsert_chunks_sync(self, chunks: List[DocumentChunk]) -> int:
        rows = [
            (
                c.chunk_id,
                c.workspace_id,
                c.kb_id,
                c.document_id,
                c.index_version,
                c.chunk_index,
                c.content,
                c.token_count,
                Json(c.metadata or {}),
                c.embedding_model_id,
                c.embedding_dim,
                format_pgvector_literal(c.embedding or [], c.embedding_dim),
            )
            for c in chunks
        ]

        sql = """
            INSERT INTO public.document_chunks (
                chunk_id,
                workspace_id,
                kb_id,
                document_id,
                index_version,
                chunk_index,
                content,
                token_count,
                metadata,
                embedding_model_id,
                embedding_dim,
                embedding
            )
            VALUES %s
            ON CONFLICT (chunk_id) DO UPDATE SET
                workspace_id = EXCLUDED.workspace_id,
                kb_id = EXCLUDED.kb_id,
                document_id = EXCLUDED.document_id,
                index_version = EXCLUDED.index_version,
                chunk_index = EXCLUDED.chunk_index,
                content = EXCLUDED.content,
                token_count = EXCLUDED.token_count,
                metadata = EXCLUDED.metadata,
                embedding_model_id = EXCLUDED.embedding_model_id,
                embedding_dim = EXCLUDED.embedding_dim,
                embedding = EXCLUDED.embedding
        """

        template = (
            "(%s, %s::uuid, %s::uuid, %s::uuid, %s::int, %s::int, "
            "%s, %s::int, %s, %s, %s::int, %s::vector)"
        )

        with self._connect() as conn:
            with conn.cursor() as cur:
                execute_values(cur, sql, rows, template=template, page_size=250)
            conn.commit()
        return len(rows)

    async def hybrid_search(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        embedding_dim: int,
        query_embedding: List[float],
        query_text: str,
        top_k: int = 8,
        vector_weight: float = 1.0,
        fts_weight: float = 0.7,
        rrf_k: int = 60,
        metadata_filter: Optional[Dict[str, Any]] = None,
    ) -> List[RetrievedChunk]:
        if index_version < 1:
            raise ValueError("index_version must be >= 1")
        if top_k < 1:
            raise ValueError("top_k must be >= 1")
        if rrf_k < 1:
            raise ValueError("rrf_k must be >= 1")

        vector_literal = format_pgvector_literal(query_embedding, embedding_dim)
        return await run_db(
            self._hybrid_search_sync,
            workspace_id,
            kb_id,
            index_version,
            embedding_dim,
            vector_literal,
            query_text or "",
            top_k,
            float(vector_weight),
            float(fts_weight),
            int(rrf_k),
            metadata_filter,
        )

    def _hybrid_search_sync(
        self,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        embedding_dim: int,
        vector_literal: str,
        query_text: str,
        top_k: int,
        vector_weight: float,
        fts_weight: float,
        rrf_k: int,
        metadata_filter: Optional[Dict[str, Any]],
    ) -> List[RetrievedChunk]:
        sql = """
            SELECT
                chunk_id,
                document_id,
                filename,
                chunk_index,
                content,
                metadata,
                vector_similarity,
                fts_rank,
                rrf_score
            FROM public.match_kb_chunks(
                %s::uuid,
                %s::uuid,
                %s::int,
                %s::int,
                %s::vector,
                %s::text,
                %s::int,
                %s::float,
                %s::float,
                %s::int,
                %s::jsonb
            )
        """
        params = (
            workspace_id,
            kb_id,
            index_version,
            embedding_dim,
            vector_literal,
            query_text,
            top_k,
            vector_weight,
            fts_weight,
            rrf_k,
            Json(metadata_filter) if metadata_filter is not None else None,
        )

        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, params)
                rows = cur.fetchall()
            # End the read transaction cleanly so SET LOCAL GUC state resets before pool return
            conn.commit()

        return [
            RetrievedChunk(
                chunk_id=str(row["chunk_id"]),
                document_id=str(row["document_id"]),
                filename=str(row["filename"]),
                chunk_index=int(row["chunk_index"]),
                content=str(row["content"]),
                metadata=dict(row["metadata"] or {}),
                vector_similarity=float(row["vector_similarity"] or 0.0),
                fts_rank=float(row["fts_rank"] or 0.0),
                rrf_score=float(row["rrf_score"] or 0.0),
                rerank_score=None,
            )
            for row in rows
        ]

    async def delete_document_chunks(
        self, workspace_id: str, kb_id: str, document_id: str
    ) -> int:
        return await run_db(
            self._delete_document_chunks_sync, workspace_id, kb_id, document_id
        )

    def _delete_document_chunks_sync(
        self, workspace_id: str, kb_id: str, document_id: str
    ) -> int:
        sql = """
            DELETE FROM public.document_chunks
            WHERE workspace_id = %s::uuid
              AND kb_id = %s::uuid
              AND document_id = %s::uuid
        """
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (workspace_id, kb_id, document_id))
                deleted = int(cur.rowcount or 0)
            conn.commit()
        return deleted

    async def delete_index_version(
        self, workspace_id: str, kb_id: str, index_version: int
    ) -> int:
        if index_version < 1:
            raise ValueError("index_version must be >= 1")
        return await run_db(
            self._delete_index_version_sync, workspace_id, kb_id, index_version
        )

    def _delete_index_version_sync(
        self, workspace_id: str, kb_id: str, index_version: int
    ) -> int:
        sql = """
            DELETE FROM public.document_chunks
            WHERE workspace_id = %s::uuid
              AND kb_id = %s::uuid
              AND index_version = %s::int
        """
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (workspace_id, kb_id, index_version))
                deleted = int(cur.rowcount or 0)
            conn.commit()
        return deleted
