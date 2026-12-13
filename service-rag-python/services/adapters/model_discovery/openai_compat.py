"""OpenAI-compatible model discovery adapter (cloud, local, and custom gateways)."""

from __future__ import annotations

import os
from typing import Any, Dict, List, Optional

import httpx

from schemas.contracts import DiscoveredModelInfo
from services.adapters.llm_providers.base import (
    map_http_status_error,
    sanitize_custom_headers,
)
from services.adapters.model_discovery.common import (
    dedupe_models,
    fetch_json_get,
    parse_positive_int,
    strip_endpoint_suffix,
)
from services.ports.llm import LLMProviderError
from services.ports.model_discovery import BaseModelDiscoverer, ModelDiscoveryConfig

DEFAULT_OPENAI_COMPAT_DISCOVERY_BASES: Dict[str, str] = {
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "groq": "https://api.groq.com/openai/v1",
    "together": "https://api.together.xyz/v1",
    "mistral": "https://api.mistral.ai/v1",
    "voyage": "https://api.voyageai.com/v1",
    "jina": "https://api.jina.ai/v1",
    "ollama": "http://localhost:11434/v1",
    "vllm": "http://localhost:8001/v1",
}

_OPENAI_NON_CHAT_TOKENS = (
    "embed",
    "whisper",
    "tts",
    "dall-e",
    "sora",
    "moderation",
    "babbage-002",
    "davinci-002",
    "gpt-image",
    "chatgpt-image",
    "transcribe",
    "realtime",
    "-audio",
)
_GROQ_NON_CHAT_TOKENS = ("whisper", "playai-tts", "-tts")
_MISTRAL_NON_CHAT_TOKENS = ("embed", "moderation", "ocr")


def _extract_context_window(item: Dict[str, Any]) -> Optional[int]:
    for key in (
        "context_length",
        "context_window",
        "max_context_length",
        "max_model_len",
        "context_window_tokens",
    ):
        parsed = parse_positive_int(item.get(key))
        if parsed is not None:
            return parsed
    return None


def _matches_purpose(provider: str, purpose: str, model_id: str, raw: Dict[str, Any]) -> bool:
    lowered = model_id.lower()
    raw_type = str(raw.get("type") or "").strip().lower()

    if provider == "together" and raw_type:
        if purpose == "embedding":
            return raw_type == "embedding"
        if purpose == "rerank":
            return raw_type == "rerank"
        return raw_type in {"chat", "language"}

    if purpose == "embedding":
        if provider == "voyage":
            return "rerank" not in lowered
        return "embed" in lowered

    if purpose == "rerank":
        return "rerank" in lowered

    if provider == "openai":
        return not any(tok in lowered for tok in _OPENAI_NON_CHAT_TOKENS)
    if provider == "groq":
        return not any(tok in lowered for tok in _GROQ_NON_CHAT_TOKENS)
    if provider == "mistral":
        return not any(tok in lowered for tok in _MISTRAL_NON_CHAT_TOKENS)
    if provider == "together":
        return "embed" not in lowered and "rerank" not in lowered
    return True


def _build_entry(item: Dict[str, Any]) -> Optional[DiscoveredModelInfo]:
    model_id = str(item.get("id") or item.get("name") or "").strip()
    if not model_id:
        return None
    raw_name = item.get("display_name") or item.get("name")
    display_name = (
        str(raw_name).strip()
        if isinstance(raw_name, str) and raw_name.strip() and raw_name.strip() != model_id
        else None
    )
    owned_by = (
        str(item["owned_by"]).strip()
        if isinstance(item.get("owned_by"), str) and item["owned_by"].strip()
        else None
    )
    return DiscoveredModelInfo(
        id=model_id,
        display_name=display_name,
        context_window_tokens=_extract_context_window(item),
        owned_by=owned_by,
        capabilities=[],
    )


