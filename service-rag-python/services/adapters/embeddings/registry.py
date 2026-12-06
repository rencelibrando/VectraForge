"""Embedding catalog registry loading model specs from PostgreSQL and env config.

Provides:
- TTL-cached lookup of ``EmbeddingModelSpec`` entries from ``public.embedding_models``
- Optional caller cursor reuse so callers never check out a nested DB connection
- Custom embedding ``llm_connections`` spec resolution
- Offline HuggingFace cache readiness checks (when ``HF_HUB_OFFLINE=1``)
- Platform-level fallback API key resolution (12-Factor env config)
"""

from __future__ import annotations

import os
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor

from core.config import EMBEDDING_CATALOG_TTL_SECONDS
from core.db import get_db_connection, run_db
from schemas.contracts import SUPPORTED_EMBEDDING_DIMS, EmbeddingModelSpec

PLATFORM_API_KEY_ENV_MAP: Dict[str, str] = {
    "openai": "PLATFORM_OPENAI_API_KEY",
    "google_gemini": "PLATFORM_GEMINI_API_KEY",
    "cohere": "PLATFORM_COHERE_API_KEY",
    "voyage": "PLATFORM_VOYAGE_API_KEY",
    "jina": "PLATFORM_JINA_API_KEY",
    "mistral": "PLATFORM_MISTRAL_API_KEY",
}

_SELECT_SPEC_COLUMNS = """
    SELECT
        id,
        provider,
        model_name,
        dimensions,
        max_tokens,
        deployment_type,
        query_prefix,
        passage_prefix,
        supports_matryoshka,
        matryoshka_dims,
        requires_remote_code
    FROM public.embedding_models
"""


def is_remote_code_allowed() -> bool:
    """Return True only when ``ALLOW_TRUST_REMOTE_CODE_MODELS=true``."""
    return os.getenv("ALLOW_TRUST_REMOTE_CODE_MODELS", "false").strip().lower() == "true"


def is_hf_offline_mode() -> bool:
    """Return True if HuggingFace offline mode is enabled."""
    return (
        os.getenv("HF_HUB_OFFLINE", "0").strip() == "1"
        or os.getenv("TRANSFORMERS_OFFLINE", "0").strip() == "1"
    )


def get_hf_hub_cache_dir() -> Path:
    """Resolve the HuggingFace Hub cache directory from env vars or default path."""
    explicit_hub = os.getenv("HUGGINGFACE_HUB_CACHE", "").strip()
    if explicit_hub:
        return Path(explicit_hub)
    hf_home = os.getenv("HF_HOME", "").strip()
    if hf_home:
        return Path(hf_home) / "hub"
    return Path.home() / ".cache" / "huggingface" / "hub"


def is_hf_model_cached(model_name: str, *, cache_dir: Optional[Path] = None) -> bool:
    """Check whether a local HuggingFace model already has a non-empty snapshot on disk."""
    if not model_name:
        return False
    base = cache_dir or get_hf_hub_cache_dir()
    normalized = "models--" + model_name.strip().replace("/", "--")
    snapshots_dir = base / normalized / "snapshots"
    if not snapshots_dir.is_dir():
        return False
    try:
        for child in snapshots_dir.iterdir():
            if not child.is_dir():
                continue
            try:
                if any(entry.is_file() or entry.is_symlink() for entry in child.iterdir()):
                    return True
            except OSError:
                continue
        return False
    except OSError:
        return False


def resolve_platform_api_key(provider: str) -> Optional[str]:
    """Resolve optional platform-managed fallback API key for a cloud provider."""
    env_var = PLATFORM_API_KEY_ENV_MAP.get((provider or "").strip().lower())
    if not env_var:
        return None
    val = os.getenv(env_var, "").strip()
    return val or None


def build_custom_embedding_spec(
    *,
    catalog_id: str = "custom/openai-compatible",
    provider: str = "custom_openai",
    model_name: str,
    dimensions: int,
    max_tokens: int = 8192,
) -> EmbeddingModelSpec:
    """Construct a validated ``EmbeddingModelSpec`` for a workspace custom connection."""
    if dimensions not in SUPPORTED_EMBEDDING_DIMS:
        raise ValueError(
            f"Unsupported custom embedding dimension {dimensions}; expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}"
        )
    return EmbeddingModelSpec(
        id=catalog_id,
        provider=provider,
        model_name=model_name,
        dimensions=dimensions,
        deployment_type="custom_api",
        max_tokens=max_tokens,
        query_prefix="",
        passage_prefix="",
        supports_matryoshka=False,
        matryoshka_dims=[],
        requires_remote_code=False,
    )


