"""Google Gemini GenerateContent SSE adapter with header-only x-goog-api-key auth."""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from urllib.parse import quote

import httpx

from schemas.contracts import StreamChunk
from services.adapters.llm_providers.base import (
    BaseHttpLLMProvider,
    map_http_status_error,
    map_transport_error,
    normalize_messages,
    sanitize_custom_headers,
)
from services.ports.llm import LLMProviderError

DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta"
_TRANSIENT_HTTP_STATUSES = frozenset({429, 502, 503, 504})
_DEFAULT_RETRY_DELAYS: Tuple[float, ...] = (0.25, 0.65)
_MAX_RETRY_AFTER_SECS = 1.5


def build_gemini_payload(
    messages: List[Dict[str, str]],
    *,
    temperature: float,
    max_tokens: int,
    top_p: Optional[float],
) -> Dict[str, Any]:
    """Convert canonical chat messages to Gemini systemInstruction + contents format."""
    system_parts: List[str] = []
    contents: List[Dict[str, Any]] = []

    for msg in messages:
        role = msg["role"]
        text = msg["content"]
        if role == "system":
            if text.strip():
                system_parts.append(text.strip())
            continue

        gemini_role = "model" if role == "assistant" else "user"
        if contents and contents[-1]["role"] == gemini_role:
            contents[-1]["parts"].append({"text": text})
        else:
            contents.append({"role": gemini_role, "parts": [{"text": text}]})

    if not contents:
        contents.append({"role": "user", "parts": [{"text": "Hello."}]})

    generation_config: Dict[str, Any] = {
        "temperature": float(temperature),
        "maxOutputTokens": max(1, int(max_tokens)),
    }
    if top_p is not None:
        generation_config["topP"] = float(top_p)

    payload: Dict[str, Any] = {
        "contents": contents,
        "generationConfig": generation_config,
    }
    if system_parts:
        payload["systemInstruction"] = {
            "parts": [{"text": "\n\n".join(system_parts)}],
        }
    return payload


class GeminiProvider(BaseHttpLLMProvider):
    """Concrete BaseLLMProvider for Google Gemini API using header-only authentication."""

    def _retry_delays(self) -> Tuple[float, ...]:
        raw = self.config.request_adapter.get("retry_delays")
        if isinstance(raw, (list, tuple)):
            return tuple(max(0.0, float(x)) for x in raw[:3])
        return _DEFAULT_RETRY_DELAYS

    @staticmethod
    def _compute_backoff(default_delay: float, headers: httpx.Headers) -> float:
        retry_after = headers.get("retry-after")
        if retry_after:
            try:
                parsed = float(retry_after.strip())
                if parsed >= 0:
                    return min(_MAX_RETRY_AFTER_SECS, parsed)
            except ValueError:
                pass
        return default_delay

    def _normalized_model_id(self) -> str:
        raw = self.config.model_id.strip()
        if raw.startswith("models/"):
            raw = raw[len("models/") :]
        if raw.startswith("google/"):
            raw = raw[len("google/") :]
        return raw

    def _build_url(self, *, stream: bool) -> str:
        base = (self.config.base_url or DEFAULT_GEMINI_BASE_URL).strip().rstrip("/")
        model = quote(self._normalized_model_id(), safe="")
        # Never put the API key in the URL query string (?key=...); always use x-goog-api-key header.
        if stream:
            return self._validate_url(f"{base}/models/{model}:streamGenerateContent?alt=sse")
        return self._validate_url(f"{base}/models/{model}:generateContent")

    def _build_headers(self) -> Dict[str, str]:
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        headers.update(sanitize_custom_headers(self.config.custom_headers))
        api_key = (self.config.api_key or "").strip()
        if api_key:
            headers["x-goog-api-key"] = api_key
        return headers

    @staticmethod
    def _extract_candidate_text(body: Dict[str, Any]) -> tuple[str, Optional[str]]:
        candidates = body.get("candidates") or []
        if not candidates or not isinstance(candidates[0], dict):
            return "", None
        cand = candidates[0]
        content = cand.get("content") or {}
        parts = content.get("parts") or []
        text = "".join(
            str(part.get("text") or "")
            for part in parts
            if isinstance(part, dict) and isinstance(part.get("text"), str)
        )
        raw_finish = cand.get("finishReason")
        finish_reason = str(raw_finish).lower() if isinstance(raw_finish, str) and raw_finish else None
        return text, finish_reason

    async def stream_chat(
        self,
        messages: List[Dict[str, str]],
        *,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        top_p: Optional[float] = None,
    ) -> AsyncIterator[StreamChunk]:
        normalized = normalize_messages(messages)
        url = self._build_url(stream=True)
        headers = self._build_headers()
        payload = build_gemini_payload(
            normalized,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
        )

        delays = self._retry_delays()
        max_attempts = 1 + len(delays)

        try:
            for attempt in range(max_attempts):
                async with self._client.stream("POST", url, json=payload, headers=headers) as response:
                    if response.status_code >= 300:
                        body = (await response.aread()).decode("utf-8", errors="replace")
                        if response.status_code in _TRANSIENT_HTTP_STATUSES and attempt < len(delays):
                            delay = self._compute_backoff(delays[attempt], response.headers)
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
                        if not line or not line.startswith("data:"):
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

                        text, finish_reason = self._extract_candidate_text(event)
                        usage = event.get("usageMetadata") or {}
                        input_tokens = int(usage.get("promptTokenCount") or 0)
                        output_tokens = int(usage.get("candidatesTokenCount") or 0)

                        if text or finish_reason or input_tokens or output_tokens:
                            yield StreamChunk(
                                text=text,
                                finish_reason=finish_reason,
                                input_tokens=input_tokens,
                                output_tokens=output_tokens,
                            )
                    return
        except LLMProviderError:
            raise
        except Exception as exc:
            raise map_transport_error(
                exc,
                provider=self.config.provider,
                api_key=self.config.api_key,
            ) from exc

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
        url = self._build_url(stream=False)
        headers = self._build_headers()
        payload = build_gemini_payload(
            normalized,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
        )
        delays = self._retry_delays()
        max_attempts = 1 + len(delays)
        response: Optional[httpx.Response] = None

        for attempt in range(max_attempts):
            try:
                response = await self._client.post(
                    url,
                    json=payload,
                    headers=headers,
                    timeout=timeout,
                )
            except Exception as exc:
                raise map_transport_error(
                    exc,
                    provider=self.config.provider,
                    api_key=self.config.api_key,
                ) from exc

            if response.status_code < 300:
                break

            if response.status_code in _TRANSIENT_HTTP_STATUSES and attempt < len(delays):
                delay = self._compute_backoff(delays[attempt], response.headers)
                if delay > 0:
                    await asyncio.sleep(delay)
                continue

            raise map_http_status_error(
                response.status_code,
                response.text,
                provider=self.config.provider,
                api_key=self.config.api_key,
            )

        assert response is not None
        try:
            body = response.json()
        except Exception as exc:
            raise LLMProviderError(
                "PROVIDER_UPSTREAM_ERROR",
                "Gemini returned invalid JSON.",
                status_code=502,
            ) from exc

        text, _ = self._extract_candidate_text(body)
        return text

    async def test_connection(self) -> Dict[str, Any]:
        probe_timeout = httpx.Timeout(8.0, connect=4.0)

        async def _probe() -> None:
            await self.complete_chat(
                [{"role": "user", "content": "Reply with OK"}],
                temperature=0.0,
                max_tokens=8,
                timeout=probe_timeout,
            )

        return await self._run_probe(_probe)
