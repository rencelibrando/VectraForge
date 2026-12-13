"""E6: OpenAI-compatible remote GPU servers (vLLM, Infinity, Ollama, VectraForge Worker)."""

from __future__ import annotations

import time
from typing import Any, Dict, List, Literal, Optional

from schemas.contracts import EmbeddingComputeProbeResponse, EmbeddingComputeTargetConfig
from services.adapters.embedding_compute.base import (
    BaseHttpEmbeddingComputeProvider,
    parse_vector_matrix,
)
from services.ports.embedding_compute import EmbeddingComputeError


class OpenAICompatibleComputeProvider(BaseHttpEmbeddingComputeProvider):
    """Adapter for remote OpenAI-compatible ``/embeddings`` servers."""

    provider_key: str = "openai_compatible"

    def _resolve_embeddings_url(self, target: EmbeddingComputeTargetConfig) -> str:
        clean = target.endpoint_url.strip().rstrip("/")
        if clean.endswith("/embeddings"):
            return clean
        return f"{clean}/embeddings"

    async def embed_batch(
        self,
        texts: List[str],
        *,
        remote_model_id: str,
        mode: Literal["query", "passage"],
        target_dim: Optional[int],
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        url = self._resolve_embeddings_url(target)
        payload: Dict[str, Any] = {"model": remote_model_id, "input": texts}
        if target_dim is not None and bool(target.provider_config.get("send_dimensions", False)):
            payload["dimensions"] = int(target_dim)

        body = await self._request_json("POST", url, target=target, json_body=payload)
        vectors = parse_vector_matrix(body, provider=self.provider_key, target_id=target.id)
        if len(vectors) != len(texts):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                f"Expected {len(texts)} vectors from OpenAI-compatible compute target, got {len(vectors)}.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )
        return vectors


class VectraForgeWorkerComputeProvider(OpenAICompatibleComputeProvider):
    """Adapter tailored to the turnkey ``deploy/embedding-worker/`` microservice."""

    provider_key: str = "vectraforge_worker"

    def _resolve_worker_root(self, target: EmbeddingComputeTargetConfig) -> str:
        clean = target.endpoint_url.strip().rstrip("/")
        if clean.endswith("/v1/embeddings"):
            return clean[: -len("/v1/embeddings")]
        if clean.endswith("/v1"):
            return clean[: -len("/v1")]
        return clean

    def _resolve_embeddings_url(self, target: EmbeddingComputeTargetConfig) -> str:
        root = self._resolve_worker_root(target)
        return f"{root}/v1/embeddings"

    async def probe(
        self,
        target: EmbeddingComputeTargetConfig,
        *,
        catalog_model_id: str,
        remote_model_id: str,
        expected_dim: int,
    ) -> EmbeddingComputeProbeResponse:
        root = self._resolve_worker_root(target)
        worker_device: Optional[str] = None
        worker_gpu_name: Optional[str] = None
        started = time.monotonic()
        try:
            health = await self._request_json("GET", f"{root}/health", target=target)
            if isinstance(health, dict):
                raw_dev = health.get("device")
                raw_gpu = health.get("gpu_name")
                worker_device = str(raw_dev) if raw_dev else None
                worker_gpu_name = str(raw_gpu) if raw_gpu else None
        except EmbeddingComputeError as exc:
            # Propagate SSRF/auth failures directly instead of masking them behind embed probe.
            if exc.code in ("SSRF_BLOCKED", "PROVIDER_AUTH_FAILED"):
                latency_ms = max(0, int((time.monotonic() - started) * 1000))
                return EmbeddingComputeProbeResponse(
                    ok=False,
                    provider=target.provider,
                    catalog_model_id=catalog_model_id,
                    remote_model_id=remote_model_id,
                    latency_ms=latency_ms,
                    expected_dimensions=expected_dim,
                    dimension_match=False,
                    error_code=exc.code,
                    error=exc.message,
                )

        result = await super().probe(
            target,
            catalog_model_id=catalog_model_id,
            remote_model_id=remote_model_id,
            expected_dim=expected_dim,
        )
        return result.model_copy(
            update={
                "worker_device": worker_device,
                "worker_gpu_name": worker_gpu_name,
            }
        )
