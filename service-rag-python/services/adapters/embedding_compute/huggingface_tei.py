"""E2: HuggingFace Text Embeddings Inference (TEI) & Dedicated Inference Endpoints adapter."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from schemas.contracts import EmbeddingComputeTargetConfig
from services.adapters.embedding_compute.base import (
    BaseHttpEmbeddingComputeProvider,
    parse_vector_matrix,
)
from services.ports.embedding_compute import EmbeddingComputeError


class HuggingFaceTeiComputeProvider(BaseHttpEmbeddingComputeProvider):
    """Adapter for HuggingFace TEI (/embed) and HF Dedicated Inference Endpoints."""

    provider_key: str = "huggingface_tei"

    def _resolve_url(self, target: EmbeddingComputeTargetConfig) -> str:
        base = target.endpoint_url.strip().rstrip("/")
        wire_format = str(target.provider_config.get("wire_format") or "tei").strip().lower()
        if wire_format == "openai":
            if base.endswith("/embeddings"):
                return base
            if base.endswith("/v1"):
                return f"{base}/embeddings"
            return f"{base}/v1/embeddings"
        if base.endswith("/embed"):
            return base
        return f"{base}/embed"

    async def embed_batch(
        self,
        texts: List[str],
        *,
        remote_model_id: str,
        mode: Literal["query", "passage"],
        target_dim: Optional[int],
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        wire_format = str(target.provider_config.get("wire_format") or "tei").strip().lower()
        url = self._resolve_url(target)
        if wire_format == "openai":
            payload: Dict[str, Any] = {"model": remote_model_id, "input": texts}
            if target_dim is not None and bool(target.provider_config.get("send_dimensions", False)):
                payload["dimensions"] = int(target_dim)
        else:
            payload = {
                "inputs": texts,
                "truncate": bool(target.provider_config.get("truncate", True)),
                "normalize": bool(target.provider_config.get("normalize", True)),
            }

        # HF Dedicated Inference Endpoints return HTTP 503 during cold-start model loading.
        body = await self._request_json(
            "POST",
            url,
            target=target,
            json_body=payload,
            retry_on_statuses=(503,),
        )
        vectors = parse_vector_matrix(body, provider=self.provider_key, target_id=target.id)
        if len(vectors) != len(texts):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                f"Expected {len(texts)} vectors from HuggingFace TEI, got {len(vectors)}.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )
        return vectors
