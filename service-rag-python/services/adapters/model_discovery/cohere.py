"""Cohere /v1/models discovery adapter."""

from __future__ import annotations

from typing import Any, Dict, List

import httpx

from schemas.contracts import DiscoveredModelInfo
from services.adapters.llm_providers.base import sanitize_custom_headers
from services.adapters.model_discovery.common import (
    dedupe_models,
    fetch_json_get,
    parse_positive_int,
    strip_endpoint_suffix,
)
from services.ports.model_discovery import BaseModelDiscoverer, ModelDiscoveryConfig

DEFAULT_COHERE_MODELS_BASE = "https://api.cohere.com/v1"
_PURPOSE_TO_COHERE_ENDPOINT = {
    "chat": "chat",
    "embedding": "embed",
    "rerank": "rerank",
}


class CohereModelDiscoverer(BaseModelDiscoverer):
    """Discovers Cohere models filtered by capability endpoint (embed/rerank/chat)."""

    def _build_url(self, config: ModelDiscoveryConfig, validate_url_fn: Any) -> str:
        raw = strip_endpoint_suffix(config.base_url or "")
        if not raw or raw == "https://api.cohere.com/v2":
            base = DEFAULT_COHERE_MODELS_BASE
        elif raw.endswith("/v2") and "api.cohere." in raw:
            base = raw[:-3] + "/v1"
        else:
            base = raw
        return validate_url_fn(f"{base}/models")

    def _build_headers(self, config: ModelDiscoveryConfig) -> Dict[str, str]:
        headers: Dict[str, str] = {"Accept": "application/json"}
        headers.update(sanitize_custom_headers(config.custom_headers))
        api_key = (config.api_key or "").strip()
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        return headers

    async def discover(
        self,
        config: ModelDiscoveryConfig,
        *,
        http_client: httpx.AsyncClient,
        timeout: httpx.Timeout,
        validate_url_fn: Any,
    ) -> List[DiscoveredModelInfo]:
        url = self._build_url(config, validate_url_fn)
        headers = self._build_headers(config)
        endpoint = _PURPOSE_TO_COHERE_ENDPOINT.get(config.purpose, "embed")

        resp = await fetch_json_get(
            http_client=http_client,
            url=url,
            headers=headers,
            timeout=timeout,
            provider="cohere",
            api_key=config.api_key,
            params={"page_size": 200, "endpoint": endpoint},
        )
        body = resp.json()
        if not isinstance(body, dict):
            return []
        entries = body.get("models") or []
        if not isinstance(entries, list):
            return []

        discovered: List[DiscoveredModelInfo] = []
        for item in entries:
            if not isinstance(item, dict):
                continue
            model_id = str(item.get("name") or item.get("id") or "").strip()
            if not model_id:
                continue
            endpoints = item.get("endpoints") or []
            caps = [str(e) for e in endpoints if isinstance(e, str)]
            discovered.append(
                DiscoveredModelInfo(
                    id=model_id,
                    display_name=None,
                    context_window_tokens=parse_positive_int(item.get("context_length")),
                    owned_by="cohere",
                    capabilities=caps,
                )
            )
        return dedupe_models(discovered)
