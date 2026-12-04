"""Shared HTTP base utilities, error normalization, and secret redaction for LLM adapters."""

from __future__ import annotations

import re
import time
from typing import Any, Dict, Iterable, List, Optional, Sequence
from urllib.parse import quote

import httpx

from services.ports.llm import BaseLLMProvider, LLMConnectionConfig, LLMProviderError
from services.ssrf import SSRFError, create_ssrf_safe_async_client, validate_outbound_url

_VALID_ROLES = frozenset({"system", "user", "assistant"})
_CONTEXT_LIMIT_HINTS = (
    "context length",
    "context_length",
    "maximum context",
    "max context",
    "too many tokens",
    "token limit",
    "prompt is too long",
    "exceeds the maximum",
)
_HEADER_INVALID_CHARS_RE = re.compile(r"[\r\n\x00]")


def redact_secret(text: str, secret: Optional[str]) -> str:
    """Remove any raw or URL-encoded API key from error text before logging or returning."""
    cleaned = str(text or "")
    if not secret:
        return cleaned
    trimmed = secret.strip()
    if not trimmed:
        return cleaned
    cleaned = cleaned.replace(trimmed, "[REDACTED]")
    encoded = quote(trimmed, safe="")
    if encoded and encoded != trimmed:
        cleaned = cleaned.replace(encoded, "[REDACTED]")
    return cleaned


def sanitize_custom_headers(headers: Optional[Dict[str, str]]) -> Dict[str, str]:
    """Validate and copy custom HTTP headers, blocking CRLF injection."""
    sanitized: Dict[str, str] = {}
    for raw_key, raw_value in (headers or {}).items():
        key = str(raw_key or "").strip()
        value = str(raw_value if raw_value is not None else "").strip()
        if not key:
            continue
        if _HEADER_INVALID_CHARS_RE.search(key) or _HEADER_INVALID_CHARS_RE.search(value):
            raise LLMProviderError(
                "PROVIDER_BAD_REQUEST",
                "Custom headers contain forbidden control characters.",
                status_code=400,
            )
        sanitized[key] = value
    return sanitized


def normalize_messages(messages: Sequence[Dict[str, str]]) -> List[Dict[str, str]]:
    """Normalize chat messages into canonical {role, content} entries."""
    normalized: List[Dict[str, str]] = []
    for item in messages:
        role = str(item.get("role", "")).strip().lower()
        if role not in _VALID_ROLES:
            raise LLMProviderError(
                "PROVIDER_BAD_REQUEST",
                f"Unsupported message role '{role}'. Expected system, user, or assistant.",
                status_code=400,
            )
        content = str(item.get("content", ""))
        normalized.append({"role": role, "content": content})
    if not normalized:
        raise LLMProviderError(
            "PROVIDER_BAD_REQUEST",
            "At least one chat message is required.",
            status_code=400,
        )
    return normalized


def extract_error_detail(body_text: str, *, max_len: int = 280) -> str:
    """Extract a concise human-readable error message from a JSON or plain-text body."""
    raw = (body_text or "").strip()
    if not raw:
        return "Empty error response from provider."
    try:
        import json

        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            err = parsed.get("error")
            if isinstance(err, dict):
                msg = err.get("message") or err.get("detail") or err.get("type")
                if msg:
                    raw = str(msg)
            elif isinstance(err, str) and err.strip():
                raw = err.strip()
            elif isinstance(parsed.get("message"), str) and parsed["message"].strip():
                raw = parsed["message"].strip()
            elif isinstance(parsed.get("detail"), str) and parsed["detail"].strip():
                raw = parsed["detail"].strip()
    except Exception:
        pass

    collapsed = " ".join(raw.split())
    if len(collapsed) > max_len:
        return collapsed[: max_len - 3] + "..."
    return collapsed


