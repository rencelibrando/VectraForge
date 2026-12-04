"""Resumable SSE job store with Redis-ready abstract port (BaseStreamJobStore)."""

from __future__ import annotations

import asyncio
import json
import time
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, AsyncIterator, Dict, List, Optional

JOB_TTL_SECONDS = 300
MAX_RETAINED_JOBS = 300
MAX_EVENTS_PER_JOB = 20000
PING_INTERVAL_SECONDS = 12.0


@dataclass
class StreamJob:
    """In-flight or recently completed resumable SSE stream job."""

    job_id: str
    session_key: str
    user_id: str
    workspace_id: str = ""
    cancel_on_disconnect: bool = False
    events: List[str] = field(default_factory=list)
    base_seq: int = 0
    finished_at: Optional[float] = None
    task: Optional[asyncio.Task[Any]] = None
    _cond: asyncio.Condition = field(default_factory=asyncio.Condition)

    @property
    def finished(self) -> bool:
        return self.finished_at is not None

    @property
    def total_published(self) -> int:
        return self.base_seq + len(self.events)

    async def publish(self, chunk: str) -> None:
        if chunk.startswith(":"):
            return
        async with self._cond:
            self.events.append(chunk)
            if len(self.events) > MAX_EVENTS_PER_JOB:
                drop = len(self.events) - MAX_EVENTS_PER_JOB
                del self.events[:drop]
                self.base_seq += drop
            self._cond.notify_all()

    async def publish_event(self, payload: Dict[str, Any]) -> None:
        await self.publish(f"data: {json.dumps(payload)}\n\n")

    async def finish(self, status: str) -> None:
        await self.publish(f"data: {json.dumps({'type': 'end', 'status': status})}\n\n")
        async with self._cond:
            self.finished_at = time.monotonic()
            self._cond.notify_all()

    async def subscribe(self, after: int = -1) -> AsyncIterator[str]:
        cursor = max(after + 1, self.base_seq)
        try:
            while True:
                async with self._cond:
                    if cursor < self.base_seq:
                        cursor = self.base_seq
                    rel_idx = cursor - self.base_seq
                    if rel_idx >= len(self.events) and not self.finished:
                        try:
                            await asyncio.wait_for(self._cond.wait(), PING_INTERVAL_SECONDS)
                        except asyncio.TimeoutError:
                            pass
                    if cursor < self.base_seq:
                        cursor = self.base_seq
                    rel_idx = cursor - self.base_seq
                    batch, done = self.events[rel_idx:], self.finished
                if not batch and not done:
                    yield ": ping\n\n"
                    continue
                for seq, chunk in enumerate(batch, start=cursor):
                    yield f"id: {seq}\n{chunk}"
                cursor += len(batch)
                if done and cursor >= self.total_published:
                    return
        finally:
            if (
                self.cancel_on_disconnect
                and not self.finished
                and self.task is not None
                and not self.task.done()
            ):
                self.task.cancel()


class BaseStreamJobStore(ABC):
    """Abstract stream job store interface (in-memory in v1, Redis-ready for v2)."""

    @abstractmethod
    def create(
        self,
        session_key: str,
        user_id: str,
        *,
        workspace_id: str = "",
        cancel_on_disconnect: bool = False,
    ) -> StreamJob:
        ...

    @abstractmethod
    def get(
        self,
        job_id: str,
        user_id: str = "",
        *,
        workspace_id: str = "",
    ) -> Optional[StreamJob]:
        ...

    @abstractmethod
    def active_for_session(
        self,
        session_key: str,
        user_id: Optional[str] = None,
        *,
        workspace_id: str = "",
    ) -> Optional[StreamJob]:
        ...


def _matches_owner(
    job: StreamJob,
    *,
    user_id: Optional[str],
    workspace_id: str,
) -> bool:
    if job.workspace_id and workspace_id and job.workspace_id != workspace_id:
        return False
    if job.workspace_id and not workspace_id:
        return False
    if user_id is not None:
        if job.user_id and user_id and job.user_id != user_id:
            return False
        if (
            job.user_id
            and not user_id
            and job.user_id not in ("anon", "")
            and not job.user_id.startswith("anon_")
        ):
            return False
    return True


class InMemoryStreamJobStore(BaseStreamJobStore):
    """Single-node v1 in-memory stream job registry."""

    def __init__(self) -> None:
        self._jobs: Dict[str, StreamJob] = {}
        self._by_session: Dict[str, str] = {}
        self._last_prune: float = 0.0

    @staticmethod
    def _scoped_session_key(session_key: str, workspace_id: str) -> str:
        return f"{workspace_id}:{session_key}" if workspace_id else session_key

    def _maybe_prune(self) -> None:
        now = time.monotonic()
        if now - self._last_prune >= 30.0 or len(self._jobs) > MAX_RETAINED_JOBS:
            self._prune()

    def stats(self) -> Dict[str, int]:
        """Return active and retained stream job counts for saturation telemetry."""
        self._maybe_prune()
        active = sum(1 for j in self._jobs.values() if not j.finished)
        return {
            "active_jobs": active,
            "retained_jobs": len(self._jobs),
        }

    def create(
        self,
        session_key: str,
        user_id: str,
        *,
        workspace_id: str = "",
        cancel_on_disconnect: bool = False,
    ) -> StreamJob:
        self._prune()
        scoped_key = self._scoped_session_key(session_key, workspace_id)
        job = StreamJob(
            job_id=uuid.uuid4().hex,
            session_key=scoped_key,
            user_id=user_id,
            workspace_id=workspace_id,
            cancel_on_disconnect=cancel_on_disconnect,
        )
        self._jobs[job.job_id] = job
        self._by_session[scoped_key] = job.job_id
        return job

    def get(
        self,
        job_id: str,
        user_id: str = "",
        *,
        workspace_id: str = "",
    ) -> Optional[StreamJob]:
        self._maybe_prune()
        job = self._jobs.get(job_id)
        if not job:
            return None
        if not _matches_owner(job, user_id=user_id, workspace_id=workspace_id):
            return None
        return job

    def active_for_session(
        self,
        session_key: str,
        user_id: Optional[str] = None,
        *,
        workspace_id: str = "",
    ) -> Optional[StreamJob]:
        self._maybe_prune()
        scoped_key = self._scoped_session_key(session_key, workspace_id)
        job = self._jobs.get(self._by_session.get(scoped_key, ""))
        if not job or job.finished:
            return None
        if not _matches_owner(job, user_id=user_id, workspace_id=workspace_id):
            return None
        return job

    def _prune(self) -> None:
        now = time.monotonic()
        self._last_prune = now
        finished = sorted(
            (j for j in self._jobs.values() if j.finished and j.finished_at is not None),
            key=lambda j: j.finished_at or 0.0,
        )
        overflow = max(len(finished) - MAX_RETAINED_JOBS, 0)
        for idx, job in enumerate(finished):
            if job.finished_at is not None and (
                idx < overflow or now - job.finished_at > JOB_TTL_SECONDS
            ):
                self._jobs.pop(job.job_id, None)
                if self._by_session.get(job.session_key) == job.job_id:
                    self._by_session.pop(job.session_key, None)


StreamJobRegistry = InMemoryStreamJobStore
stream_jobs = InMemoryStreamJobStore()
