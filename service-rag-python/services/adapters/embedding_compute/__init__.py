"""Registry builder and exports for remote cloud embedding compute adapters."""

from __future__ import annotations

from typing import Awaitable, Callable, Optional

import httpx

from services.adapters.embedding_compute.cloudflare_workers_ai import (
    CLOUDFLARE_MODEL_MAP,
    CloudflareWorkersAiComputeProvider,
    resolve_cloudflare_model_id,
)
from services.adapters.embedding_compute.custom_http import CustomHttpComputeProvider
from services.adapters.embedding_compute.huggingface_tei import HuggingFaceTeiComputeProvider
from services.adapters.embedding_compute.modal_endpoint import ModalEndpointComputeProvider
from services.adapters.embedding_compute.openai_compatible import (
    OpenAICompatibleComputeProvider,
    VectraForgeWorkerComputeProvider,
)
from services.adapters.embedding_compute.runpod_serverless import RunPodServerlessComputeProvider
from services.ports.embedding_compute import EmbeddingComputeRegistry


def build_default_embedding_compute_registry(
    *,
    http_client: Optional[httpx.AsyncClient] = None,
    sleep_fn: Optional[Callable[[float], Awaitable[None]]] = None,
    max_retries: int = 3,
) -> EmbeddingComputeRegistry:
    """Build the default OCP registry containing all Phase 15 compute adapters."""
    registry = EmbeddingComputeRegistry()
    kwargs = {
        "http_client": http_client,
        "sleep_fn": sleep_fn,
        "max_retries": max_retries,
    }
    registry.register(HuggingFaceTeiComputeProvider(**kwargs))
    registry.register(RunPodServerlessComputeProvider(**kwargs))
    registry.register(ModalEndpointComputeProvider(**kwargs))
    registry.register(CloudflareWorkersAiComputeProvider(**kwargs))
    registry.register(OpenAICompatibleComputeProvider(**kwargs))
    registry.register(VectraForgeWorkerComputeProvider(**kwargs))
    registry.register(CustomHttpComputeProvider(**kwargs))
    return registry


__all__ = [
    "CLOUDFLARE_MODEL_MAP",
    "CloudflareWorkersAiComputeProvider",
    "CustomHttpComputeProvider",
    "HuggingFaceTeiComputeProvider",
    "ModalEndpointComputeProvider",
    "OpenAICompatibleComputeProvider",
    "RunPodServerlessComputeProvider",
    "VectraForgeWorkerComputeProvider",
    "build_default_embedding_compute_registry",
    "resolve_cloudflare_model_id",
]
