"""Non-OpenAI proprietary REST/SSE adapter (custom_http) with typed JSON AST substitution."""

from __future__ import annotations

import json
import re
from typing import Any, AsyncIterator, Dict, List, Optional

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

_EXACT_PLACEHOLDER_RE = re.compile(r"^\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}$")
_INLINE_PLACEHOLDER_RE = re.compile(r"\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}")
_ALLOWED_METHODS = frozenset({"POST", "PUT"})
_DEFAULT_BODY_TEMPLATE: Dict[str, Any] = {
    "model": "{{model_id}}",
    "system": "{{system_prompt}}",
    "prompt": "{{user_query}}",
    "messages": "{{messages}}",
    "temperature": "{{temperature}}",
    "max_tokens": "{{max_tokens}}",
}


def substitute_template_ast(node: Any, variables: Dict[str, Any]) -> Any:
    """Recursively substitute placeholders in a parsed JSON AST preserving native types.

    When a string node is an exact placeholder such as ``"{{temperature}}"`` or
    ``"{{messages}}"``, the entire node is replaced with the native Python value
    (float, int, list, dict, bool, str, or None). Substring interpolation is only
    applied when placeholders are embedded inside a larger string.
    """
    if isinstance(node, dict):
        return {key: substitute_template_ast(value, variables) for key, value in node.items()}
    if isinstance(node, list):
        return [substitute_template_ast(item, variables) for item in node]
    if isinstance(node, str):
        exact_match = _EXACT_PLACEHOLDER_RE.match(node)
        if exact_match:
            var_name = exact_match.group(1)
            if var_name in variables:
                return variables[var_name]
            return node

        def _replace_inline(match: re.Match[str]) -> str:
            var_name = match.group(1)
            if var_name not in variables:
                return match.group(0)
            val = variables[var_name]
            if isinstance(val, (dict, list)):
                return json.dumps(val, ensure_ascii=False)
            return "" if val is None else str(val)

        return _INLINE_PLACEHOLDER_RE.sub(_replace_inline, node)
    return node


def extract_by_path(data: Any, path: Optional[str]) -> Any:
    """Resolve a dot-delimited or bracket-indexed path (e.g. 'data.choices[0].text')."""
    if not path or not isinstance(path, str):
        return None
    normalized = re.sub(r"\[(\d+)\]", r".\1", path.strip())
    tokens = [tok for tok in normalized.split(".") if tok]
    current = data
    for token in tokens:
        if isinstance(current, dict):
            if token not in current:
                return None
            current = current[token]
        elif isinstance(current, list):
            try:
                idx = int(token)
            except ValueError:
                return None
            if idx < 0 or idx >= len(current):
                return None
            current = current[idx]
        else:
            return None
    return current


def _safe_non_negative_int(value: Any) -> int:
    if value is None or isinstance(value, bool):
        return 0
    try:
        return max(0, int(value))
    except (TypeError, ValueError):
        return 0


