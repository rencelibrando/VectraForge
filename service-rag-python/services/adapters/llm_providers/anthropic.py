"""Anthropic Messages API adapter (/v1/messages) behind BaseLLMProvider."""

from __future__ import annotations

import asyncio
import json
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple

import httpx

from schemas.contracts import StreamChunk
from services.adapters.llm_providers.base import (
    BaseHttpLLMProvider,
    RETRYABLE_TRANSPORT_EXCEPTIONS,
    TRANSIENT_HTTP_STATUSES,
    compute_retry_backoff,
    map_http_status_error,
    map_transport_error,
    normalize_messages,
    redact_secret,
    sanitize_custom_headers,
)
from services.ports.llm import LLMProviderError

DEFAULT_ANTHROPIC_BASE_URL = "https://api.anthropic.com/v1"
DEFAULT_ANTHROPIC_VERSION = "2023-06-01"


def build_anthropic_messages(
    messages: List[Dict[str, str]],
) -> Tuple[Optional[str], List[Dict[str, str]]]:
    """Extract system messages and enforce strict alternating user/assistant turns."""
    system_parts: List[str] = []
    turns: List[Dict[str, str]] = []

    for msg in messages:
        role = msg["role"]
        content = msg["content"]
        if role == "system":
            if content.strip():
                system_parts.append(content.strip())
            continue

        if turns and turns[-1]["role"] == role:
            prev = turns[-1]["content"]
            turns[-1]["content"] = f"{prev}\n\n{content}".strip() if prev else content
        else:
            turns.append({"role": role, "content": content})

    if not turns:
        turns.append({"role": "user", "content": "Hello."})
    elif turns[0]["role"] != "user":
        turns.insert(0, {"role": "user", "content": "Continue."})

    system_text = "\n\n".join(system_parts) if system_parts else None
    return system_text, turns


class AnthropicProvider(BaseHttpLLMProvider):
    """Concrete BaseLLMProvider for Anthropic Claude Messages API."""

    def _build_url(self) -> str:
        base = (self.config.base_url or DEFAULT_ANTHROPIC_BASE_URL).strip().rstrip("/")
        if base.endswith("/messages"):
            return self._validate_url(base)
        return self._validate_url(f"{base}/messages")

    def _build_headers(self) -> Dict[str, str]:
        version = str(
            self.config.request_adapter.get("anthropic_version") or DEFAULT_ANTHROPIC_VERSION
        ).strip()
        headers: Dict[str, str] = {
            "content-type": "application/json",
            "anthropic-version": version,
        }
        headers.update(sanitize_custom_headers(self.config.custom_headers))
        api_key = (self.config.api_key or "").strip()
        if api_key:
            headers["x-api-key"] = api_key
        return headers

    def _build_payload(
        self,
        messages: List[Dict[str, str]],
        *,
        stream: bool,
        temperature: float,
        max_tokens: int,
        top_p: Optional[float],
    ) -> Dict[str, Any]:
        system_text, turns = build_anthropic_messages(messages)
        payload: Dict[str, Any] = {
            "model": self.config.model_id,
            "messages": turns,
            "max_tokens": max(1, int(max_tokens)),
            "temperature": float(temperature),
            "stream": stream,
        }
        if system_text:
            payload["system"] = system_text
        if top_p is not None:
            payload["top_p"] = float(top_p)
        return payload

    async def stream_chat(
        self,
        messages: List[Dict[str, str]],
        *,
        temperature: float = 0.2,
        max_tokens: int = 2048,
        top_p: Optional[float] = None,
    ) -> AsyncIterator[StreamChunk]:
        normalized = normalize_messages(messages)
        url = self._build_url()
        headers = self._build_headers()
        payload = self._build_payload(
            normalized,
            stream=True,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
        )

        input_tokens = 0
        delays = self._retry_delays()
        max_attempts = 1 + len(delays)

        for attempt in range(max_attempts):
            emitted_any = False
            try:
                async with self._client.stream(
                    "POST",
                    url,
                    json=payload,
                    headers=headers,
                    timeout=self._default_timeout,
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
                        if not line or not line.startswith("data:"):
                            continue
                        data_str = line[5:].strip()
                        if not data_str:
                            continue
                        try:
                            event = json.loads(data_str)
                        except json.JSONDecodeError:
                            continue
                        if not isinstance(event, dict):
                            continue

                        event_type = event.get("type")
                        if event_type == "message_start":
                            usage = (event.get("message") or {}).get("usage") or {}
                            input_tokens = int(usage.get("input_tokens") or 0)
                            if input_tokens:
                                emitted_any = True
                                yield StreamChunk(input_tokens=input_tokens)
                        elif event_type == "content_block_delta":
                            delta = event.get("delta") or {}
                            if delta.get("type") == "text_delta" and isinstance(delta.get("text"), str):
                                emitted_any = True
                                yield StreamChunk(text=delta["text"])
                        elif event_type == "message_delta":
                            delta = event.get("delta") or {}
                            usage = event.get("usage") or {}
                            out_tokens = int(usage.get("output_tokens") or 0)
                            stop_reason = delta.get("stop_reason")
                            emitted_any = True
                            yield StreamChunk(
                                finish_reason=str(stop_reason) if stop_reason else None,
                                output_tokens=out_tokens,
                            )
                        elif event_type == "error":
                            err = event.get("error") or {}
                            err_msg = redact_secret(
                                str(err.get("message") or "Anthropic stream error"),
                                self.config.api_key,
                            )
                            raise LLMProviderError("PROVIDER_UPSTREAM_ERROR", err_msg, status_code=502)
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
        url = self._build_url()
        headers = self._build_headers()
        payload = self._build_payload(
            normalized,
            stream=False,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
        )

        response = await self._post_with_retry(
            url,
            json_body=payload,
            headers=headers,
            timeout=timeout,
        )

        try:
            body = response.json()
        except Exception as exc:
            raise LLMProviderError(
                "PROVIDER_UPSTREAM_ERROR",
                "Anthropic returned invalid JSON.",
                status_code=502,
            ) from exc

        blocks = body.get("content") or []
        parts = [
            str(block.get("text") or "")
            for block in blocks
            if isinstance(block, dict) and block.get("type") == "text"
        ]
        return "".join(parts)

    async def test_connection(self) -> Dict[str, Any]:
        probe_timeout = httpx.Timeout(10.0, connect=5.0)

        async def _probe() -> None:
            await self.complete_chat(
                [{"role": "user", "content": "Reply with OK"}],
                temperature=0.0,
                max_tokens=8,
                timeout=probe_timeout,
            )

        return await self._run_probe(_probe)
