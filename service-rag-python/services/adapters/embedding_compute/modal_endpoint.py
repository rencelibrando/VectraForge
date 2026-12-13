"""E4: Modal serverless GPU web endpoint adapter."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from schemas.contracts import EmbeddingComputeTargetConfig
from services.adapters.embedding_compute.base import (
    BaseHttpEmbeddingComputeProvider,
    parse_vector_matrix,
)
from services.ports.embedding_compute import EmbeddingComputeError


class ModalEndpointComputeProvider(BaseHttpEmbeddingComputeProvider):
    """Adapter for Modal @modal.fastapi_endpoint or Modal ASGI embedding endpoints."""

    provider_key: str = "modal_endpoint"

    def _resolve_url(self, target: EmbeddingComputeTargetConfig) -> str:
        base = target.endpoint_url.strip().rstrip("/")
        endpoint_path = str(target.provider_config.get("endpoint_path") or "").strip()
        if endpoint_path:
            normalized_path = endpoint_path if endpoint_path.startswith("/") else f"/{endpoint_path}"
            if base.endswith(normalized_path):
                return base
            return f"{base}{normalized_path}"
        if base.endswith("/v1"):
            return f"{base}/embeddings"
        return base

    async def embed_batch(
        self,
        texts: List[str],
        *,
        remote_model_id: str,
        mode: Literal["query", "passage"],
        target_dim: Optional[int],
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        wire_format = str(target.provider_config.get("wire_format") or "openai").strip().lower()
        url = self._resolve_url(target)
        if wire_format == "modal_native":
            payload: Dict[str, Any] = {
                "model": remote_model_id,
                "inputs": texts,
                "mode": mode,
            }
            if target_dim is not None and bool(target.provider_config.get("send_dimensions", False)):
                payload["dimensions"] = int(target_dim)
        else:
            payload = {"model": remote_model_id, "input": texts}
            if target_dim is not None and bool(target.provider_config.get("send_dimensions", False)):
                payload["dimensions"] = int(target_dim)

        body = await self._request_json("POST", url, target=target, json_body=payload)
        vectors = parse_vector_matrix(body, provider=self.provider_key, target_id=target.id)
        if len(vectors) != len(texts):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                f"Expected {len(vectors)} == {len(texts)} vectors from Modal endpoint.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )
        return vectors
