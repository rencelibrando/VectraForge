"""Anthropic /v1/models discovery adapter."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import httpx

from schemas.contracts import DiscoveredModelInfo
from services.adapters.llm_providers.anthropic import (
    DEFAULT_ANTHROPIC_BASE_URL,
    DEFAULT_ANTHROPIC_VERSION,
)
from services.adapters.llm_providers.base import sanitize_custom_headers
from services.adapters.model_discovery.common import (
    dedupe_models,
    fetch_json_get,
    parse_positive_int,
    strip_endpoint_suffix,
)
from services.ports.model_discovery import BaseModelDiscoverer, ModelDiscoveryConfig

_MAX_PAGES = 3


class AnthropicModelDiscoverer(BaseModelDiscoverer):
    """Discovers available Claude models via GET /v1/models."""

    def _build_url(self, config: ModelDiscoveryConfig, validate_url_fn: Any) -> str:
        base = strip_endpoint_suffix(config.base_url or DEFAULT_ANTHROPIC_BASE_URL)
        return validate_url_fn(f"{base}/models")

    def _build_headers(self, config: ModelDiscoveryConfig) -> Dict[str, str]:
        version = str(
            config.request_adapter.get("anthropic_version") or DEFAULT_ANTHROPIC_VERSION
        ).strip()
        headers: Dict[str, str] = {
            "Accept": "application/json",
            "anthropic-version": version,
        }
        headers.update(sanitize_custom_headers(config.custom_headers))
        api_key = (config.api_key or "").strip()
        if api_key:
            headers["x-api-key"] = api_key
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

        discovered: List[DiscoveredModelInfo] = []
        after_id: Optional[str] = None

        for _ in range(_MAX_PAGES):
            params: Dict[str, Any] = {"limit": 100}
            if after_id:
                params["after_id"] = after_id

            resp = await fetch_json_get(
                http_client=http_client,
                url=url,
                headers=headers,
                timeout=timeout,
                provider="anthropic",
                api_key=config.api_key,
                params=params,
            )
            body = resp.json()
            if not isinstance(body, dict):
                break
            entries = body.get("data") or []
            if not isinstance(entries, list):
                break

            for item in entries:
                if not isinstance(item, dict):
                    continue
                model_id = str(item.get("id") or "").strip()
                if not model_id:
                    continue
                raw_display = item.get("display_name")
                display_name = (
                    str(raw_display).strip()
                    if isinstance(raw_display, str) and raw_display.strip()
                    else None
                )
                caps_raw = item.get("capabilities")
                caps = (
                    [str(k) for k, v in caps_raw.items() if v is True]
                    if isinstance(caps_raw, dict)
                    else []
                )
                ctx = parse_positive_int(
                    item.get("max_input_tokens") or item.get("context_window")
                )
                discovered.append(
                    DiscoveredModelInfo(
                        id=model_id,
                        display_name=display_name,
                        context_window_tokens=ctx,
                        owned_by="anthropic",
                        capabilities=caps,
                    )
                )

            has_more = bool(body.get("has_more"))
            last_id = body.get("last_id")
            if not has_more or not isinstance(last_id, str) or not last_id.strip():
                break
            after_id = last_id.strip()

        return dedupe_models(discovered)
