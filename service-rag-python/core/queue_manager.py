"""Provider-aware adaptive concurrency queue for shared local GPU endpoints.

Cloud LLM APIs and customer self-hosted BYOM endpoints execute concurrently without
waiting behind the platform's shared local GPU semaphore. Only connections targeting
the platform's own shared local inference endpoint acquire a bounded FIFO GPU slot.
"""

from __future__ import annotations

import asyncio
import logging
import os
import time
from contextlib import asynccontextmanager
from typing import Any, AsyncIterator, Dict, List, Optional, Tuple
from urllib.parse import urlparse

from core.config import (
    MAX_LOCAL_GPU_CONCURRENT,
    MAX_QUEUE_SIZE,
    PLATFORM_LOCAL_LLM_URL,
    QUEUE_TIMEOUT_SECONDS,
)
from services.ports.llm import LLMConnectionConfig

logger = logging.getLogger("vectraforge.queue")

LOCAL_GPU_PROVIDERS = frozenset({"lmstudio", "ollama", "vllm"})
_LOOPBACK_HOSTS = frozenset({"localhost", "127.0.0.1", "::1", "host.docker.internal"})


def _normalize_origin(url: Optional[str]) -> Optional[Tuple[str, int]]:
    raw = (url or "").strip()
    if not raw:
        return None
    parsed = urlparse(raw if "://" in raw else f"http://{raw}")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        return None
    scheme = (parsed.scheme or "http").lower()
    port = parsed.port or (443 if scheme == "https" else 80)
    canonical_host = "loopback" if host in _LOOPBACK_HOSTS else host
    return canonical_host, port


def is_platform_shared_gpu_url(
    base_url: Optional[str],
    *,
    platform_local_url: Optional[str] = None,
) -> bool:
    """Return True when base_url targets the platform's shared local GPU endpoint."""
    configured_platform = (
        platform_local_url
        if platform_local_url is not None
        else os.getenv("PLATFORM_LOCAL_LLM_URL", PLATFORM_LOCAL_LLM_URL)
    )
    platform_origin = _normalize_origin(configured_platform)
    if platform_origin is None:
        return False

    if not base_url or not base_url.strip():
        return True

    target_origin = _normalize_origin(base_url)
    if target_origin is None:
        return False
    return target_origin == platform_origin


def needs_local_gpu_slot(
    connection: Optional[LLMConnectionConfig],
    *,
    platform_local_url: Optional[str] = None,
) -> bool:
    """Decide whether a request must acquire a shared local GPU slot.

    Cloud providers and external customer BYOM endpoints return False so they run
    concurrently. Only shared platform local inference connections return True.
    """
    if connection is None:
        return True
    provider = (connection.provider or "").strip().lower()
    if provider not in LOCAL_GPU_PROVIDERS:
        return False
    return is_platform_shared_gpu_url(
        connection.base_url,
        platform_local_url=platform_local_url,
    )


