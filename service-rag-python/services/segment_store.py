"""Structured ExtractedSegment persistence using gzip-compressed JSON in private Storage."""

from __future__ import annotations

import asyncio
import gzip
import json
import logging
import os
import random
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Dict, List, Optional
from urllib.parse import quote

import httpx

from core.config import SUPABASE_SERVICE_ROLE_KEY, SUPABASE_URL
from schemas.contracts import ExtractedSegment

logger = logging.getLogger(__name__)

_TRANSIENT_STATUSES = frozenset({429, 502, 503, 504})
_SEGMENT_BUNDLE_VERSION = 1


def build_segments_storage_path(workspace_id: str, kb_id: str, document_id: str) -> str:
    """Return the canonical private Storage key for a document's gzipped segment bundle."""
    return f"{workspace_id}/{kb_id}/segments/{document_id}.json.gz"


@dataclass
class StoredSegmentBundle:
    """Parsed gzip segment bundle restored from Storage."""

    segments: List[ExtractedSegment]
    warnings: List[str] = field(default_factory=list)
    metadata: Dict[str, Any] = field(default_factory=dict)


def serialize_segment_bundle_gzip(
    segments: List[ExtractedSegment],
    *,
    warnings: Optional[List[str]] = None,
    metadata: Optional[Dict[str, Any]] = None,
) -> bytes:
    """Serialize segments and parser metadata into level-6 gzip JSON bytes."""
    payload = {
        "version": _SEGMENT_BUNDLE_VERSION,
        "warnings": list(warnings or []),
        "metadata": dict(metadata or {}),
        "segments": [seg.model_dump() for seg in segments],
    }
    raw_json = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return gzip.compress(raw_json, compresslevel=6)


def deserialize_segment_bundle_gzip(raw_gzip: bytes) -> Optional[StoredSegmentBundle]:
    """Decompress and validate a gzip segment bundle; return None if corrupted."""
    if not raw_gzip:
        return None
    try:
        raw_json = gzip.decompress(raw_gzip).decode("utf-8")
        payload = json.loads(raw_json)
    except Exception as exc:
        logger.warning("Failed to decompress/parse segment bundle: %s", exc)
        return None

    if not isinstance(payload, dict) or payload.get("version") != _SEGMENT_BUNDLE_VERSION:
        return None

    raw_segments = payload.get("segments")
    if not isinstance(raw_segments, list):
        return None

    segments: List[ExtractedSegment] = []
    for item in raw_segments:
        try:
            segments.append(ExtractedSegment.model_validate(item))
        except Exception as exc:
            logger.warning("Invalid segment item in stored bundle: %s", exc)
            return None

    raw_warnings = payload.get("warnings")
    warnings = [str(w) for w in raw_warnings] if isinstance(raw_warnings, list) else []
    raw_meta = payload.get("metadata")
    metadata = dict(raw_meta) if isinstance(raw_meta, dict) else {}
    return StoredSegmentBundle(segments=segments, warnings=warnings, metadata=metadata)


