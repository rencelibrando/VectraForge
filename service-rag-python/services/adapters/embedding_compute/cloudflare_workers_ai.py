"""E5: Cloudflare Workers AI REST adapter with built-in @cf/* catalog mapping."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional
from urllib.parse import quote

from schemas.contracts import EmbeddingComputeTargetConfig
from services.adapters.embedding_compute.base import (
    BaseHttpEmbeddingComputeProvider,
    parse_vector_matrix,
)
from services.ports.embedding_compute import EmbeddingComputeError

CLOUDFLARE_MODEL_MAP: Dict[str, str] = {
    "BAAI/bge-m3": "@cf/baai/bge-m3",
    "BAAI/bge-large-en-v1.5": "@cf/baai/bge-large-en-v1.5",
    "BAAI/bge-base-en-v1.5": "@cf/baai/bge-base-en-v1.5",
    "BAAI/bge-small-en-v1.5": "@cf/baai/bge-small-en-v1.5",
}


def resolve_cloudflare_model_id(model_id: str) -> str:
    """Map a HuggingFace catalog ID to its Cloudflare Workers AI ``@cf/*`` identifier."""
    clean = (model_id or "").strip()
    if clean.startswith("@cf/") or clean.startswith("@hf/"):
        return clean
    return CLOUDFLARE_MODEL_MAP.get(clean, clean)


class CloudflareWorkersAiComputeProvider(BaseHttpEmbeddingComputeProvider):
    """Adapter for Cloudflare Workers AI ``/ai/run/@cf/...`` REST embedding endpoints."""

    provider_key: str = "cloudflare_workers_ai"

    def _resolve_url(self, target: EmbeddingComputeTargetConfig, cf_model: str) -> str:
        raw = target.endpoint_url.strip().rstrip("/")
        account_id = str(target.provider_config.get("account_id") or "").strip()
        if "{account_id}" in raw:
            if not account_id:
                raise EmbeddingComputeError(
                    "PROVIDER_BAD_REQUEST",
                    "Cloudflare Workers AI target requires provider_config.account_id.",
                    status_code=400,
                    retryable=False,
                    target_id=target.id,
                )
            raw = raw.replace("{account_id}", quote(account_id, safe=""))
        if "{model}" in raw:
            return raw.replace("{model}", cf_model)
        if "/ai/run/" in raw:
            return raw
        if raw.endswith("/ai/run"):
            return f"{raw}/{cf_model}"
        if account_id and (
            raw == "https://api.cloudflare.com/client/v4"
            or raw.endswith("/client/v4")
        ):
            return f"{raw}/accounts/{quote(account_id, safe='')}/ai/run/{cf_model}"
        return f"{raw}/{cf_model}"

    async def embed_batch(
        self,
        texts: List[str],
        *,
        remote_model_id: str,
        mode: Literal["query", "passage"],
        target_dim: Optional[int],
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        cf_model = resolve_cloudflare_model_id(remote_model_id)
        url = self._resolve_url(target, cf_model)
        payload: Dict[str, Any] = {"text": texts}
        pooling = str(target.provider_config.get("pooling") or "").strip()
        if pooling:
            payload["pooling"] = pooling

        body = await self._request_json("POST", url, target=target, json_body=payload)
        if not isinstance(body, dict):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                "Cloudflare Workers AI response must be a JSON object.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )
        if body.get("success") is False:
            errors = body.get("errors") or []
            detail = (
                str(errors[0].get("message"))
                if errors and isinstance(errors[0], dict) and errors[0].get("message")
                else "Cloudflare Workers AI returned success=false."
            )
            raise EmbeddingComputeError(
                "PROVIDER_UPSTREAM_ERROR",
                detail,
                status_code=502,
                retryable=True,
                target_id=target.id,
            )
        result = body.get("result")
        raw_vectors = result.get("data") if isinstance(result, dict) else body.get("data")
        vectors = parse_vector_matrix(raw_vectors, provider=self.provider_key, target_id=target.id)
        if len(vectors) != len(texts):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                f"Expected {len(texts)} vectors from Cloudflare Workers AI, got {len(vectors)}.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )
        return vectors
