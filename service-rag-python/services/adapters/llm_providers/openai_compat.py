"""OpenAI-compatible LLM adapter supporting OpenAI, Azure, Groq, OpenRouter, local, and BYOM gateways."""

from __future__ import annotations

import asyncio
import json
import os
import re
from typing import Any, AsyncIterator, Dict, List, Optional
from urllib.parse import quote

import httpx

from schemas.contracts import StreamChunk
from services.adapters.llm_providers.base import (
    BaseHttpLLMProvider,
    RETRYABLE_TRANSPORT_EXCEPTIONS,
    TRANSIENT_HTTP_STATUSES,
    ThinkTagStreamFilter,
    compute_retry_backoff,
    map_http_status_error,
    map_transport_error,
    normalize_messages,
    sanitize_custom_headers,
    strip_think_tags_full,
)
from services.ports.llm import LLMProviderError

DEFAULT_BASE_URLS: Dict[str, str] = {
    "openai": "https://api.openai.com/v1",
    "openrouter": "https://openrouter.ai/api/v1",
    "groq": "https://api.groq.com/openai/v1",
    "together": "https://api.together.xyz/v1",
    "mistral": "https://api.mistral.ai/v1",
    "ollama": "http://localhost:11434/v1",
    "vllm": "http://localhost:8001/v1",
}

DEFAULT_AZURE_API_VERSION = "2024-10-21"
_REASONING_MODEL_RE = re.compile(r"^(?:openai/)?(?:o1|o3|o4|gpt-5)(?:$|[-._])", re.IGNORECASE)
_STREAM_OPTIONS_REJECT_HINTS = ("stream_options", "include_usage", "extra inputs", "unrecognized")


def is_reasoning_model(model_id: str) -> bool:
    """Return True for OpenAI reasoning models requiring max_completion_tokens without temperature."""
    return bool(_REASONING_MODEL_RE.match((model_id or "").strip()))