class BaseSegmentStore(ABC):
    """Hexagonal port persisting parsed ``ExtractedSegment[]`` across re-indexes."""

    @abstractmethod
    async def save_segments(
        self,
        path: str,
        segments: List[ExtractedSegment],
        *,
        warnings: Optional[List[str]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> int:
        """Persist segments under ``path`` and return compressed byte count."""
        ...

    @abstractmethod
    async def load_segments(self, path: str) -> Optional[List[ExtractedSegment]]:
        """Load persisted segments from ``path``, or return None if unavailable."""
        ...

    @abstractmethod
    async def delete_segments(self, path: str) -> None:
        """Delete any persisted segment bundle at ``path``."""
        ...

    async def load_segment_bundle(self, path: str) -> Optional[StoredSegmentBundle]:
        """Load segments along with parser warnings and layout metadata."""
        segments = await self.load_segments(path)
        if segments is None:
            return None
        return StoredSegmentBundle(segments=segments)


class InMemorySegmentStore(BaseSegmentStore):
    """In-memory gzip-backed ``BaseSegmentStore`` for fast unit and integration tests."""

    def __init__(self) -> None:
        self._blobs: Dict[str, bytes] = {}

    async def save_segments(
        self,
        path: str,
        segments: List[ExtractedSegment],
        *,
        warnings: Optional[List[str]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> int:
        compressed = serialize_segment_bundle_gzip(
            segments, warnings=warnings, metadata=metadata
        )
        self._blobs[path.lstrip("/")] = compressed
        return len(compressed)

    async def load_segments(self, path: str) -> Optional[List[ExtractedSegment]]:
        bundle = await self.load_segment_bundle(path)
        return bundle.segments if bundle is not None else None

    async def load_segment_bundle(self, path: str) -> Optional[StoredSegmentBundle]:
        blob = self._blobs.get(path.lstrip("/"))
        if blob is None:
            return None
        return deserialize_segment_bundle_gzip(blob)

    async def delete_segments(self, path: str) -> None:
        self._blobs.pop(path.lstrip("/"), None)


class SupabaseSegmentStore(BaseSegmentStore):
    """Stores gzip-compressed segment bundles inside the private Supabase Storage bucket."""

    def __init__(
        self,
        *,
        supabase_url: Optional[str] = None,
        service_role_key: Optional[str] = None,
        bucket: str = "documents",
        http_client: Optional[httpx.AsyncClient] = None,
    ) -> None:
        self._base_url = (supabase_url or os.getenv("SUPABASE_URL") or SUPABASE_URL).rstrip("/")
        self._service_key = (
            service_role_key
            or os.getenv("SUPABASE_SERVICE_ROLE_KEY")
            or SUPABASE_SERVICE_ROLE_KEY
        ).strip()
        self._bucket = bucket
        self._owns_client = http_client is None
        self._http = http_client or httpx.AsyncClient(
            timeout=httpx.Timeout(connect=10.0, read=60.0, write=30.0, pool=10.0),
            limits=httpx.Limits(
                max_connections=20,
                max_keepalive_connections=10,
                keepalive_expiry=30.0,
            ),
            follow_redirects=False,
        )

    async def aclose(self) -> None:
        if self._owns_client:
            await self._http.aclose()

    def _auth_headers(self) -> Dict[str, str]:
        if not self._service_key:
            raise RuntimeError(
                "SUPABASE_SERVICE_ROLE_KEY is required to access private segment storage."
            )
        return {
            "Authorization": f"Bearer {self._service_key}",
            "apikey": self._service_key,
        }

    @staticmethod
    def _encode_path(path: str) -> str:
        clean = path.lstrip("/")
        return "/".join(quote(seg, safe="") for seg in clean.split("/"))

    async def save_segments(
        self,
        path: str,
        segments: List[ExtractedSegment],
        *,
        warnings: Optional[List[str]] = None,
        metadata: Optional[Dict[str, Any]] = None,
    ) -> int:
        compressed = serialize_segment_bundle_gzip(
            segments, warnings=warnings, metadata=metadata
        )
        headers = {
            **self._auth_headers(),
            "Content-Type": "application/gzip",
            "x-upsert": "true",
        }
        url = f"{self._base_url}/storage/v1/object/{self._bucket}/{self._encode_path(path)}"
        last_resp: Optional[httpx.Response] = None
        for attempt in range(3):
            try:
                resp = await self._http.post(url, headers=headers, content=compressed)
            except (httpx.ConnectError, httpx.RemoteProtocolError):
                if attempt < 2:
                    await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                    continue
                raise
            last_resp = resp
            if resp.status_code in _TRANSIENT_STATUSES and attempt < 2:
                await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                continue
            resp.raise_for_status()
            return len(compressed)

        assert last_resp is not None
        last_resp.raise_for_status()
        return len(compressed)

    async def load_segments(self, path: str) -> Optional[List[ExtractedSegment]]:
        bundle = await self.load_segment_bundle(path)
        return bundle.segments if bundle is not None else None

    async def load_segment_bundle(self, path: str) -> Optional[StoredSegmentBundle]:
        if not path or not self._service_key:
            return None
        headers = self._auth_headers()
        url = (
            f"{self._base_url}/storage/v1/object/authenticated/"
            f"{self._bucket}/{self._encode_path(path)}"
        )
        for attempt in range(3):
            try:
                resp = await self._http.get(url, headers=headers)
            except (httpx.ConnectError, httpx.RemoteProtocolError):
                if attempt < 2:
                    await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                    continue
                raise
            if resp.status_code == 404:
                return None
            if resp.status_code in _TRANSIENT_STATUSES and attempt < 2:
                await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                continue
            resp.raise_for_status()
            return deserialize_segment_bundle_gzip(resp.content)
        return None

    async def delete_segments(self, path: str) -> None:
        clean = path.lstrip("/")
        if not clean or not self._service_key:
            return
        headers = {**self._auth_headers(), "Content-Type": "application/json"}
        url = f"{self._base_url}/storage/v1/object/{self._bucket}"
        resp = await self._http.request(
            "DELETE", url, headers=headers, json={"prefixes": [clean]}
        )
        if resp.status_code not in (200, 204, 404):
            resp.raise_for_status()