class QueryQueueManager:
    """Provider-aware FIFO concurrency queue for shared local GPU inference."""

    def __init__(
        self,
        max_concurrent: int = MAX_LOCAL_GPU_CONCURRENT,
        max_queue_size: int = MAX_QUEUE_SIZE,
        queue_timeout: float = QUEUE_TIMEOUT_SECONDS,
        platform_local_url: Optional[str] = None,
    ) -> None:
        self.max_concurrent = max(1, int(max_concurrent))
        self.max_queue_size = max(1, int(max_queue_size))
        self.queue_timeout = float(queue_timeout)
        self._platform_local_url = platform_local_url

        self._lock = asyncio.Lock()
        self._ticket_counter = 0
        self._waiters: List[Dict[str, Any]] = []
        self._active_slots: Dict[int, Dict[str, Any]] = {}

        self._active_cloud_queries = 0
        self.total_cloud_served = 0

        self._started_at = time.time()
        self.total_served = 0
        self.total_queued = 0
        self.total_timeouts = 0
        self.total_rejections = 0
        self._recent_latencies: List[float] = []

    @property
    def active_queries(self) -> int:
        return len(self._active_slots)

    @property
    def queued_queries(self) -> int:
        return len(self._waiters)

    @property
    def active_cloud_queries(self) -> int:
        return self._active_cloud_queries

    def requires_gpu_slot(self, connection: Optional[LLMConnectionConfig]) -> bool:
        """Check whether the given LLM connection must serialize on the shared local GPU."""
        return needs_local_gpu_slot(connection, platform_local_url=self._platform_local_url)

    async def enter_queue(
        self,
        user_id: str = "anon",
        session_id: str = "",
        user_name: str = "",
        user_email: str = "",
    ) -> Tuple[bool, int, str]:
        """Request a shared local GPU slot.

        Returns (acquired_immediately, ticket_id, error_code).
        """
        async with self._lock:
            self._ticket_counter += 1
            ticket = self._ticket_counter

            if len(self._waiters) >= self.max_queue_size:
                self.total_rejections += 1
                logger.warning(
                    "Local GPU queue rejected ticket %s: queue full (%s/%s)",
                    ticket,
                    len(self._waiters),
                    self.max_queue_size,
                )
                return False, -1, "QUEUE_FULL"

            now = time.time()
            stale_tickets = [
                t
                for t, slot in self._active_slots.items()
                if (now - slot.get("started_at", now)) > 300.0
            ]
            for stale_ticket in stale_tickets:
                logger.warning("Auto-evicting stale local GPU ticket #%s (>300s)", stale_ticket)
                self._active_slots.pop(stale_ticket, None)

            if len(self._active_slots) < self.max_concurrent:
                self._active_slots[ticket] = {
                    "ticket": ticket,
                    "user_id": user_id,
                    "user_name": user_name,
                    "user_email": user_email,
                    "session_id": session_id,
                    "started_at": time.time(),
                }
                return True, ticket, ""

            event = asyncio.Event()
            self._waiters.append(
                {
                    "ticket": ticket,
                    "user_id": user_id,
                    "user_name": user_name,
                    "user_email": user_email,
                    "session_id": session_id,
                    "event": event,
                    "entered_at": time.time(),
                }
            )
            self.total_queued += 1
            return False, ticket, ""

    async def wait_for_slot(
        self,
        ticket: int,
        *,
        timeout: Optional[float] = None,
    ) -> bool:
        """Wait until a queued ticket is promoted to an active slot or times out."""
        event: Optional[asyncio.Event] = None
        async with self._lock:
            if ticket in self._active_slots:
                return True
            for waiter in self._waiters:
                if waiter["ticket"] == ticket:
                    event = waiter["event"]
                    break
        if event is None:
            return False

        effective_timeout = self.queue_timeout if timeout is None else float(timeout)
        try:
            await asyncio.wait_for(event.wait(), timeout=effective_timeout)
            return True
        except asyncio.TimeoutError:
            async with self._lock:
                self._waiters = [w for w in self._waiters if w["ticket"] != ticket]
                self.total_timeouts += 1
            return False

    async def get_queue_position(self, ticket: int) -> int:
        """Return 1-based FIFO position, or 0 if active or not queued."""
        async with self._lock:
            for idx, waiter in enumerate(self._waiters):
                if waiter["ticket"] == ticket:
                    return idx + 1
            return 0

    async def cancel_waiter(self, ticket: int) -> None:
        """Remove a waiting ticket if the caller disconnects or cancels."""
        async with self._lock:
            initial = len(self._waiters)
            self._waiters = [w for w in self._waiters if w["ticket"] != ticket]
            if len(self._waiters) < initial:
                logger.info("Local GPU ticket #%s cancelled while waiting in queue", ticket)

    async def release_slot(self, ticket: int) -> None:
        """Release an active GPU slot and promote the next FIFO waiter."""
        async with self._lock:
            if ticket in self._active_slots:
                slot_info = self._active_slots.pop(ticket)
                duration = time.time() - slot_info.get("started_at", time.time())
                self.total_served += 1
                self._recent_latencies.append(duration)
                if len(self._recent_latencies) > 50:
                    self._recent_latencies.pop(0)

            self._promote_waiters_locked()

    def _promote_waiters_locked(self) -> int:
        """Promote queued FIFO waiters while active slots are below max_concurrent."""
        promoted = 0
        while self._waiters and len(self._active_slots) < self.max_concurrent:
            next_waiter = self._waiters.pop(0)
            next_ticket = next_waiter["ticket"]
            self._active_slots[next_ticket] = {
                "ticket": next_ticket,
                "user_id": next_waiter["user_id"],
                "user_name": next_waiter.get("user_name", ""),
                "user_email": next_waiter.get("user_email", ""),
                "session_id": next_waiter["session_id"],
                "started_at": time.time(),
            }
            next_waiter["event"].set()
            promoted += 1
        return promoted

    async def update_limits(
        self,
        *,
        max_concurrent: Optional[int] = None,
        max_queue_size: Optional[int] = None,
        queue_timeout: Optional[float] = None,
    ) -> Dict[str, Any]:
        """Hot-apply shared local GPU queue limits and immediately promote waiting tickets."""
        async with self._lock:
            if max_concurrent is not None:
                self.max_concurrent = max(1, int(max_concurrent))
            if max_queue_size is not None:
                self.max_queue_size = max(1, int(max_queue_size))
            if queue_timeout is not None:
                self.queue_timeout = max(1.0, float(queue_timeout))
            promoted = self._promote_waiters_locked()
            logger.info(
                "Updated local GPU queue limits (max_concurrent=%d, max_queue_size=%d, timeout=%.1fs, promoted=%d)",
                self.max_concurrent,
                self.max_queue_size,
                self.queue_timeout,
                promoted,
            )
            return {
                "max_concurrent": self.max_concurrent,
                "max_queue_size": self.max_queue_size,
                "queue_timeout_sec": self.queue_timeout,
                "promoted_waiters": promoted,
            }

    @asynccontextmanager
    async def acquire_for_connection(
        self,
        connection: Optional[LLMConnectionConfig],
        *,
        user_id: str = "anon",
        session_id: str = "",
        user_name: str = "",
        user_email: str = "",
        timeout: Optional[float] = None,
    ) -> AsyncIterator[Dict[str, Any]]:
        """Adaptive execution gate: bypasses queue for cloud/BYOM, queues shared local GPU."""
        if not self.requires_gpu_slot(connection):
            self._active_cloud_queries += 1
            try:
                yield {"bypassed_gpu_queue": True, "ticket": None, "was_queued": False}
            finally:
                self._active_cloud_queries = max(0, self._active_cloud_queries - 1)
                self.total_cloud_served += 1
            return

        acquired, ticket, err_code = await self.enter_queue(
            user_id=user_id,
            session_id=session_id,
            user_name=user_name,
            user_email=user_email,
        )
        if err_code:
            raise RuntimeError(err_code)

        was_queued = not acquired
        try:
            if was_queued:
                promoted = await self.wait_for_slot(ticket, timeout=timeout)
                if not promoted:
                    raise TimeoutError("QUEUE_TIMEOUT")
            yield {"bypassed_gpu_queue": False, "ticket": ticket, "was_queued": was_queued}
        finally:
            if ticket in self._active_slots:
                await asyncio.shield(self.release_slot(ticket))
            else:
                await asyncio.shield(self.cancel_waiter(ticket))

    def get_status(self) -> Dict[str, Any]:
        """Return a snapshot of local GPU queue and concurrent cloud metrics."""
        now = time.time()
        active_list = [
            {
                "ticket": ticket,
                "user_id": slot.get("user_id"),
                "user_name": slot.get("user_name", ""),
                "user_email": slot.get("user_email", ""),
                "session_id": slot.get("session_id"),
                "running_time_sec": round(now - slot.get("started_at", now), 1),
            }
            for ticket, slot in self._active_slots.items()
        ]
        waiters_list = [
            {
                "position": idx + 1,
                "ticket": w["ticket"],
                "user_id": w.get("user_id"),
                "user_name": w.get("user_name", ""),
                "user_email": w.get("user_email", ""),
                "session_id": w.get("session_id"),
                "wait_time_sec": round(now - w.get("entered_at", now), 1),
            }
            for idx, w in enumerate(self._waiters)
        ]
        avg_latency = (
            round(sum(self._recent_latencies) / len(self._recent_latencies), 2)
            if self._recent_latencies
            else 0.0
        )

        return {
            "max_concurrent": self.max_concurrent,
            "max_queue_size": self.max_queue_size,
            "queue_timeout_sec": self.queue_timeout,
            "active_queries": len(self._active_slots),
            "queued_queries": len(self._waiters),
            "active_cloud_queries": self._active_cloud_queries,
            "total_cloud_served": self.total_cloud_served,
            "total_served": self.total_served,
            "total_queued": self.total_queued,
            "total_timeouts": self.total_timeouts,
            "total_rejections": self.total_rejections,
            "avg_latency_sec": avg_latency,
            "active_slots": active_list,
            "waiters": waiters_list,
            "uptime_sec": round(now - self._started_at, 1),
        }


queue_manager = QueryQueueManager()
