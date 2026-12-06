"""PostgreSQL + pgvector concrete adapter implementing ``BaseVectorStore``.

Encapsulates all ``public.document_chunks`` persistence and ``public.match_kb_chunks``
hybrid search SQL so higher-level RAG orchestration depends solely on the
abstract ``BaseVectorStore`` port.
"""

from __future__ import annotations

import math
from contextlib import AbstractContextManager
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

from psycopg2 import pool as pg_pool
from psycopg2.extras import Json, RealDictCursor, execute_values

from core.db import create_db_pool, get_db_connection, run_db
from schemas.contracts import (
    SUPPORTED_EMBEDDING_DIMS,
    DocumentChunk,
    RetrievedChunk,
)
from services.metadata_filter_dsl import compile_sql_metadata_filter
from services.ports.vector_store import BaseVectorStore

_VECTOR_CAST_BY_DIM: Dict[int, str] = {
    384: "vector(384)",
    512: "vector(512)",
    768: "vector(768)",
    1024: "vector(1024)",
    1536: "vector(1536)",
    3072: "halfvec(3072)",
}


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


def parse_pgvector_text(raw: Optional[str]) -> Optional[List[float]]:
    """Parse a pgvector/halfvec text literal like ``[0.1,0.2]`` into floats."""
    if not raw:
        return None
    stripped = raw.strip()
    if not (stripped.startswith("[") and stripped.endswith("]")):
        return None
    inner = stripped[1:-1].strip()
    if not inner:
        return []
    return [float(part) for part in inner.split(",")]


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
            if chunk.embedding_dim not in SUPPORTED_EMBEDDING_DIMS:
                raise ValueError(
                    f"Unsupported embedding_dim {chunk.embedding_dim}; "
                    f"expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}"
                )
            if chunk.embedding is None:
                if chunk.chunk_role != "parent":
                    raise ValueError(
                        f"Chunk '{chunk.chunk_id}' is missing an embedding vector."
                    )
            elif len(chunk.embedding) != chunk.embedding_dim:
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
                c.chunk_role or "standard",
                c.parent_chunk_id,
                c.content,
                c.embed_content,
                c.content_hash,
                c.token_count,
                Json(c.metadata or {}),
                c.fts_language or "simple",
                c.embedding_model_id,
                c.embedding_dim,
                (
                    format_pgvector_literal(c.embedding, c.embedding_dim)
                    if c.embedding is not None
                    else None
                ),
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
                chunk_role,
                parent_chunk_id,
                content,
                embed_content,
                content_hash,
                token_count,
                metadata,
                fts_language,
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
                chunk_role = EXCLUDED.chunk_role,
                parent_chunk_id = EXCLUDED.parent_chunk_id,
                content = EXCLUDED.content,
                embed_content = EXCLUDED.embed_content,
                content_hash = EXCLUDED.content_hash,
                token_count = EXCLUDED.token_count,
                metadata = EXCLUDED.metadata,
                fts_language = EXCLUDED.fts_language,
                embedding_model_id = EXCLUDED.embedding_model_id,
                embedding_dim = EXCLUDED.embedding_dim,
                embedding = EXCLUDED.embedding
        """

        template = (
            "(%s, %s::uuid, %s::uuid, %s::uuid, %s::int, %s::int, "
            "%s, %s, %s, %s, %s, %s::int, %s, %s, %s, %s::int, %s::vector)"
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
        acl_groups: Optional[List[str]] = None,
        exclude_expired_documents: bool = True,
    ) -> List[RetrievedChunk]:
        if index_version < 1:
            raise ValueError("index_version must be >= 1")
        if top_k < 1:
            raise ValueError("top_k must be >= 1")
        if rrf_k < 1:
            raise ValueError("rrf_k must be >= 1")

        dsl_sql, dsl_params = compile_sql_metadata_filter(
            metadata_filter,
            acl_groups=acl_groups,
            column_expr="c.metadata",
        )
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
            dsl_sql,
            dsl_params,
            bool(exclude_expired_documents),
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
        dsl_sql: str,
        dsl_params: List[Any],
        exclude_expired_documents: bool,
    ) -> List[RetrievedChunk]:
        v_cast = _VECTOR_CAST_BY_DIM.get(int(embedding_dim))
        if not v_cast:
            raise ValueError(f"Unsupported embedding_dim: {embedding_dim}")

        dim_int = int(embedding_dim)
        candidate_limit = max(int(top_k) * 5, 40)
        ef_search = max(100, min(400, candidate_limit))
        extra_where = f"AND ({dsl_sql})" if dsl_sql else ""
        expiry_where = (
            "AND (d.expires_at IS NULL OR d.expires_at > NOW())"
            if exclude_expired_documents
            else ""
        )

        sql = f"""
            WITH ts_input AS (
                SELECT websearch_to_tsquery('simple', %s::text) AS tsq
                WHERE %s::float > 0
                  AND length(trim(COALESCE(%s::text, ''))) > 0
            ),
            vector_top AS (
                SELECT
                    c.chunk_id,
                    ((c.embedding::{v_cast}) <=> (%s::{v_cast}))::float AS v_dist
                FROM public.document_chunks c
                JOIN public.kb_documents d
                  ON d.id = c.document_id
                 AND d.workspace_id = c.workspace_id
                WHERE %s::float > 0
                  AND c.workspace_id = %s::uuid
                  AND c.kb_id = %s::uuid
                  AND c.index_version = %s::int
                  AND c.embedding_dim = {dim_int}
                  AND c.chunk_role IN ('standard', 'child')
                  AND c.is_disabled = FALSE
                  AND c.embedding IS NOT NULL
                  AND d.lifecycle_status = 'active'
                  {expiry_where}
                  {extra_where}
                ORDER BY (c.embedding::{v_cast}) <=> (%s::{v_cast}) ASC
                LIMIT {candidate_limit}
            ),
            vector_candidates AS (
                SELECT
                    vt.chunk_id,
                    (1.0 - vt.v_dist)::float AS v_sim,
                    ROW_NUMBER() OVER (ORDER BY vt.v_dist ASC) AS v_rank
                FROM vector_top vt
            ),
            fts_top AS (
                SELECT
                    c.chunk_id,
                    ts_rank(c.fts, ti.tsq)::float AS f_score
                FROM public.document_chunks c
                JOIN public.kb_documents d
                  ON d.id = c.document_id
                 AND d.workspace_id = c.workspace_id
                CROSS JOIN ts_input ti
                WHERE c.workspace_id = %s::uuid
                  AND c.kb_id = %s::uuid
                  AND c.index_version = %s::int
                  AND c.embedding_dim = {dim_int}
                  AND c.chunk_role IN ('standard', 'child')
                  AND c.is_disabled = FALSE
                  AND c.fts @@ ti.tsq
                  AND d.lifecycle_status = 'active'
                  {expiry_where}
                  {extra_where}
                ORDER BY f_score DESC
                LIMIT {candidate_limit}
            ),
            fts_candidates AS (
                SELECT
                    ft.chunk_id,
                    ft.f_score,
                    ROW_NUMBER() OVER (ORDER BY ft.f_score DESC) AS f_rank
                FROM fts_top ft
            ),
            top_fused AS (
                SELECT
                    COALESCE(v.chunk_id, f.chunk_id) AS chunk_id,
                    COALESCE(v.v_sim, 0.0)::float AS vector_similarity,
                    COALESCE(f.f_score, 0.0)::float AS fts_rank,
                    (
                        COALESCE(%s::float / (%s::int + v.v_rank), 0.0) +
                        COALESCE(%s::float / (%s::int + f.f_rank), 0.0)
                    )::float AS rrf_score
                FROM vector_candidates v
                FULL OUTER JOIN fts_candidates f ON f.chunk_id = v.chunk_id
                ORDER BY rrf_score DESC, vector_similarity DESC
                LIMIT %s::int
            )
            SELECT
                dc.chunk_id,
                dc.document_id::text AS document_id,
                d.filename,
                dc.chunk_index,
                dc.chunk_role,
                dc.parent_chunk_id,
                dc.content,
                dc.metadata,
                tf.vector_similarity,
                tf.fts_rank,
                tf.rrf_score
            FROM top_fused tf
            JOIN public.document_chunks dc ON dc.chunk_id = tf.chunk_id
            JOIN public.kb_documents d ON d.id = dc.document_id
            ORDER BY tf.rrf_score DESC, tf.vector_similarity DESC
        """
        params: Tuple[Any, ...] = (
            query_text,
            fts_weight,
            query_text,
            vector_literal,
            vector_weight,
            workspace_id,
            kb_id,
            index_version,
            *dsl_params,
            vector_literal,
            workspace_id,
            kb_id,
            index_version,
            *dsl_params,
            vector_weight,
            rrf_k,
            fts_weight,
            rrf_k,
            top_k,
        )

        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute("SET LOCAL hnsw.iterative_scan = 'relaxed_order'")
                cur.execute("SET LOCAL hnsw.ef_search = %s", (str(ef_search),))
                cur.execute("SET LOCAL hnsw.max_scan_tuples = '20000'")
                cur.execute(sql, params)
                rows = cur.fetchall()
            conn.commit()

        return [
            RetrievedChunk(
                chunk_id=str(row["chunk_id"]),
                document_id=str(row["document_id"]),
                filename=str(row["filename"]),
                chunk_index=int(row["chunk_index"]),
                chunk_role=row.get("chunk_role") or "standard",
                parent_chunk_id=row.get("parent_chunk_id"),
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

    async def lookup_embeddings_by_hashes(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        embedding_model_id: str,
        embedding_dim: int,
        content_hashes: Sequence[str],
    ) -> Dict[str, List[float]]:
        unique_hashes = sorted({h for h in content_hashes if h})
        if not unique_hashes:
            return {}
        return await run_db(
            self._lookup_embeddings_by_hashes_sync,
            workspace_id,
            kb_id,
            embedding_model_id,
            int(embedding_dim),
            unique_hashes,
        )

    def _lookup_embeddings_by_hashes_sync(
        self,
        workspace_id: str,
        kb_id: str,
        embedding_model_id: str,
        embedding_dim: int,
        content_hashes: List[str],
    ) -> Dict[str, List[float]]:
        sql = """
            SELECT DISTINCT ON (content_hash)
                content_hash,
                embedding::text AS embedding_text
            FROM public.document_chunks
            WHERE workspace_id = %s::uuid
              AND kb_id = %s::uuid
              AND embedding_model_id = %s
              AND embedding_dim = %s::int
              AND content_hash = ANY(%s::text[])
              AND embedding IS NOT NULL
            ORDER BY content_hash, created_at DESC
        """
        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    sql,
                    (
                        workspace_id,
                        kb_id,
                        embedding_model_id,
                        embedding_dim,
                        content_hashes,
                    ),
                )
                rows = cur.fetchall()
            conn.commit()

        found: Dict[str, List[float]] = {}
        for row in rows:
            h = row.get("content_hash")
            vec = parse_pgvector_text(row.get("embedding_text"))
            if h and vec is not None and len(vec) == embedding_dim:
                found[str(h)] = vec
        return found

    async def fetch_chunks_by_ids(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        chunk_ids: Sequence[str],
    ) -> Dict[str, DocumentChunk]:
        unique_ids = sorted({cid for cid in chunk_ids if cid})
        if not unique_ids:
            return {}
        return await run_db(
            self._fetch_chunks_by_ids_sync,
            workspace_id,
            kb_id,
            int(index_version),
            unique_ids,
        )

    def _fetch_chunks_by_ids_sync(
        self,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        chunk_ids: List[str],
    ) -> Dict[str, DocumentChunk]:
        sql = """
            SELECT
                chunk_id,
                workspace_id::text AS workspace_id,
                kb_id::text AS kb_id,
                document_id::text AS document_id,
                index_version,
                chunk_index,
                chunk_role,
                parent_chunk_id,
                content,
                embed_content,
                content_hash,
                token_count,
                metadata,
                fts_language,
                embedding_model_id,
                embedding_dim
            FROM public.document_chunks
            WHERE workspace_id = %s::uuid
              AND kb_id = %s::uuid
              AND index_version = %s::int
              AND is_disabled = FALSE
              AND chunk_id = ANY(%s::text[])
        """
        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, (workspace_id, kb_id, index_version, chunk_ids))
                rows = cur.fetchall()
            conn.commit()

        result: Dict[str, DocumentChunk] = {}
        for row in rows:
            chunk = self._row_to_document_chunk(row)
            result[chunk.chunk_id] = chunk
        return result

    @staticmethod
    def _row_to_document_chunk(row: Dict[str, Any]) -> DocumentChunk:
        return DocumentChunk(
            chunk_id=str(row["chunk_id"]),
            workspace_id=str(row["workspace_id"]),
            kb_id=str(row["kb_id"]),
            document_id=str(row["document_id"]),
            index_version=int(row["index_version"]),
            chunk_index=int(row["chunk_index"]),
            chunk_role=row.get("chunk_role") or "standard",
            parent_chunk_id=row.get("parent_chunk_id"),
            content=str(row["content"]),
            embed_content=row.get("embed_content"),
            content_hash=row.get("content_hash"),
            token_count=int(row.get("token_count") or 0),
            metadata=dict(row.get("metadata") or {}),
            fts_language=str(row.get("fts_language") or "simple"),
            embedding_model_id=str(row["embedding_model_id"]),
            embedding_dim=int(row["embedding_dim"]),
            embedding=None,
        )

    async def fetch_neighbor_chunks(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        pairs: Sequence[Tuple[str, int]],
    ) -> Dict[Tuple[str, int], DocumentChunk]:
        deduped: List[Tuple[str, int]] = sorted(
            {(str(doc_id), int(idx)) for doc_id, idx in pairs if int(idx) >= 0}
        )
        if not deduped:
            return {}
        return await run_db(
            self._fetch_neighbor_chunks_sync,
            workspace_id,
            kb_id,
            int(index_version),
            deduped,
        )

    def _fetch_neighbor_chunks_sync(
        self,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        pairs: List[Tuple[str, int]],
    ) -> Dict[Tuple[str, int], DocumentChunk]:
        doc_ids = [p[0] for p in pairs]
        indices = [p[1] for p in pairs]
        sql = """
            SELECT
                dc.chunk_id,
                dc.workspace_id::text AS workspace_id,
                dc.kb_id::text AS kb_id,
                dc.document_id::text AS document_id,
                dc.index_version,
                dc.chunk_index,
                dc.chunk_role,
                dc.parent_chunk_id,
                dc.content,
                dc.embed_content,
                dc.content_hash,
                dc.token_count,
                dc.metadata,
                dc.fts_language,
                dc.embedding_model_id,
                dc.embedding_dim
            FROM public.document_chunks dc
            JOIN unnest(%s::uuid[], %s::int[]) AS req(doc_id, c_idx)
              ON dc.document_id = req.doc_id
             AND dc.chunk_index = req.c_idx
            WHERE dc.workspace_id = %s::uuid
              AND dc.kb_id = %s::uuid
              AND dc.index_version = %s::int
              AND dc.is_disabled = FALSE
              AND dc.chunk_role IN ('standard', 'child')
        """
        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, (doc_ids, indices, workspace_id, kb_id, index_version))
                rows = cur.fetchall()
            conn.commit()

        out: Dict[Tuple[str, int], DocumentChunk] = {}
        for row in rows:
            chunk = self._row_to_document_chunk(row)
            out[(chunk.document_id, chunk.chunk_index)] = chunk
        return out

    async def delete_stale_document_chunks(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        document_id: str,
        index_version: int,
        keep_chunk_ids: Sequence[str],
    ) -> int:
        return await run_db(
            self._delete_stale_document_chunks_sync,
            workspace_id,
            kb_id,
            document_id,
            int(index_version),
            list(keep_chunk_ids),
        )

    def _delete_stale_document_chunks_sync(
        self,
        workspace_id: str,
        kb_id: str,
        document_id: str,
        index_version: int,
        keep_chunk_ids: List[str],
    ) -> int:
        with self._connect() as conn:
            with conn.cursor() as cur:
                if keep_chunk_ids:
                    cur.execute(
                        """
                        DELETE FROM public.document_chunks
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                          AND document_id = %s::uuid
                          AND index_version = %s::int
                          AND NOT (chunk_id = ANY(%s::text[]))
                        """,
                        (workspace_id, kb_id, document_id, index_version, keep_chunk_ids),
                    )
                else:
                    cur.execute(
                        """
                        DELETE FROM public.document_chunks
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                          AND document_id = %s::uuid
                          AND index_version = %s::int
                        """,
                        (workspace_id, kb_id, document_id, index_version),
                    )
                deleted = int(cur.rowcount or 0)
            conn.commit()
        return deleted
