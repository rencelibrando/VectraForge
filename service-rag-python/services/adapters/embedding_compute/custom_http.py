"""E7: Custom HTTP adapter with typed JSON AST substitution for bespoke GPU endpoints."""

from __future__ import annotations

from typing import Any, Dict, List, Literal, Optional

from schemas.contracts import EmbeddingComputeTargetConfig
from services.adapters.embedding_compute.base import (
    BaseHttpEmbeddingComputeProvider,
    parse_vector_matrix,
)
from services.adapters.llm_providers.custom_http import extract_by_path, substitute_template_ast
from services.ports.embedding_compute import EmbeddingComputeError

_ALLOWED_METHODS = frozenset({"POST", "PUT"})
_DEFAULT_BODY_TEMPLATE: Dict[str, Any] = {
    "model": "{{model_id}}",
    "input": "{{texts}}",
}


class CustomHttpComputeProvider(BaseHttpEmbeddingComputeProvider):
    """Typed JSON AST embedding compute adapter (SageMaker, Cloud Run, Azure ML, custom)."""

    provider_key: str = "custom_http"

    async def embed_batch(
        self,
        texts: List[str],
        *,
        remote_model_id: str,
        mode: Literal["query", "passage"],
        target_dim: Optional[int],
        target: EmbeddingComputeTargetConfig,
    ) -> List[List[float]]:
        method = str(target.provider_config.get("method") or "POST").strip().upper()
        if method not in _ALLOWED_METHODS:
            raise EmbeddingComputeError(
                "PROVIDER_BAD_REQUEST",
                f"Unsupported custom_http method '{method}'. Allowed: POST, PUT.",
                status_code=400,
                retryable=False,
                target_id=target.id,
            )

        template = target.provider_config.get("body_template")
        if template is None:
            template = _DEFAULT_BODY_TEMPLATE
        elif not isinstance(template, (dict, list)):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_REQUEST",
                "custom_http provider_config.body_template must be a JSON object or array.",
                status_code=400,
                retryable=False,
                target_id=target.id,
            )

        variables: Dict[str, Any] = {
            "model_id": remote_model_id,
            "texts": texts,
            "mode": mode,
            "target_dim": int(target_dim) if target_dim is not None else None,
            "dimensions": int(target_dim) if target_dim is not None else None,
        }
        payload = substitute_template_ast(template, variables)
        body = await self._request_json(
            method,
            target.endpoint_url.strip(),
            target=target,
            json_body=payload,
        )

        response_path = target.provider_config.get("response_vectors_path")
        extracted = extract_by_path(body, str(response_path)) if response_path else body
        vectors = parse_vector_matrix(extracted, provider=self.provider_key, target_id=target.id)
        if len(vectors) != len(texts):
            raise EmbeddingComputeError(
                "PROVIDER_BAD_RESPONSE",
                f"Expected {len(texts)} vectors from custom_http endpoint, got {len(vectors)}.",
                status_code=502,
                retryable=False,
                target_id=target.id,
            )
        return vectors