class OpenAICompatModelDiscoverer(BaseModelDiscoverer):
    """Discovers available models via GET /models on OpenAI-compatible endpoints."""

    def _resolve_base_url(self, config: ModelDiscoveryConfig) -> str:
        provider = config.provider.strip().lower()
        raw = strip_endpoint_suffix(config.base_url or "")
        if raw:
            return raw
        if provider == "lmstudio":
            fallback = os.getenv("PLATFORM_LOCAL_LLM_URL", "http://localhost:1234/v1").strip()
            return strip_endpoint_suffix(fallback)
        default_base = DEFAULT_OPENAI_COMPAT_DISCOVERY_BASES.get(provider)
        if default_base:
            return default_base.rstrip("/")
        raise LLMProviderError(
            "PROVIDER_BAD_REQUEST",
            f"base_url is required to discover models for provider '{provider}'.",
            status_code=400,
        )

    def _build_headers(self, config: ModelDiscoveryConfig) -> Dict[str, str]:
        headers: Dict[str, str] = {"Accept": "application/json"}
        headers.update(sanitize_custom_headers(config.custom_headers))
        api_key = (config.api_key or "").strip()
        if api_key:
            if config.provider.strip().lower() == "custom_openai":
                header_name = (config.auth_header_name or "Authorization").strip()
                headers[header_name] = f"{config.auth_header_prefix}{api_key}"
            else:
                headers["Authorization"] = f"Bearer {api_key}"
        return headers

    async def _discover_ollama_tags(
        self,
        *,
        base_url: str,
        headers: Dict[str, str],
        http_client: httpx.AsyncClient,
        timeout: httpx.Timeout,
        validate_url_fn: Any,
        api_key: Optional[str],
    ) -> List[Dict[str, Any]]:
        root = base_url[:-3] if base_url.endswith("/v1") else base_url
        tags_url = validate_url_fn(f"{root.rstrip('/')}/api/tags")
        resp = await fetch_json_get(
            http_client=http_client,
            url=tags_url,
            headers=headers,
            timeout=timeout,
            provider="ollama",
            api_key=api_key,
        )
        body = resp.json()
        raw_models = body.get("models") if isinstance(body, dict) else None
        if not isinstance(raw_models, list):
            return []
        return [
            {"id": item["name"], "owned_by": "ollama"}
            for item in raw_models
            if isinstance(item, dict) and isinstance(item.get("name"), str)
        ]

    async def discover(
        self,
        config: ModelDiscoveryConfig,
        *,
        http_client: httpx.AsyncClient,
        timeout: httpx.Timeout,
        validate_url_fn: Any,
    ) -> List[DiscoveredModelInfo]:
        provider = config.provider.strip().lower()
        base_url = self._resolve_base_url(config)
        models_url = validate_url_fn(f"{base_url}/models")
        headers = self._build_headers(config)

        raw_entries: List[Dict[str, Any]] = []
        try:
            resp = await fetch_json_get(
                http_client=http_client,
                url=models_url,
                headers=headers,
                timeout=timeout,
                provider=provider,
                api_key=config.api_key,
            )
            body = resp.json()
            if isinstance(body, list):
                raw_entries = [item for item in body if isinstance(item, dict)]
            elif isinstance(body, dict) and isinstance(body.get("data"), list):
                raw_entries = [item for item in body["data"] if isinstance(item, dict)]
            elif isinstance(body, dict) and isinstance(body.get("models"), list):
                raw_entries = [item for item in body["models"] if isinstance(item, dict)]
        except LLMProviderError as exc:
            if provider == "ollama" and exc.code == "PROVIDER_MODEL_NOT_FOUND":
                raw_entries = await self._discover_ollama_tags(
                    base_url=base_url,
                    headers=headers,
                    http_client=http_client,
                    timeout=timeout,
                    validate_url_fn=validate_url_fn,
                    api_key=config.api_key,
                )
            elif provider == "voyage" and exc.code == "PROVIDER_MODEL_NOT_FOUND":
                return []
            else:
                raise
        except Exception as exc:
            raise map_http_status_error(
                502,
                f"Invalid JSON returned by {provider} /models endpoint: {exc}",
                provider=provider,
                api_key=config.api_key,
            ) from exc

        if provider == "ollama" and not raw_entries:
            raw_entries = await self._discover_ollama_tags(
                base_url=base_url,
                headers=headers,
                http_client=http_client,
                timeout=timeout,
                validate_url_fn=validate_url_fn,
                api_key=config.api_key,
            )

        all_models: List[DiscoveredModelInfo] = []
        filtered_models: List[DiscoveredModelInfo] = []
        is_local_or_custom = provider in {"lmstudio", "ollama", "vllm", "custom_openai", "openrouter"}

        for raw in raw_entries:
            entry = _build_entry(raw)
            if entry is None:
                continue
            all_models.append(entry)
            if is_local_or_custom or _matches_purpose(provider, config.purpose, entry.id, raw):
                filtered_models.append(entry)

        selected = filtered_models if filtered_models else all_models
        if is_local_or_custom and config.purpose in {"embedding", "rerank"}:
            needle = "embed" if config.purpose == "embedding" else "rerank"
            selected = sorted(
                selected,
                key=lambda m: (0 if needle in m.id.lower() else 1, m.id.lower()),
            )
        return dedupe_models(selected)