class OpenAICompatProvider(BaseHttpLLMProvider):
    """Adapter for OpenAI, Azure OpenAI, OpenRouter, Groq, Together, Mistral, local, and custom gateways."""

    def _resolve_base_url(self) -> str:
        provider = self.config.provider.strip().lower()
        raw = (self.config.base_url or "").strip()
        if raw:
            return raw.rstrip("/")
        if provider == "lmstudio":
            fallback = os.getenv("PLATFORM_LOCAL_LLM_URL", "http://localhost:1234/v1").strip()
            return fallback.rstrip("/")
        default_url = DEFAULT_BASE_URLS.get(provider)
        if default_url:
            return default_url.rstrip("/")
        raise LLMProviderError(
            "PROVIDER_BAD_REQUEST",
            f"base_url is required for provider '{provider}'.",
            status_code=400,
        )

    def _build_chat_url(self) -> str:
        base = self._resolve_base_url()
        provider = self.config.provider.strip().lower()
        if provider == "azure_openai":
            api_version = str(
                self.config.request_adapter.get("api_version") or DEFAULT_AZURE_API_VERSION
            ).strip()
            deployment = quote(self.config.model_id.strip(), safe="")
            if "/openai/deployments/" in base:
                chat_base = base if base.endswith("/chat/completions") else f"{base}/chat/completions"
                sep = "&" if "?" in chat_base else "?"
                return self._validate_url(f"{chat_base}{sep}api-version={quote(api_version, safe='')}")
            return self._validate_url(
                f"{base}/openai/deployments/{deployment}/chat/completions"
                f"?api-version={quote(api_version, safe='')}"
            )

        if base.endswith("/chat/completions"):
            return self._validate_url(base)
        return self._validate_url(f"{base}/chat/completions")

    def _build_models_url(self) -> Optional[str]:
        provider = self.config.provider.strip().lower()
        if provider == "azure_openai":
            return None
        base = self._resolve_base_url()
        if base.endswith("/chat/completions"):
            base = base[: -len("/chat/completions")]
        return self._validate_url(f"{base}/models")

    def _build_headers(self) -> Dict[str, str]:
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        headers.update(sanitize_custom_headers(self.config.custom_headers))

        provider = self.config.provider.strip().lower()
        api_key = (self.config.api_key or "").strip()
        if api_key:
            if provider == "azure_openai":
                headers["api-key"] = api_key
            elif provider == "custom_openai":
                header_name = (self.config.auth_header_name or "Authorization").strip()
                header_prefix = self.config.auth_header_prefix
                headers[header_name] = f"{header_prefix}{api_key}"
            else:
                headers["Authorization"] = f"Bearer {api_key}"
        return headers

    def _build_payload(
        self,
        messages: List[Dict[str, str]],
        *,
        stream: bool,
        temperature: float,
        max_tokens: int,
        top_p: Optional[float],
        include_stream_options: bool,
    ) -> Dict[str, Any]:
        payload: Dict[str, Any] = {
            "model": self.config.model_id,
            "messages": messages,
            "stream": stream,
        }
        provider = self.config.provider.strip().lower()
        reasoning = provider in ("openai", "azure_openai") and is_reasoning_model(
            self.config.model_id
        )

        if reasoning:
            payload["max_completion_tokens"] = int(max_tokens)
        else:
            payload["max_tokens"] = int(max_tokens)
            payload["temperature"] = float(temperature)
            if top_p is not None:
                payload["top_p"] = float(top_p)
            if provider in ("lmstudio", "vllm", "ollama", "custom_openai"):
                rep_penalty = (self.config.default_params or {}).get("repetition_penalty")
                if rep_penalty is not None:
                    try:
                        rp_val = float(rep_penalty)
                        if 1.0 <= rp_val <= 2.0:
                            payload["repetition_penalty"] = rp_val
                    except (TypeError, ValueError):
                        pass

        if stream and include_stream_options and not self.config.request_adapter.get("disable_stream_options"):
            payload["stream_options"] = {"include_usage": True}

        return payload

    async def _stream_once(
        self,
        url: str,
        headers: Dict[str, str],
        payload: Dict[str, Any],
        *,
        timeout: Optional[httpx.Timeout] = None,
    ) -> AsyncIterator[StreamChunk]:
        strip_think = self._should_strip_think_tags()
        delays = self._retry_delays()
        max_attempts = 1 + len(delays)
        req_timeout = timeout or self._default_timeout

        for attempt in range(max_attempts):
            think_filter = ThinkTagStreamFilter() if strip_think else None
            emitted_any = False
            try:
                async with self._client.stream(
                    "POST",
                    url,
                    json=payload,
                    headers=headers,
                    timeout=req_timeout,
                ) as response:
                    if response.status_code >= 300:
                        body = (await response.aread()).decode("utf-8", errors="replace")
                        if (
                            response.status_code in TRANSIENT_HTTP_STATUSES
                            and attempt < len(delays)
                        ):
                            delay = compute_retry_backoff(delays[attempt], response.headers)
                            if delay > 0:
                                await asyncio.sleep(delay)
                            continue
                        raise map_http_status_error(
                            response.status_code,
                            body,
                            provider=self.config.provider,
                            api_key=self.config.api_key,
                        )

                    async for raw_line in response.aiter_lines():
                        line = raw_line.strip()
                        if not line or line.startswith(":"):
                            continue
                        if not line.startswith("data:"):
                            continue
                        data_str = line[5:].strip()
                        if not data_str or data_str == "[DONE]":
                            continue

                        try:
                            event = json.loads(data_str)
                        except json.JSONDecodeError:
                            continue

                        if not isinstance(event, dict):
                            continue

                        usage = event.get("usage") or {}
                        input_tokens = int(usage.get("prompt_tokens") or 0)
                        output_tokens = int(usage.get("completion_tokens") or 0)

                        choices = event.get("choices") or []
                        text = ""
                        finish_reason: Optional[str] = None
                        if choices and isinstance(choices[0], dict):
                            delta = choices[0].get("delta") or {}
                            content = delta.get("content")
                            if isinstance(content, str):
                                text = think_filter.feed(content) if think_filter else content
                            raw_finish = choices[0].get("finish_reason")
                            if isinstance(raw_finish, str) and raw_finish:
                                finish_reason = raw_finish

                        if text or finish_reason or input_tokens or output_tokens:
                            emitted_any = True
                            yield StreamChunk(
                                text=text,
                                finish_reason=finish_reason,
                                input_tokens=input_tokens,
                                output_tokens=output_tokens,
                            )

                    if think_filter is not None:
                        tail = think_filter.flush()
                        if tail:
                            yield StreamChunk(text=tail)
                    return
            except LLMProviderError:
                raise
            except RETRYABLE_TRANSPORT_EXCEPTIONS as exc:
                if not emitted_any and attempt < len(delays):
                    delay = compute_retry_backoff(delays[attempt])
                    if delay > 0:
                        await asyncio.sleep(delay)
                    continue
                raise map_transport_error(
                    exc,
                    provider=self.config.provider,
                    api_key=self.config.api_key,
                ) from exc
            except Exception as exc:
                raise map_transport_error(
                    exc,
                    provider=self.config.provider,
                    api_key=self.config.api_key,
                ) from exc

    async def stream_chat(
        self,
        messages: List[Dict[str, str]],
        *,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        top_p: Optional[float] = None,
    ) -> AsyncIterator[StreamChunk]:
        normalized = normalize_messages(messages)
        url = self._build_chat_url()
        headers = self._build_headers()
        payload = self._build_payload(
            normalized,
            stream=True,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
            include_stream_options=True,
        )

        try:
            async for chunk in self._stream_once(url, headers, payload):
                yield chunk
        except LLMProviderError as exc:
            can_retry = (
                "stream_options" in payload
                and exc.code == "PROVIDER_BAD_REQUEST"
                and any(hint in exc.message.lower() for hint in _STREAM_OPTIONS_REJECT_HINTS)
            )
            if not can_retry:
                raise
            retry_payload = dict(payload)
            retry_payload.pop("stream_options", None)
            async for chunk in self._stream_once(url, headers, retry_payload):
                yield chunk

    async def complete_chat(
        self,
        messages: List[Dict[str, str]],
        *,
        temperature: float = 0.0,
        max_tokens: int = 1024,
        top_p: Optional[float] = None,
        timeout: Optional[httpx.Timeout] = None,
    ) -> str:
        normalized = normalize_messages(messages)
        url = self._build_chat_url()
        headers = self._build_headers()
        payload = self._build_payload(
            normalized,
            stream=False,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
            include_stream_options=False,
        )

        response = await self._post_with_retry(
            url,
            json_body=payload,
            headers=headers,
            timeout=timeout,
        )

        try:
            data = response.json()
        except Exception as exc:
            raise LLMProviderError(
                "PROVIDER_UPSTREAM_ERROR",
                f"Provider '{self.config.provider}' returned invalid JSON.",
                status_code=502,
            ) from exc

        choices = data.get("choices") or []
        if not choices or not isinstance(choices[0], dict):
            return ""
        message = choices[0].get("message") or {}
        content = str(message.get("content") or "")
        if self._should_strip_think_tags():
            return strip_think_tags_full(content)
        return content

    async def _list_models(self, timeout: httpx.Timeout) -> List[str]:
        models_url = self._build_models_url()
        if not models_url:
            return []
        headers = self._build_headers()
        resp = await self._client.get(models_url, headers=headers, timeout=timeout)
        if resp.status_code != 200:
            return []
        body = resp.json()
        entries = body.get("data") if isinstance(body, dict) else []
        if not isinstance(entries, list):
            return []
        return [
            str(item.get("id"))
            for item in entries
            if isinstance(item, dict) and item.get("id")
        ]

    async def test_connection(self) -> Dict[str, Any]:
        probe_timeout = httpx.Timeout(8.0, connect=4.0)
        models_timeout = httpx.Timeout(5.0, connect=3.0)

        async def _probe() -> None:
            await self.complete_chat(
                [{"role": "user", "content": "Reply with OK"}],
                temperature=0.0,
                max_tokens=5,
                timeout=probe_timeout,
            )

        return await self._run_probe(
            _probe,
            models_fn=lambda: self._list_models(models_timeout),
        )
