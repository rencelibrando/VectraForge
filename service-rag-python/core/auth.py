"""Internal service-to-service authentication middleware for FastAPI."""

from __future__ import annotations

import hmac
import os
from typing import FrozenSet

from fastapi import Request
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

EXEMPT_PATHS: FrozenSet[str] = frozenset({"/health"})


def _get_expected_secret() -> str:
    return os.getenv("INTERNAL_SERVICE_SECRET", "").strip()


class InternalServiceAuthMiddleware(BaseHTTPMiddleware):
    """Requires a valid ``X-Internal-Service-Key`` header on every route except ``/health``.

    Fails closed (401/403) when the header is missing, mismatched, or the server
    secret is unconfigured. Uses constant-time ``hmac.compare_digest``.
    """

    async def dispatch(self, request: Request, call_next):
        if request.url.path in EXEMPT_PATHS and request.method == "GET":
            return await call_next(request)

        provided = (request.headers.get("X-Internal-Service-Key") or "").strip()
        if not provided:
            return JSONResponse(
                status_code=401,
                content={
                    "error": "Missing X-Internal-Service-Key header",
                    "code": "INTERNAL_AUTH_MISSING",
                },
            )

        expected = _get_expected_secret()
        if not expected:
            return JSONResponse(
                status_code=403,
                content={
                    "error": "INTERNAL_SERVICE_SECRET is not configured on RAG service",
                    "code": "INTERNAL_AUTH_MISCONFIGURED",
                },
            )

        if not hmac.compare_digest(provided.encode("utf-8"), expected.encode("utf-8")):
            return JSONResponse(
                status_code=403,
                content={
                    "error": "Invalid X-Internal-Service-Key",
                    "code": "INTERNAL_AUTH_INVALID",
                },
            )

        return await call_next(request)
