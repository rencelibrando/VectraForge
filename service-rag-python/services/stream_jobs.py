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
PING_INTERVAL_SECONDS = 12.0


@dataclass
class StreamJob:
    """In-flight or recently completed resumable SSE stream job."""

    job_id: str
    session_key: str
    user_id: str
    workspace_id: str = ""
    events: List[str] = field(default_factory=list)
    finished_at: Optional[float] = None
    task: Optional[asyncio.Task[Any]] = None
    _cond: asyncio.Condition = field(default_factory=asyncio.Condition)

    @property
    def finished(self) -> bool:
        return self.finished_at is not None

    async def publish(self, chunk: str) -> None:
        if chunk.startswith(":"):
            return
        async with self._cond:
            self.events.append(chunk)
            self._cond.notify_all()

    async def publish_event(self, payload: Dict[str, Any]) -> None:
        await self.publish(f"data: {json.dumps(payload)}\n\n")

    async def finish(self, status: str) -> None:
        await self.publish(f"data: {json.dumps({'type': 'end', 'status': status})}\n\n")
        async with self._cond:
            self.finished_at = time.monotonic()
            self._cond.notify_all()

    async def subscribe(self, after: int = -1) -> AsyncIterator[str]:
        cursor = max(after + 1, 0)
        while True:
            async with self._cond:
                if cursor >= len(self.events) and not self.finished:
                    try:
                        await asyncio.wait_for(self._cond.wait(), PING_INTERVAL_SECONDS)
                    except asyncio.TimeoutError:
                        pass
                batch, done = self.events[cursor:], self.finished
            if not batch and not done:
                yield ": ping\n\n"
                continue
            for seq, chunk in enumerate(batch, start=cursor):
                yield f"id: {seq}\n{chunk}"
            cursor += len(batch)
            if done and cursor >= len(self.events):
                return


class BaseStreamJobStore(ABC):
    """Abstract stream job store interface (in-memory in v1, Redis-ready for v2)."""

    @abstractmethod
    def create(
        self,
        session_key: str,
        user_id: str,
        *,
        workspace_id: str = "",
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

    @staticmethod
    def _scoped_session_key(session_key: str, workspace_id: str) -> str:
        return f"{workspace_id}:{session_key}" if workspace_id else session_key

    def create(
        self,
        session_key: str,
        user_id: str,
        *,
        workspace_id: str = "",
    ) -> StreamJob:
        self._prune()
        scoped_key = self._scoped_session_key(session_key, workspace_id)
        job = StreamJob(
            job_id=uuid.uuid4().hex,
            session_key=scoped_key,
            user_id=user_id,
            workspace_id=workspace_id,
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
        scoped_key = self._scoped_session_key(session_key, workspace_id)
        job = self._jobs.get(self._by_session.get(scoped_key, ""))
        if not job or job.finished:
            return None
        if not _matches_owner(job, user_id=user_id, workspace_id=workspace_id):
            return None
        return job

    def _prune(self) -> None:
        now = time.monotonic()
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
