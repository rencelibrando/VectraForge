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
from services.exact_lookup import build_relaxed_tsquery_expression
from services.metadata_filter_dsl import FIELD_KEY_RE, compile_sql_metadata_filter
from services.ports.vector_store import BaseVectorStore

_MAX_EXACT_META_PROBES = 64
_MAX_EXACT_PHRASE_TERMS = 30


def _build_exact_metadata_probes(
    metadata_keys: Optional[Sequence[str]],
    values: Optional[Sequence[str]],
) -> List[Json]:
    """Build bounded JSONB containment probes ``{"key": val}`` using ``idx_chunks_metadata``."""
    clean_keys: List[str] = []
    seen_keys: set[str] = set()
    for raw_key in metadata_keys or ():
        key = str(raw_key or "").strip()
        if key and FIELD_KEY_RE.match(key) and key not in seen_keys:
            seen_keys.add(key)
            clean_keys.append(key)

    if not clean_keys or not values:
        return []

    variants: List[Any] = []
    seen_variants: set[Tuple[str, str]] = set()
    for raw_val in values:
        val = str(raw_val or "").strip()
        if not val:
            continue
        for cand in (val, val.lower(), val.upper()):
            tag = ("str", cand)
            if tag not in seen_variants:
                seen_variants.add(tag)
                variants.append(cand)
        if val.isdigit():
            int_val = int(val)
            tag = ("int", str(int_val))
            if tag not in seen_variants:
                seen_variants.add(tag)
                variants.append(int_val)

    probes: List[Json] = []
    for key in clean_keys:
        for variant in variants:
            probes.append(Json({key: variant}))
            if len(probes) >= _MAX_EXACT_META_PROBES:
                return probes
    return probes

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
        lexical_query_mode: str = "websearch",
        exact_terms: Optional[Sequence[str]] = None,
        exact_metadata_values: Optional[Sequence[str]] = None,
        exact_metadata_keys: Optional[Sequence[str]] = None,
        exact_match_weight: float = 0.0,
    ) -> List[RetrievedChunk]:
        if index_version < 1:
            raise ValueError("index_version must be >= 1")
        if top_k < 1:
            raise ValueError("top_k must be >= 1")
        if rrf_k < 1:
            raise ValueError("rrf_k must be >= 1")

        mode_norm = str(lexical_query_mode or "websearch").strip().lower()
        if mode_norm not in ("websearch", "relaxed_or", "auto"):
            mode_norm = "websearch"

        dsl_sql, dsl_params = compile_sql_metadata_filter(
            metadata_filter,
            acl_groups=acl_groups,
            column_expr="c.metadata",
        )
        vector_literal = format_pgvector_literal(query_embedding, embedding_dim)
        relaxed_expr = (
            build_relaxed_tsquery_expression(query_text or "")
            if mode_norm in ("relaxed_or", "auto")
            else ""
        )
        clean_exact_terms = [
            str(t).strip()
            for t in (exact_terms or ())
            if str(t or "").strip()
        ][:_MAX_EXACT_PHRASE_TERMS]
        meta_probes = _build_exact_metadata_probes(
            exact_metadata_keys, exact_metadata_values
        )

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
            mode_norm,
            relaxed_expr,
            clean_exact_terms,
            meta_probes,
            float(exact_match_weight),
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
        lexical_query_mode: str = "websearch",
        relaxed_expr: str = "",
        exact_terms: Optional[List[str]] = None,
        meta_probes: Optional[List[Json]] = None,
        exact_match_weight: float = 0.0,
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

        params: List[Any] = []
        base_filter_sql = f"""
            c.workspace_id = %s::uuid
              AND c.kb_id = %s::uuid
              AND c.index_version = %s::int
              AND c.embedding_dim = {dim_int}
              AND c.chunk_role IN ('standard', 'child')
              AND c.is_disabled = FALSE
              AND d.lifecycle_status = 'active'
              {expiry_where}
              {extra_where}
        """

        def _append_base_params() -> None:
            params.extend([workspace_id, kb_id, index_version, *dsl_params])

        # 1. FTS CTEs
        if lexical_query_mode == "relaxed_or":
            fts_ctes = f"""
            relaxed_ts AS (
                SELECT to_tsquery('simple', %s::text) AS tsq
                WHERE %s::float > 0
                  AND length(trim(COALESCE(%s::text, ''))) > 0
            ),
            fts_top AS (
                SELECT
                    c.chunk_id,
                    ts_rank(c.fts, rt.tsq)::float AS f_score
                FROM public.document_chunks c
                JOIN public.kb_documents d
                  ON d.id = c.document_id
                 AND d.workspace_id = c.workspace_id
                CROSS JOIN relaxed_ts rt
                WHERE {base_filter_sql}
                  AND c.fts @@ rt.tsq
                ORDER BY f_score DESC
                LIMIT {candidate_limit}
            ),
            """
            params.extend([relaxed_expr, fts_weight, relaxed_expr])
            _append_base_params()
        elif lexical_query_mode == "auto":
            fts_ctes = f"""
            strict_ts AS (
                SELECT websearch_to_tsquery('simple', %s::text) AS tsq
                WHERE %s::float > 0
                  AND length(trim(COALESCE(%s::text, ''))) > 0
            ),
            relaxed_ts AS (
                SELECT to_tsquery('simple', %s::text) AS tsq
                WHERE %s::float > 0
                  AND length(trim(COALESCE(%s::text, ''))) > 0
            ),
            fts_strict AS (
                SELECT
                    c.chunk_id,
                    ts_rank(c.fts, st.tsq)::float AS f_score
                FROM public.document_chunks c
                JOIN public.kb_documents d
                  ON d.id = c.document_id
                 AND d.workspace_id = c.workspace_id
                CROSS JOIN strict_ts st
                WHERE {base_filter_sql}
                  AND c.fts @@ st.tsq
                ORDER BY f_score DESC
                LIMIT {candidate_limit}
            ),
            fts_relaxed AS (
                SELECT
                    c.chunk_id,
                    (ts_rank(c.fts, rt.tsq) * 0.85)::float AS f_score
                FROM public.document_chunks c
                JOIN public.kb_documents d
                  ON d.id = c.document_id
                 AND d.workspace_id = c.workspace_id
                CROSS JOIN relaxed_ts rt
                WHERE NOT EXISTS (SELECT 1 FROM fts_strict)
                  AND {base_filter_sql}
                  AND c.fts @@ rt.tsq
                ORDER BY f_score DESC
                LIMIT {candidate_limit}
            ),
            fts_top AS (
                SELECT chunk_id, f_score FROM fts_strict
                UNION ALL
                SELECT chunk_id, f_score FROM fts_relaxed
            ),
            """
            params.extend([query_text, fts_weight, query_text])
            params.extend([relaxed_expr, fts_weight, relaxed_expr])
            _append_base_params()
            _append_base_params()
        else:
            fts_ctes = f"""
            ts_input AS (
                SELECT websearch_to_tsquery('simple', %s::text) AS tsq
                WHERE %s::float > 0
                  AND length(trim(COALESCE(%s::text, ''))) > 0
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
                WHERE {base_filter_sql}
                  AND c.fts @@ ti.tsq
                ORDER BY f_score DESC
                LIMIT {candidate_limit}
            ),
            """
            params.extend([query_text, fts_weight, query_text])
            _append_base_params()

        # 2. Vector CTEs
        vector_ctes = f"""
            vector_top AS (
                SELECT
                    c.chunk_id,
                    ((c.embedding::{v_cast}) <=> (%s::{v_cast}))::float AS v_dist
                FROM public.document_chunks c
                JOIN public.kb_documents d
                  ON d.id = c.document_id
                 AND d.workspace_id = c.workspace_id
                WHERE %s::float > 0
                  AND {base_filter_sql}
                  AND c.embedding IS NOT NULL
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
        """
        params.extend([vector_literal, vector_weight])
        _append_base_params()
        params.append(vector_literal)

        # 3. Exact metadata + phrase lookup CTEs
        phrases = list(exact_terms or ())
        probes = list(meta_probes or ())
        if float(exact_match_weight) > 0.0 and (phrases or probes):
            exact_branches: List[str] = []
            exact_sub_ctes: List[str] = []
            if probes:
                meta_or_sql = " OR ".join("c.metadata @> %s::jsonb" for _ in probes)
                exact_sub_ctes.append(
                    f"""
                    exact_meta_hits AS (
                        SELECT
                            c.chunk_id,
                            1.5::float AS e_score
                        FROM public.document_chunks c
                        JOIN public.kb_documents d
                          ON d.id = c.document_id
                         AND d.workspace_id = c.workspace_id
                        WHERE {base_filter_sql}
                          AND ({meta_or_sql})
                    )
                    """
                )
                _append_base_params()
                params.extend(probes)
                exact_branches.append("SELECT chunk_id, e_score FROM exact_meta_hits")

            if phrases:
                exact_sub_ctes.append(
                    f"""
                    exact_phrase_ts AS (
                        SELECT DISTINCT phraseto_tsquery('simple', t) AS tsq
                        FROM unnest(%s::text[]) AS t
                        WHERE length(trim(t)) > 0
                          AND phraseto_tsquery('simple', t) <> ''::tsquery
                    ),
                    exact_phrase_hits AS (
                        SELECT
                            c.chunk_id,
                            (0.8 + MAX(ts_rank(c.fts, ep.tsq)))::float AS e_score
                        FROM public.document_chunks c
                        JOIN public.kb_documents d
                          ON d.id = c.document_id
                         AND d.workspace_id = c.workspace_id
                        JOIN exact_phrase_ts ep ON c.fts @@ ep.tsq
                        WHERE {base_filter_sql}
                        GROUP BY c.chunk_id
                    )
                    """
                )
                params.append(phrases)
                _append_base_params()
                exact_branches.append("SELECT chunk_id, e_score FROM exact_phrase_hits")

            exact_ctes = (
                ",".join(exact_sub_ctes)
                + f""",
                exact_combined AS (
                    {" UNION ALL ".join(exact_branches)}
                ),
                exact_top AS (
                    SELECT
                        chunk_id,
                        SUM(e_score)::float AS e_score
                    FROM exact_combined
                    GROUP BY chunk_id
                    ORDER BY e_score DESC, chunk_id ASC
                    LIMIT {candidate_limit}
                ),
                exact_candidates AS (
                    SELECT
                        et.chunk_id,
                        et.e_score,
                        ROW_NUMBER() OVER (ORDER BY et.e_score DESC, et.chunk_id ASC) AS e_rank
                    FROM exact_top et
                ),
                """
            )
        else:
            exact_ctes = """
            exact_candidates AS (
                SELECT
                    NULL::text AS chunk_id,
                    0.0::float AS e_score,
                    0::bigint AS e_rank
                WHERE FALSE
            ),
            """

        sql = f"""
            WITH
            {fts_ctes}
            {vector_ctes}
            {exact_ctes}
            fts_candidates AS (
                SELECT
                    ft.chunk_id,
                    ft.f_score,
                    ROW_NUMBER() OVER (ORDER BY ft.f_score DESC) AS f_rank
                FROM fts_top ft
            ),
            top_fused AS (
                SELECT
                    COALESCE(v.chunk_id, f.chunk_id, e.chunk_id) AS chunk_id,
                    COALESCE(v.v_sim, 0.0)::float AS vector_similarity,
                    COALESCE(f.f_score, 0.0)::float AS fts_rank,
                    COALESCE(e.e_score, 0.0)::float AS exact_match_score,
                    (
                        COALESCE(%s::float / (%s::int + v.v_rank), 0.0) +
                        COALESCE(%s::float / (%s::int + f.f_rank), 0.0) +
                        COALESCE(%s::float / (%s::int + e.e_rank), 0.0)
                    )::float AS rrf_score
                FROM vector_candidates v
                FULL OUTER JOIN fts_candidates f ON f.chunk_id = v.chunk_id
                FULL OUTER JOIN exact_candidates e ON e.chunk_id = COALESCE(v.chunk_id, f.chunk_id)
                ORDER BY rrf_score DESC, exact_match_score DESC, vector_similarity DESC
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
                tf.exact_match_score,
                tf.rrf_score
            FROM top_fused tf
            JOIN public.document_chunks dc ON dc.chunk_id = tf.chunk_id
            JOIN public.kb_documents d ON d.id = dc.document_id
            ORDER BY tf.rrf_score DESC, tf.exact_match_score DESC, tf.vector_similarity DESC
        """
        params.extend(
            [
                vector_weight,
                rrf_k,
                fts_weight,
                rrf_k,
                exact_match_weight,
                rrf_k,
                top_k,
            ]
        )

        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute("SET LOCAL hnsw.iterative_scan = 'relaxed_order'")
                cur.execute("SET LOCAL hnsw.ef_search = %s", (str(ef_search),))
                cur.execute("SET LOCAL hnsw.max_scan_tuples = '20000'")
                cur.execute(sql, tuple(params))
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
                exact_match_score=float(row["exact_match_score"] or 0.0),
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

    async def fetch_chunks_by_metadata_values(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        metadata_keys: Sequence[str],
        values: Sequence[str],
        limit: int = 12,
        metadata_filter: Optional[Dict[str, Any]] = None,
        acl_groups: Optional[List[str]] = None,
        exclude_expired_documents: bool = True,
    ) -> List[RetrievedChunk]:
        probes = _build_exact_metadata_probes(metadata_keys, values)
        dsl_sql, dsl_params = compile_sql_metadata_filter(
            metadata_filter,
            acl_groups=acl_groups,
            column_expr="c.metadata",
        )
        if not probes or limit < 1:
            return []
        return await run_db(
            self._fetch_chunks_by_metadata_values_sync,
            workspace_id,
            kb_id,
            int(index_version),
            probes,
            int(limit),
            dsl_sql,
            dsl_params,
            bool(exclude_expired_documents),
        )

    def _fetch_chunks_by_metadata_values_sync(
        self,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        probes: List[Json],
        limit: int,
        dsl_sql: str,
        dsl_params: List[Any],
        exclude_expired_documents: bool,
    ) -> List[RetrievedChunk]:
        meta_or_sql = " OR ".join("c.metadata @> %s::jsonb" for _ in probes)
        extra_where = f"AND ({dsl_sql})" if dsl_sql else ""
        expiry_where = (
            "AND (d.expires_at IS NULL OR d.expires_at > NOW())"
            if exclude_expired_documents
            else ""
        )
        sql = f"""
            SELECT
                c.chunk_id,
                c.document_id::text AS document_id,
                d.filename,
                c.chunk_index,
                c.chunk_role,
                c.parent_chunk_id,
                c.content,
                c.metadata
            FROM public.document_chunks c
            JOIN public.kb_documents d
              ON d.id = c.document_id
             AND d.workspace_id = c.workspace_id
            WHERE c.workspace_id = %s::uuid
              AND c.kb_id = %s::uuid
              AND c.index_version = %s::int
              AND c.chunk_role IN ('standard', 'child')
              AND c.is_disabled = FALSE
              AND d.lifecycle_status = 'active'
              {expiry_where}
              {extra_where}
              AND ({meta_or_sql})
            ORDER BY c.chunk_index ASC, c.chunk_id ASC
            LIMIT %s::int
        """
        params: Tuple[Any, ...] = (
            workspace_id,
            kb_id,
            index_version,
            *dsl_params,
            *probes,
            limit,
        )
        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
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
                vector_similarity=0.0,
                fts_rank=0.0,
                exact_match_score=0.0,
                rrf_score=0.0,
                rerank_score=None,
            )
            for row in rows
        ]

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
