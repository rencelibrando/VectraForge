"""PostgreSQL + pgvector concrete adapter implementing ``BaseSemanticCache``."""

from __future__ import annotations

from contextlib import AbstractContextManager
from typing import Any, Callable, Dict, Literal, Optional, Sequence

from psycopg2 import pool as pg_pool
from psycopg2.extras import Json, RealDictCursor

from core.db import create_db_pool, get_db_connection, run_db
from services.adapters.pgvector_store import format_pgvector_literal
from services.ports.semantic_cache import BaseSemanticCache, SemanticCacheEntry

_VECTOR_CAST_BY_DIM: Dict[int, str] = {
    384: "vector(384)",
    512: "vector(512)",
    768: "vector(768)",
    1024: "vector(1024)",
    1536: "vector(1536)",
    3072: "halfvec(3072)",
}


class PgSemanticCache(BaseSemanticCache):
    """Tenant-scoped semantic cache backed by ``public.semantic_cache_entries``."""

    def __init__(
        self,
        *,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        dsn: Optional[str] = None,
        connection_factory: Optional[Callable[[], AbstractContextManager[Any]]] = None,
    ) -> None:
        self._owns_pool = False
        self._connection_factory = connection_factory
        self._store_count = 0
        if connection_pool is not None:
            self._pool: Optional[pg_pool.ThreadedConnectionPool] = connection_pool
        elif dsn is not None:
            self._pool = create_db_pool(dsn=dsn)
            self._owns_pool = True
        else:
            self._pool = None

    def close(self) -> None:
        """Close the internal pool if owned by this adapter."""
        if self._owns_pool and self._pool is not None:
            self._pool.closeall()
            self._pool = None
            self._owns_pool = False

    def _connect(self) -> AbstractContextManager[Any]:
        if self._connection_factory is not None:
            return self._connection_factory()
        return get_db_connection(self._pool)

    async def lookup(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        mode: Literal["retrieve", "chat"],
        embedding_dim: int,
        config_hash: str,
        filter_hash: str,
        query_embedding: Sequence[float],
        similarity_threshold: float = 0.96,
    ) -> Optional[SemanticCacheEntry]:
        v_cast = _VECTOR_CAST_BY_DIM.get(int(embedding_dim))
        if not v_cast:
            raise ValueError(f"Unsupported embedding_dim: {embedding_dim}")

        threshold = max(0.90, min(0.9999, float(similarity_threshold)))
        vector_literal = format_pgvector_literal(query_embedding, int(embedding_dim))
        return await run_db(
            self._lookup_sync,
            workspace_id,
            kb_id,
            int(index_version),
            mode,
            int(embedding_dim),
            v_cast,
            config_hash,
            filter_hash,
            vector_literal,
            threshold,
        )

    def _lookup_sync(
        self,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        mode: str,
        embedding_dim: int,
        v_cast: str,
        config_hash: str,
        filter_hash: str,
        vector_literal: str,
        threshold: float,
    ) -> Optional[SemanticCacheEntry]:
        sql = f"""
            SELECT
                id::text AS id,
                workspace_id::text AS workspace_id,
                kb_id::text AS kb_id,
                index_version,
                mode,
                embedding_dim,
                config_hash,
                filter_hash,
                query_text,
                response_payload,
                hit_count,
                expires_at,
                created_at,
                (1.0 - ((query_embedding::{v_cast}) <=> (%s::{v_cast})))::float AS similarity
            FROM public.semantic_cache_entries
            WHERE workspace_id = %s::uuid
              AND kb_id = %s::uuid
              AND index_version = %s::int
              AND mode = %s::text
              AND embedding_dim = %s::int
              AND config_hash = %s::text
              AND filter_hash = %s::text
              AND expires_at > NOW()
            ORDER BY (query_embedding::{v_cast}) <=> (%s::{v_cast}) ASC
            LIMIT 1
        """
        params = (
            vector_literal,
            workspace_id,
            kb_id,
            index_version,
            mode,
            embedding_dim,
            config_hash,
            filter_hash,
            vector_literal,
        )
        with self._connect() as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, params)
                row = cur.fetchone()
                if not row or float(row.get("similarity") or 0.0) < threshold:
                    conn.commit()
                    return None
                cur.execute(
                    """
                    UPDATE public.semantic_cache_entries
                    SET hit_count = hit_count + 1,
                        last_hit_at = NOW()
                    WHERE id = %s::uuid
                    RETURNING hit_count
                    """,
                    (row["id"],),
                )
                updated = cur.fetchone()
            conn.commit()

        return SemanticCacheEntry(
            id=str(row["id"]),
            workspace_id=str(row["workspace_id"]),
            kb_id=str(row["kb_id"]),
            index_version=int(row["index_version"]),
            mode=row["mode"],
            embedding_dim=int(row["embedding_dim"]),
            config_hash=str(row["config_hash"]),
            filter_hash=str(row["filter_hash"]),
            query_text=str(row["query_text"]),
            response_payload=dict(row["response_payload"] or {}),
            similarity=float(row["similarity"] or 0.0),
            hit_count=int((updated or {}).get("hit_count") or (row["hit_count"] + 1)),
            expires_at=row.get("expires_at"),
            created_at=row.get("created_at"),
        )

    async def store(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        mode: Literal["retrieve", "chat"],
        embedding_dim: int,
        config_hash: str,
        filter_hash: str,
        query_text: str,
        query_embedding: Sequence[float],
        response_payload: Dict[str, Any],
        ttl_seconds: int = 3600,
    ) -> str:
        vector_literal = format_pgvector_literal(query_embedding, int(embedding_dim))
        ttl = max(60, int(ttl_seconds))
        self._store_count += 1
        should_sweep = (self._store_count % 50) == 0
        return await run_db(
            self._store_sync,
            workspace_id,
            kb_id,
            int(index_version),
            mode,
            int(embedding_dim),
            config_hash,
            filter_hash,
            query_text,
            vector_literal,
            response_payload,
            ttl,
            should_sweep,
        )

    def _store_sync(
        self,
        workspace_id: str,
        kb_id: str,
        index_version: int,
        mode: str,
        embedding_dim: int,
        config_hash: str,
        filter_hash: str,
        query_text: str,
        vector_literal: str,
        response_payload: Dict[str, Any],
        ttl_seconds: int,
        should_sweep: bool,
    ) -> str:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    INSERT INTO public.semantic_cache_entries (
                        workspace_id,
                        kb_id,
                        index_version,
                        mode,
                        embedding_dim,
                        config_hash,
                        filter_hash,
                        query_text,
                        query_embedding,
                        response_payload,
                        expires_at
                    )
                    VALUES (
                        %s::uuid,
                        %s::uuid,
                        %s::int,
                        %s::text,
                        %s::int,
                        %s::text,
                        %s::text,
                        %s::text,
                        %s::vector,
                        %s::jsonb,
                        NOW() + (%s::int * INTERVAL '1 second')
                    )
                    RETURNING id::text
                    """,
                    (
                        workspace_id,
                        kb_id,
                        index_version,
                        mode,
                        embedding_dim,
                        config_hash,
                        filter_hash,
                        query_text,
                        vector_literal,
                        Json(response_payload),
                        ttl_seconds,
                    ),
                )
                entry_id = str(cur.fetchone()[0])
                if should_sweep:
                    cur.execute(
                        """
                        DELETE FROM public.semantic_cache_entries
                        WHERE id IN (
                            SELECT id
                            FROM public.semantic_cache_entries
                            WHERE expires_at <= NOW()
                            LIMIT 250
                        )
                        """
                    )
            conn.commit()
        return entry_id

    async def invalidate_kb(self, *, workspace_id: str, kb_id: str) -> int:
        return await run_db(self._invalidate_kb_sync, workspace_id, kb_id)

    def _invalidate_kb_sync(self, workspace_id: str, kb_id: str) -> int:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute(
                    """
                    DELETE FROM public.semantic_cache_entries
                    WHERE workspace_id = %s::uuid
                      AND kb_id = %s::uuid
                    """,
                    (workspace_id, kb_id),
                )
                deleted = cur.rowcount or 0
            conn.commit()
        return int(deleted)

    async def purge_expired(self) -> int:
        return await run_db(self._purge_expired_sync)

    def _purge_expired_sync(self) -> int:
        with self._connect() as conn:
            with conn.cursor() as cur:
                cur.execute("DELETE FROM public.semantic_cache_entries WHERE expires_at <= NOW()")
                deleted = cur.rowcount or 0
            conn.commit()
        return int(deleted)