def map_http_status_error(
    status_code: int,
    body_text: str,
    *,
    provider: str,
    api_key: Optional[str] = None,
) -> LLMProviderError:
    """Map an upstream HTTP error status to a standardized LLMProviderError."""
    detail = redact_secret(extract_error_detail(body_text), api_key)
    lowered = detail.lower()

    if 300 <= status_code < 400:
        return LLMProviderError(
            "SSRF_BLOCKED",
            f"Provider '{provider}' attempted an HTTP redirect ({status_code}), which is blocked.",
            status_code=400,
        )
    if status_code in (401, 403):
        return LLMProviderError(
            "PROVIDER_AUTH_FAILED",
            f"Authentication failed for provider '{provider}': {detail}",
            status_code=401,
        )
    if status_code == 404:
        return LLMProviderError(
            "PROVIDER_MODEL_NOT_FOUND",
            f"Model or endpoint not found for provider '{provider}': {detail}",
            status_code=404,
        )
    if status_code == 429:
        return LLMProviderError(
            "PROVIDER_RATE_LIMITED",
            f"Rate limit exceeded for provider '{provider}': {detail}",
            status_code=429,
        )
    if status_code in (400, 413, 422):
        if status_code == 413 or any(hint in lowered for hint in _CONTEXT_LIMIT_HINTS):
            return LLMProviderError(
                "PROVIDER_CONTEXT_EXCEEDED",
                f"Context window exceeded for provider '{provider}': {detail}",
                status_code=400,
            )
        return LLMProviderError(
            "PROVIDER_BAD_REQUEST",
            f"Provider '{provider}' rejected the request ({status_code}): {detail}",
            status_code=400,
        )
    return LLMProviderError(
        "PROVIDER_UPSTREAM_ERROR",
        f"Provider '{provider}' returned HTTP {status_code}: {detail}",
        status_code=502,
    )


def map_transport_error(
    exc: Exception,
    *,
    provider: str,
    api_key: Optional[str] = None,
) -> LLMProviderError:
    """Map httpx / SSRF transport exceptions to standardized LLMProviderError."""
    if isinstance(exc, LLMProviderError):
        return exc
    if isinstance(exc, SSRFError):
        return LLMProviderError(
            "SSRF_BLOCKED",
            redact_secret(exc.message, api_key),
            status_code=400,
        )
    if isinstance(exc, httpx.TimeoutException):
        return LLMProviderError(
            "PROVIDER_TIMEOUT",
            f"Request to provider '{provider}' timed out.",
            status_code=504,
        )
    msg = redact_secret(str(exc), api_key) or exc.__class__.__name__
    return LLMProviderError(
        "PROVIDER_CONNECTION_ERROR",
        f"Failed to connect to provider '{provider}': {msg}",
        status_code=502,
    )


class ThinkTagStreamFilter:
    """Incrementally strips <think>...</think> reasoning blocks across stream chunks."""

    _OPEN = "<think>"
    _CLOSE = "</think>"

    def __init__(self) -> None:
        self._in_think = False
        self._buffer = ""

    def feed(self, text: str) -> str:
        if not text:
            return ""
        self._buffer += text
        out: List[str] = []

        while self._buffer:
            if self._in_think:
                end_idx = self._buffer.find(self._CLOSE)
                if end_idx != -1:
                    self._buffer = self._buffer[end_idx + len(self._CLOSE) :]
                    self._in_think = False
                    continue
                keep = len(self._CLOSE) - 1
                if len(self._buffer) > keep:
                    self._buffer = self._buffer[-keep:]
                break

            start_idx = self._buffer.find(self._OPEN)
            if start_idx != -1:
                if start_idx > 0:
                    out.append(self._buffer[:start_idx])
                self._buffer = self._buffer[start_idx + len(self._OPEN) :]
                self._in_think = True
                continue

            partial_len = self._trailing_prefix_len(self._buffer, self._OPEN)
            if partial_len > 0:
                emit = self._buffer[:-partial_len]
                if emit:
                    out.append(emit)
                self._buffer = self._buffer[-partial_len:]
                break

            out.append(self._buffer)
            self._buffer = ""
            break

        return "".join(out)

    def flush(self) -> str:
        if self._in_think:
            self._buffer = ""
            return ""
        remaining = self._buffer
        self._buffer = ""
        return remaining

    @staticmethod
    def _trailing_prefix_len(text: str, marker: str) -> int:
        max_check = min(len(text), len(marker) - 1)
        for length in range(max_check, 0, -1):
            if text.endswith(marker[:length]):
                return length
        return 0


