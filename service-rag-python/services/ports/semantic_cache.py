"""Abstract port and hash helpers for tenant-scoped semantic retrieval/chat caching."""

from __future__ import annotations

from abc import ABC, abstractmethod
from datetime import datetime
import hashlib
import json
from typing import Any, Dict, Literal, Optional, Sequence

from pydantic import BaseModel, ConfigDict, Field


class SemanticCacheEntry(BaseModel):
    """Cached response matched by vector similarity within strict tenant & config scope."""

    model_config = ConfigDict(extra="forbid")

    id: str
    workspace_id: str
    kb_id: str
    index_version: int = Field(ge=1)
    mode: Literal["retrieve", "chat"]
    embedding_dim: int
    config_hash: str
    filter_hash: str
    query_text: str
    response_payload: Dict[str, Any]
    similarity: float = 1.0
    hit_count: int = 0
    expires_at: Optional[datetime] = None
    created_at: Optional[datetime] = None


def compute_semantic_config_hash(
    *,
    mode: Literal["retrieve", "chat"],
    kb_id: str,
    index_version: int,
    embedding_model_id: str,
    embedding_dim: int,
    retrieval_config: Optional[Dict[str, Any]],
    system_prompt: str = "",
    prompt_config: Optional[Dict[str, Any]] = None,
    generation_config: Optional[Dict[str, Any]] = None,
    guardrail_config: Optional[Dict[str, Any]] = None,
    primary_llm_id: Optional[str] = None,
    include_citations: bool = True,
    exclude_expired_documents: bool = True,
) -> str:
    """Build deterministic SHA-256 scope hash so prompt/model/retrieval changes invalidate cache."""
    retrieval_clean = dict(retrieval_config or {})
    retrieval_clean.pop("semantic_cache", None)
    payload: Dict[str, Any] = {
        "mode": mode,
        "kb_id": kb_id,
        "index_version": int(index_version),
        "embedding_model_id": embedding_model_id,
        "embedding_dim": int(embedding_dim),
        "exclude_expired_documents": bool(exclude_expired_documents),
        "retrieval_config": retrieval_clean,
    }
    if mode == "chat":
        payload.update(
            {
                "system_prompt": system_prompt,
                "prompt_config": dict(prompt_config or {}),
                "generation_config": dict(generation_config or {}),
                "guardrail_config": dict(guardrail_config or {}),
                "primary_llm_id": primary_llm_id or "",
                "include_citations": bool(include_citations),
            }
        )
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def compute_semantic_filter_hash(
    *,
    merged_filter: Optional[Dict[str, Any]],
    acl_groups: Optional[Sequence[str]],
) -> str:
    """Hash normalized metadata filter AST and caller ACL groups so ACLs never bleed across cache."""
    payload = {
        "filter": merged_filter,
        "acl_groups": sorted(acl_groups) if acl_groups is not None else None,
    }
    encoded = json.dumps(payload, sort_keys=True, separators=(",", ":"), default=str)
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


class BaseSemanticCache(ABC):
    """Hexagonal port decoupling RAG pipeline stages from concrete semantic cache storage."""

    @abstractmethod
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
        """Return highest-similarity non-expired cache entry meeting threshold, if any."""
        ...

    @abstractmethod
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
        """Persist a semantic cache entry scoped to tenant, KB version, config, and filters."""
        ...

    @abstractmethod
    async def invalidate_kb(self, *, workspace_id: str, kb_id: str) -> int:
        """Delete all cached entries for a Knowledge Base inside a workspace."""
        ...

    @abstractmethod
    async def purge_expired(self) -> int:
        """Remove expired cache entries and return rows deleted."""
        ...
