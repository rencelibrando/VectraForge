"""Embedding catalog registry and multi-provider router adapters."""

from services.adapters.embeddings.registry import (
    EmbeddingCatalogRegistry,
    build_custom_embedding_spec,
    is_hf_model_cached,
    is_remote_code_allowed,
    resolve_platform_api_key,
)
from services.adapters.embeddings.router import (
    PROVIDER_MAX_BATCH,
    EmbeddingRouter,
)

__all__ = [
    "EmbeddingCatalogRegistry",
    "EmbeddingRouter",
    "PROVIDER_MAX_BATCH",
    "build_custom_embedding_spec",
    "is_hf_model_cached",
    "is_remote_code_allowed",
    "resolve_platform_api_key",
]