def strip_think_tags_full(text: str) -> str:
    """Strip all <think>...</think> blocks from a complete non-streamed string."""
    filt = ThinkTagStreamFilter()
    return (filt.feed(text) + filt.flush()).strip()


class BaseHttpLLMProvider(BaseLLMProvider):
    """Shared HTTP client lifecycle and SSRF validation for concrete LLM adapters."""

    def __init__(
        self,
        config: LLMConnectionConfig,
        *,
        http_client: Optional[httpx.AsyncClient] = None,
        transport: Optional[httpx.AsyncBaseTransport] = None,
        timeout: Optional[httpx.Timeout] = None,
        allow_private_urls: Optional[bool] = None,
        allowed_internal_hosts: Optional[Iterable[str]] = None,
        validate_ssrf: bool = True,
    ) -> None:
        super().__init__(config)
        self._allow_private_urls = allow_private_urls
        self._allowed_internal_hosts = (
            list(allowed_internal_hosts) if allowed_internal_hosts is not None else None
        )
        self._validate_ssrf = validate_ssrf
        self._owns_client = http_client is None
        self._client = http_client or create_ssrf_safe_async_client(
            timeout=timeout or httpx.Timeout(120.0, connect=10.0),
            allow_private=allow_private_urls,
            allowed_hosts=self._allowed_internal_hosts,
            transport=transport,
            validate_url_before_send=validate_ssrf,
            block_redirects=True,
        )

    async def aclose(self) -> None:
        if self._owns_client and not self._client.is_closed:
            await self._client.aclose()

    def _validate_url(self, url: str) -> str:
        if not self._validate_ssrf:
            return url.strip()
        try:
            return validate_outbound_url(
                url,
                allow_private=self._allow_private_urls,
                allowed_hosts=self._allowed_internal_hosts,
            )
        except SSRFError as exc:
            raise map_transport_error(
                exc,
                provider=self.config.provider,
                api_key=self.config.api_key,
            ) from exc

    def _should_strip_think_tags(self) -> bool:
        adapter_flag = self.config.request_adapter.get("strip_think_tags")
        if adapter_flag is not None:
            return bool(adapter_flag)
        return bool(self.config.default_params.get("strip_think_tags", False))

    @staticmethod
    def _elapsed_ms(start_monotonic: float) -> int:
        return max(0, int((time.monotonic() - start_monotonic) * 1000))

    async def _run_probe(
        self,
        probe_fn: Any,
        *,
        models_fn: Optional[Any] = None,
    ) -> Dict[str, Any]:
        started = time.monotonic()
        try:
            await probe_fn()
            models: List[str] = []
            if models_fn is not None:
                try:
                    models = await models_fn()
                except Exception:
                    models = []
            if not models and self.config.model_id:
                models = [self.config.model_id]
            return {
                "ok": True,
                "latency_ms": self._elapsed_ms(started),
                "models": models[:50],
                "error_code": None,
                "error": None,
            }
        except LLMProviderError as exc:
            return {
                "ok": False,
                "latency_ms": self._elapsed_ms(started),
                "models": [],
                "error_code": exc.code,
                "error": redact_secret(exc.message, self.config.api_key),
            }
        except Exception as exc:
            mapped = map_transport_error(
                exc,
                provider=self.config.provider,
                api_key=self.config.api_key,
            )
            return {
                "ok": False,
                "latency_ms": self._elapsed_ms(started),
                "models": [],
                "error_code": mapped.code,
                "error": redact_secret(mapped.message, self.config.api_key),
            }
