"""Pure ASGI internal-service authentication and request-correlation middleware for FastAPI."""

from __future__ import annotations

import hmac
import logging
import os
import time
import uuid
from typing import Any, Awaitable, Callable, Dict, FrozenSet, List, Tuple

from fastapi.responses import JSONResponse

from core.runtime_executors import request_id_var

logger = logging.getLogger("vectraforge.rag.http")

EXEMPT_PATHS: FrozenSet[str] = frozenset({"/health"})

ASGIApp = Callable[[Dict[str, Any], Callable[[], Awaitable[Dict[str, Any]]], Callable[[Dict[str, Any]], Awaitable[None]]], Awaitable[None]]


def _get_expected_secret() -> str:
    return os.getenv("INTERNAL_SERVICE_SECRET", "").strip()


def _extract_header(headers: List[Tuple[bytes, bytes]], target_lower: bytes) -> str:
    for raw_key, raw_val in headers:
        if raw_key.lower() == target_lower:
            return raw_val.decode("latin-1", errors="ignore").strip()
    return ""


class InternalServiceAuthMiddleware:
    """Pure ASGI middleware enforcing ``X-Internal-Service-Key`` on every route except ``/health``.

    Avoids Starlette ``BaseHTTPMiddleware`` stream wrapping overhead on SSE responses while
    failing closed (401/403) with constant-time ``hmac.compare_digest``.
    """

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(
        self,
        scope: Dict[str, Any],
        receive: Callable[[], Awaitable[Dict[str, Any]]],
        send: Callable[[Dict[str, Any]], Awaitable[None]],
    ) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        path = scope.get("path") or ""
        method = (scope.get("method") or "GET").upper()
        if path in EXEMPT_PATHS and method == "GET":
            await self.app(scope, receive, send)
            return

        headers = scope.get("headers") or []
        provided = _extract_header(headers, b"x-internal-service-key")
        if not provided:
            response = JSONResponse(
                status_code=401,
                content={
                    "error": "Missing X-Internal-Service-Key header",
                    "code": "INTERNAL_AUTH_MISSING",
                },
            )
            await response(scope, receive, send)
            return

        expected = _get_expected_secret()
        if not expected:
            response = JSONResponse(
                status_code=403,
                content={
                    "error": "INTERNAL_SERVICE_SECRET is not configured on RAG service",
                    "code": "INTERNAL_AUTH_MISCONFIGURED",
                },
            )
            await response(scope, receive, send)
            return

        if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
            response = JSONResponse(
                status_code=403,
                content={
                    "error": "Invalid X-Internal-Service-Key",
                    "code": "INTERNAL_AUTH_INVALID",
                },
            )
            await response(scope, receive, send)
            return

        await self.app(scope, receive, send)


class RequestContextMiddleware:
    """Pure ASGI middleware propagating X-Request-Id and emitting structured request timing logs."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(
        self,
        scope: Dict[str, Any],
        receive: Callable[[], Awaitable[Dict[str, Any]]],
        send: Callable[[Dict[str, Any]], Awaitable[None]],
    ) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return

        headers = scope.get("headers") or []
        req_id = _extract_header(headers, b"x-request-id") or uuid.uuid4().hex
        path = scope.get("path") or ""
        method = (scope.get("method") or "GET").upper()
        token = request_id_var.set(req_id)
        started = time.perf_counter()
        status_code = 500

        async def send_with_request_id(message: Dict[str, Any]) -> None:
            nonlocal status_code
            if message.get("type") == "http.response.start":
                status_code = int(message.get("status", 200))
                raw_headers = list(message.get("headers") or [])
                has_id = any(k.lower() == b"x-request-id" for k, _ in raw_headers)
                if not has_id:
                    raw_headers.append((b"x-request-id", req_id.encode("latin-1")))
                message = {**message, "headers": raw_headers}
            await send(message)

        try:
            await self.app(scope, receive, send_with_request_id)
        finally:
            elapsed_ms = round((time.perf_counter() - started) * 1000.0, 1)
            request_id_var.reset(token)
            if path != "/health":
                logger.info(
                    "http_request method=%s path=%s status=%d latency_ms=%.1f request_id=%s",
                    method,
                    path,
                    status_code,
                    elapsed_ms,
                    req_id,
                )