class CustomHTTPProvider(BaseHttpLLMProvider):
    """Concrete BaseLLMProvider for bespoke non-OpenAI REST (json) or SSE endpoints."""

    def _resolve_url(self) -> str:
        raw = (self.config.base_url or "").strip()
        if not raw:
            raise LLMProviderError(
                "PROVIDER_BAD_REQUEST",
                "base_url is required for custom_http provider.",
                status_code=400,
            )
        return self._validate_url(raw)

    def _resolve_method(self) -> str:
        method = str(self.config.request_adapter.get("method") or "POST").strip().upper()
        if method not in _ALLOWED_METHODS:
            raise LLMProviderError(
                "PROVIDER_BAD_REQUEST",
                f"Unsupported custom_http method '{method}'. Allowed: POST, PUT.",
                status_code=400,
            )
        return method

    def _resolve_stream_mode(self) -> str:
        mode = str(self.config.request_adapter.get("stream_mode") or "json").strip().lower()
        if mode not in ("json", "sse"):
            raise LLMProviderError(
                "PROVIDER_BAD_REQUEST",
                f"Unsupported custom_http stream_mode '{mode}'. Allowed: json, sse.",
                status_code=400,
            )
        return mode

    def _build_headers(self) -> Dict[str, str]:
        headers: Dict[str, str] = {"Content-Type": "application/json"}
        headers.update(sanitize_custom_headers(self.config.custom_headers))
        api_key = (self.config.api_key or "").strip()
        if api_key:
            header_name = (self.config.auth_header_name or "Authorization").strip()
            header_prefix = self.config.auth_header_prefix
            headers[header_name] = f"{header_prefix}{api_key}"
        return headers

    def _build_body(
        self,
        messages: List[Dict[str, str]],
        *,
        temperature: float,
        max_tokens: int,
        top_p: Optional[float],
    ) -> Any:
        system_prompt = "\n\n".join(
            msg["content"].strip() for msg in messages if msg["role"] == "system" and msg["content"].strip()
        )
        user_messages = [msg["content"] for msg in messages if msg["role"] == "user"]
        user_query = user_messages[-1] if user_messages else ""

        template = self.config.request_adapter.get("body_template")
        if template is None:
            template = _DEFAULT_BODY_TEMPLATE
        elif not isinstance(template, (dict, list)):
            raise LLMProviderError(
                "PROVIDER_BAD_REQUEST",
                "custom_http request_adapter.body_template must be a JSON object or array.",
                status_code=400,
            )

        variables: Dict[str, Any] = {
            "model_id": self.config.model_id,
            "system_prompt": system_prompt,
            "user_query": user_query,
            "messages": messages,
            "temperature": float(temperature),
            "max_tokens": int(max_tokens),
            "top_p": float(top_p) if top_p is not None else 1.0,
        }
        return substitute_template_ast(template, variables)

    async def _stream_json_mode(
        self,
        method: str,
        url: str,
        headers: Dict[str, str],
        body: Any,
        *,
        timeout: Optional[httpx.Timeout] = None,
    ) -> AsyncIterator[StreamChunk]:
        try:
            response = await self._client.request(
                method,
                url,
                json=body,
                headers=headers,
                timeout=timeout,
            )
        except Exception as exc:
            raise map_transport_error(
                exc,
                provider=self.config.provider,
                api_key=self.config.api_key,
            ) from exc

        if response.status_code >= 300:
            raise map_http_status_error(
                response.status_code,
                response.text,
                provider=self.config.provider,
                api_key=self.config.api_key,
            )

        try:
            payload = response.json()
        except Exception as exc:
            raise LLMProviderError(
                "PROVIDER_UPSTREAM_ERROR",
                "Custom HTTP endpoint returned invalid JSON.",
                status_code=502,
            ) from exc

        text_path = str(self.config.request_adapter.get("response_text_path") or "text")
        input_path = self.config.request_adapter.get("usage_input_path")
        output_path = self.config.request_adapter.get("usage_output_path")

        extracted_text = extract_by_path(payload, text_path)
        if extracted_text is None:
            raise LLMProviderError(
                "PROVIDER_UPSTREAM_ERROR",
                f"Custom HTTP response missing configured path '{text_path}'.",
                status_code=502,
            )
        text = str(extracted_text)
        input_tokens = _safe_non_negative_int(extract_by_path(payload, input_path))
        output_tokens = _safe_non_negative_int(extract_by_path(payload, output_path))

        yield StreamChunk(
            text=text,
            finish_reason="stop",
            input_tokens=input_tokens,
            output_tokens=output_tokens,
        )

    async def _stream_sse_mode(
        self,
        method: str,
        url: str,
        headers: Dict[str, str],
        body: Any,
        *,
        timeout: Optional[httpx.Timeout] = None,
    ) -> AsyncIterator[StreamChunk]:
        text_path = str(
            self.config.request_adapter.get("stream_text_path")
            or self.config.request_adapter.get("response_text_path")
            or "text"
        )
        finish_path = self.config.request_adapter.get("finish_reason_path")
        input_path = self.config.request_adapter.get("usage_input_path")
        output_path = self.config.request_adapter.get("usage_output_path")

        try:
            async with self._client.stream(
                method,
                url,
                json=body,
                headers=headers,
                timeout=timeout,
            ) as response:
                if response.status_code >= 300:
                    err_body = (await response.aread()).decode("utf-8", errors="replace")
                    raise map_http_status_error(
                        response.status_code,
                        err_body,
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

                    raw_text = extract_by_path(event, text_path)
                    text = str(raw_text) if raw_text is not None else ""
                    raw_finish = extract_by_path(event, finish_path) if finish_path else None
                    finish_reason = str(raw_finish) if raw_finish else None
                    input_tokens = _safe_non_negative_int(extract_by_path(event, input_path))
                    output_tokens = _safe_non_negative_int(extract_by_path(event, output_path))

                    if text or finish_reason or input_tokens or output_tokens:
                        yield StreamChunk(
                            text=text,
                            finish_reason=finish_reason,
                            input_tokens=input_tokens,
                            output_tokens=output_tokens,
                        )
        except LLMProviderError:
            raise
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
        timeout: Optional[httpx.Timeout] = None,
    ) -> AsyncIterator[StreamChunk]:
        normalized = normalize_messages(messages)
        url = self._resolve_url()
        method = self._resolve_method()
        mode = self._resolve_stream_mode()
        headers = self._build_headers()
        body = self._build_body(
            normalized,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
        )

        if mode == "sse":
            async for chunk in self._stream_sse_mode(method, url, headers, body, timeout=timeout):
                yield chunk
        else:
            async for chunk in self._stream_json_mode(method, url, headers, body, timeout=timeout):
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
        parts: List[str] = []
        async for chunk in self.stream_chat(
            messages,
            temperature=temperature,
            max_tokens=max_tokens,
            top_p=top_p,
            timeout=timeout,
        ):
            if chunk.text:
                parts.append(chunk.text)
        return "".join(parts)

    async def test_connection(self) -> Dict[str, Any]:
        probe_timeout = httpx.Timeout(10.0, connect=5.0)

        async def _probe() -> None:
            await self.complete_chat(
                [{"role": "user", "content": "Reply with OK"}],
                temperature=0.0,
                max_tokens=5,
                timeout=probe_timeout,
            )

        return await self._run_probe(_probe)
