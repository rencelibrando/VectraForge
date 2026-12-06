"""Deterministic in-memory ``BaseSemanticCache`` adapter for unit and contract tests."""

from __future__ import annotations

from datetime import datetime, timezone
import math
import time
from typing import Any, Callable, Dict, List, Literal, Optional, Sequence
import uuid

from schemas.contracts import SUPPORTED_EMBEDDING_DIMS
from services.ports.semantic_cache import BaseSemanticCache, SemanticCacheEntry


def _cosine_similarity(a: Sequence[float], b: Sequence[float]) -> float:
    dot = 0.0
    norm_a = 0.0
    norm_b = 0.0
    for x, y in zip(a, b):
        fx = float(x)
        fy = float(y)
        dot += fx * fy
        norm_a += fx * fx
        norm_b += fy * fy
    if norm_a <= 0.0 or norm_b <= 0.0:
        return 0.0
    return dot / (math.sqrt(norm_a) * math.sqrt(norm_b))


class InMemorySemanticCache(BaseSemanticCache):
    """In-memory semantic cache with injectable clock and exact parity semantics."""

    def __init__(self, *, clock: Optional[Callable[[], float]] = None) -> None:
        self._clock: Callable[[], float] = clock or time.time
        self._entries: Dict[str, Dict[str, Any]] = {}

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
        if embedding_dim not in SUPPORTED_EMBEDDING_DIMS:
            raise ValueError(f"Unsupported embedding_dim: {embedding_dim}")
        if len(query_embedding) != embedding_dim:
            raise ValueError("Vector dimension mismatch.")

        threshold = max(0.90, min(0.9999, float(similarity_threshold)))
        now_ts = self._clock()
        best: Optional[tuple[float, Dict[str, Any]]] = None

        for row in self._entries.values():
            if row["expires_ts"] <= now_ts:
                continue
            if (
                row["workspace_id"] != workspace_id
                or row["kb_id"] != kb_id
                or row["index_version"] != int(index_version)
                or row["mode"] != mode
                or row["embedding_dim"] != int(embedding_dim)
                or row["config_hash"] != config_hash
                or row["filter_hash"] != filter_hash
            ):
                continue
            sim = _cosine_similarity(row["query_embedding"], query_embedding)
            if sim >= threshold and (best is None or sim > best[0]):
                best = (sim, row)

        if best is None:
            return None

        sim, hit_row = best
        hit_row["hit_count"] += 1
        return SemanticCacheEntry(
            id=hit_row["id"],
            workspace_id=hit_row["workspace_id"],
            kb_id=hit_row["kb_id"],
            index_version=hit_row["index_version"],
            mode=hit_row["mode"],
            embedding_dim=hit_row["embedding_dim"],
            config_hash=hit_row["config_hash"],
            filter_hash=hit_row["filter_hash"],
            query_text=hit_row["query_text"],
            response_payload=dict(hit_row["response_payload"]),
            similarity=float(sim),
            hit_count=int(hit_row["hit_count"]),
            expires_at=datetime.fromtimestamp(hit_row["expires_ts"], tz=timezone.utc),
            created_at=datetime.fromtimestamp(hit_row["created_ts"], tz=timezone.utc),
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
        if embedding_dim not in SUPPORTED_EMBEDDING_DIMS:
            raise ValueError(f"Unsupported embedding_dim: {embedding_dim}")
        if len(query_embedding) != embedding_dim:
            raise ValueError("Vector dimension mismatch.")

        entry_id = str(uuid.uuid4())
        now_ts = self._clock()
        ttl = max(60, int(ttl_seconds))
        self._entries[entry_id] = {
            "id": entry_id,
            "workspace_id": workspace_id,
            "kb_id": kb_id,
            "index_version": int(index_version),
            "mode": mode,
            "embedding_dim": int(embedding_dim),
            "config_hash": config_hash,
            "filter_hash": filter_hash,
            "query_text": query_text,
            "query_embedding": [float(v) for v in query_embedding],
            "response_payload": dict(response_payload),
            "hit_count": 0,
            "created_ts": now_ts,
            "expires_ts": now_ts + ttl,
        }
        return entry_id

    async def invalidate_kb(self, *, workspace_id: str, kb_id: str) -> int:
        to_delete: List[str] = [
            entry_id
            for entry_id, row in self._entries.items()
            if row["workspace_id"] == workspace_id and row["kb_id"] == kb_id
        ]
        for entry_id in to_delete:
            del self._entries[entry_id]
        return len(to_delete)

    async def purge_expired(self) -> int:
        now_ts = self._clock()
        expired = [
            entry_id for entry_id, row in self._entries.items() if row["expires_ts"] <= now_ts
        ]
        for entry_id in expired:
            del self._entries[entry_id]
        return len(expired)