def _row_to_spec(row: Dict[str, Any]) -> EmbeddingModelSpec:
    return EmbeddingModelSpec(
        id=str(row["id"]),
        provider=str(row["provider"]),
        model_name=str(row["model_name"]),
        dimensions=int(row["dimensions"]),
        deployment_type=str(row["deployment_type"]),  # type: ignore[arg-type]
        max_tokens=int(row.get("max_tokens") or 512),
        query_prefix=str(row.get("query_prefix") or ""),
        passage_prefix=str(row.get("passage_prefix") or ""),
        supports_matryoshka=bool(row.get("supports_matryoshka", False)),
        matryoshka_dims=[int(d) for d in (row.get("matryoshka_dims") or [])],
        requires_remote_code=bool(row.get("requires_remote_code", False)),
    )


class EmbeddingCatalogRegistry:
    """TTL-cached registry backed by ``public.embedding_models`` plus in-memory overrides."""

    def __init__(
        self,
        *,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        initial_specs: Optional[List[EmbeddingModelSpec]] = None,
        cache_ttl_seconds: Optional[float] = None,
    ) -> None:
        self._pool = connection_pool
        self._overrides: Dict[str, EmbeddingModelSpec] = {}
        self._cache_ttl = (
            max(0.0, float(cache_ttl_seconds))
            if cache_ttl_seconds is not None
            else max(
                0.0,
                float(
                    os.getenv(
                        "EMBEDDING_CATALOG_TTL_SECONDS",
                        str(EMBEDDING_CATALOG_TTL_SECONDS),
                    )
                ),
            )
        )
        self._cache_lock = threading.Lock()
        self._cached_catalog: Optional[Dict[str, EmbeddingModelSpec]] = None
        self._cache_expires_at: float = 0.0
        if initial_specs:
            for spec in initial_specs:
                self._overrides[spec.id] = spec

    def register_override(self, spec: EmbeddingModelSpec) -> None:
        """Register an in-memory spec override (useful for tests or dynamic extensions)."""
        self._overrides[spec.id] = spec

    def invalidate_cache(self) -> None:
        """Clear the in-memory embedding catalog TTL cache."""
        with self._cache_lock:
            self._cached_catalog = None
            self._cache_expires_at = 0.0

    def _get_cached_catalog(self) -> Optional[Dict[str, EmbeddingModelSpec]]:
        if self._cache_ttl <= 0.0:
            return None
        with self._cache_lock:
            if self._cached_catalog is not None and time.monotonic() < self._cache_expires_at:
                return self._cached_catalog
        return None

    def _load_catalog_sync(self, *, cursor: Optional[Any] = None) -> Dict[str, EmbeddingModelSpec]:
        cached = self._get_cached_catalog()
        if cached is not None:
            return cached

        sql = f"{_SELECT_SPEC_COLUMNS} WHERE is_enabled = TRUE ORDER BY deployment_type ASC, display_name ASC"
        if cursor is not None:
            cursor.execute(sql)
            rows = cursor.fetchall()
        else:
            with get_db_connection(self._pool) as conn:
                with conn.cursor(cursor_factory=RealDictCursor) as cur:
                    cur.execute(sql)
                    rows = cur.fetchall()
                conn.commit()

        catalog = {str(r["id"]): _row_to_spec(dict(r)) for r in rows}
        if self._cache_ttl > 0.0:
            with self._cache_lock:
                self._cached_catalog = catalog
                self._cache_expires_at = time.monotonic() + self._cache_ttl
        return catalog

    def get_spec_sync(
        self, model_id: str, *, cursor: Optional[Any] = None
    ) -> EmbeddingModelSpec:
        """Resolve an embedding model spec, reusing TTL cache or an existing DB cursor."""
        key = (model_id or "").strip()
        if not key:
            raise KeyError("Embedding model_id must be non-empty.")
        if key in self._overrides:
            return self._overrides[key]

        catalog = self._load_catalog_sync(cursor=cursor)
        spec = catalog.get(key)
        if spec is None:
            raise KeyError(f"Unknown or disabled embedding model '{key}'.")
        return spec

    async def get_spec(self, model_id: str) -> EmbeddingModelSpec:
        key = (model_id or "").strip()
        if key in self._overrides:
            return self._overrides[key]
        cached = self._get_cached_catalog()
        if cached is not None:
            spec = cached.get(key)
            if spec is not None:
                return spec
            raise KeyError(f"Unknown or disabled embedding model '{key}'.")
        return await run_db(self.get_spec_sync, key)

    def list_specs_sync(self, *, cursor: Optional[Any] = None) -> List[EmbeddingModelSpec]:
        catalog = dict(self._load_catalog_sync(cursor=cursor))
        catalog.update(self._overrides)
        return list(catalog.values())

    async def list_specs(self) -> List[EmbeddingModelSpec]:
        cached = self._get_cached_catalog()
        if cached is not None:
            merged = dict(cached)
            merged.update(self._overrides)
            return list(merged.values())
        return await run_db(self.list_specs_sync)


default_embedding_catalog_registry = EmbeddingCatalogRegistry()
