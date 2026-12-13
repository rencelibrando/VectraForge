"""Google Gemini /v1beta/models discovery adapter (header-only x-goog-api-key auth)."""

from __future__ import annotations

from typing import Any, Dict, List, Optional

import httpx

from schemas.contracts import DiscoveredModelInfo
from services.adapters.llm_providers.base import sanitize_custom_headers
from services.adapters.llm_providers.gemini import DEFAULT_GEMINI_BASE_URL
from services.adapters.model_discovery.common import (
    dedupe_models,
    fetch_json_get,
    parse_positive_int,
    strip_endpoint_suffix,
)
from services.ports.model_discovery import BaseModelDiscoverer, ModelDiscoveryConfig

_MAX_PAGES = 3
_EMBED_METHODS = frozenset({"embedContent", "batchEmbedContents"})


class GeminiModelDiscoverer(BaseModelDiscoverer):
    """Discovers available Gemini models via GET /models using x-goog-api-key header."""

    def _build_url(self, config: ModelDiscoveryConfig, validate_url_fn: Any) -> str:
        base = strip_endpoint_suffix(config.base_url or DEFAULT_GEMINI_BASE_URL)
        return validate_url_fn(f"{base}/models")

    def _build_headers(self, config: ModelDiscoveryConfig) -> Dict[str, str]:
        headers: Dict[str, str] = {"Accept": "application/json"}
        headers.update(sanitize_custom_headers(config.custom_headers))
        api_key = (config.api_key or "").strip()
        if api_key:
            # Never pass the Gemini API key in URL query strings (?key=).
            headers["x-goog-api-key"] = api_key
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
        page_token: Optional[str] = None

        for _ in range(_MAX_PAGES):
            params: Dict[str, Any] = {"pageSize": 200}
            if page_token:
                params["pageToken"] = page_token

            resp = await fetch_json_get(
                http_client=http_client,
                url=url,
                headers=headers,
                timeout=timeout,
                provider="google_gemini",
                api_key=config.api_key,
                params=params,
            )
            body = resp.json()
            if not isinstance(body, dict):
                break
            entries = body.get("models") or []
            if not isinstance(entries, list):
                break

            for item in entries:
                if not isinstance(item, dict):
                    continue
                raw_name = str(item.get("name") or "").strip()
                if not raw_name:
                    continue
                model_id = raw_name.removeprefix("models/").strip()
                if not model_id:
                    continue

                methods_raw = item.get("supportedGenerationMethods") or []
                methods = [str(m) for m in methods_raw if isinstance(m, str)]
                if config.purpose == "embedding":
                    if methods and not any(m in _EMBED_METHODS for m in methods):
                        continue
                elif config.purpose == "chat":
                    if methods and "generateContent" not in methods:
                        continue

                raw_display = item.get("displayName")
                display_name = (
                    str(raw_display).strip()
                    if isinstance(raw_display, str) and raw_display.strip()
                    else None
                )
                discovered.append(
                    DiscoveredModelInfo(
                        id=model_id,
                        display_name=display_name,
                        context_window_tokens=parse_positive_int(item.get("inputTokenLimit")),
                        owned_by="google",
                        capabilities=methods,
                    )
                )

            next_token = body.get("nextPageToken")
            if not isinstance(next_token, str) or not next_token.strip():
                break
            page_token = next_token.strip()

        return dedupe_models(discovered)
