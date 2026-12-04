"""Shared thread-safe PostgreSQL connection pool and asyncio thread offload helper.

Per 12-Factor and DIP principles, database URLs, timeouts, and pool limits come
from ``core.config`` / environment variables, and async orchestration runs sync
psycopg2 work off the event loop via ``run_db`` (``asyncio.to_thread``).
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
import weakref
from contextlib import contextmanager
from typing import Any, Callable, Dict, Iterator, Optional, TypeVar

from psycopg2 import pool as pg_pool

from core.config import (
    DB_CONNECT_TIMEOUT_SECONDS,
    DB_IDLE_IN_TRANSACTION_TIMEOUT_MS,
    DB_POOL_MIN,
    DB_STATEMENT_TIMEOUT_MS,
    POSTGRES_DB_URL,
    PYTHON_DB_POOL_MAX,
)

logger = logging.getLogger(__name__)

T = TypeVar("T")

_pool_lock = threading.Lock()
_shared_pool: Optional[pg_pool.ThreadedConnectionPool] = None


class _PoolGate:
    """Bounded waiting gate and checkout counter attached to a psycopg2 pool."""

    def __init__(self, maxconn: int, acquire_timeout: float) -> None:
        self.maxconn = max(1, int(maxconn))
        self.acquire_timeout = max(1.0, float(acquire_timeout))
        self.semaphore = threading.BoundedSemaphore(self.maxconn)
        self._lock = threading.Lock()
        self.checked_out = 0

    def acquire(self) -> None:
        if not self.semaphore.acquire(timeout=self.acquire_timeout):
            raise pg_pool.PoolError(
                f"Timed out after {self.acquire_timeout:.1f}s waiting for a PostgreSQL connection "
                f"(max={self.maxconn})."
            )
        with self._lock:
            self.checked_out += 1

    def release(self) -> None:
        with self._lock:
            self.checked_out = max(0, self.checked_out - 1)
        self.semaphore.release()


_pool_gates: "weakref.WeakKeyDictionary[pg_pool.ThreadedConnectionPool, _PoolGate]" = (
    weakref.WeakKeyDictionary()
)


def _get_pool_bounds() -> tuple[int, int]:
    minconn = max(1, int(os.getenv("DB_POOL_MIN", str(DB_POOL_MIN))))
    raw_max = os.getenv("PYTHON_DB_POOL_MAX") or os.getenv("DB_POOL_MAX") or str(PYTHON_DB_POOL_MAX)
    maxconn = max(minconn, int(raw_max))
    return minconn, maxconn


def _build_session_options() -> str:
    stmt_ms = max(0, int(os.getenv("DB_STATEMENT_TIMEOUT_MS", str(DB_STATEMENT_TIMEOUT_MS))))
    idle_ms = max(
        0,
        int(
            os.getenv(
                "DB_IDLE_IN_TRANSACTION_TIMEOUT_MS",
                str(DB_IDLE_IN_TRANSACTION_TIMEOUT_MS),
            )
        ),
    )
    parts = []
    if stmt_ms > 0:
        parts.append(f"-c statement_timeout={stmt_ms}")
    if idle_ms > 0:
        parts.append(f"-c idle_in_transaction_session_timeout={idle_ms}")
    return " ".join(parts)


def create_db_pool(
    dsn: Optional[str] = None,
    *,
    minconn: Optional[int] = None,
    maxconn: Optional[int] = None,
) -> pg_pool.ThreadedConnectionPool:
    """Create a bounded ``ThreadedConnectionPool`` with session timeouts and TCP keepalives."""
    default_min, default_max = _get_pool_bounds()
    resolved_min = max(1, minconn if minconn is not None else default_min)
    resolved_max = max(resolved_min, maxconn if maxconn is not None else default_max)
    resolved_dsn = (
        dsn or os.getenv("POSTGRES_DB_URL") or os.getenv("DATABASE_URL") or POSTGRES_DB_URL
    )
    connect_timeout = max(
        1, int(os.getenv("DB_CONNECT_TIMEOUT_SECONDS", str(DB_CONNECT_TIMEOUT_SECONDS)))
    )
    kwargs: Dict[str, Any] = {
        "dsn": resolved_dsn,
        "connect_timeout": connect_timeout,
        "keepalives": 1,
        "keepalives_idle": 30,
        "keepalives_interval": 10,
        "keepalives_count": 3,
    }
    session_options = _build_session_options()
    if session_options:
        kwargs["options"] = session_options

    pool = pg_pool.ThreadedConnectionPool(resolved_min, resolved_max, **kwargs)
    _pool_gates[pool] = _PoolGate(resolved_max, acquire_timeout=float(connect_timeout))
    return pool


def _get_or_create_gate(active_pool: pg_pool.ThreadedConnectionPool) -> _PoolGate:
    gate = _pool_gates.get(active_pool)
    if gate is not None:
        return gate
    with _pool_lock:
        gate = _pool_gates.get(active_pool)
        if gate is None:
            maxconn = getattr(active_pool, "maxconn", PYTHON_DB_POOL_MAX)
            connect_timeout = max(
                1, int(os.getenv("DB_CONNECT_TIMEOUT_SECONDS", str(DB_CONNECT_TIMEOUT_SECONDS)))
            )
            gate = _PoolGate(int(maxconn), acquire_timeout=float(connect_timeout))
            _pool_gates[active_pool] = gate
        return gate


def get_db_pool() -> pg_pool.ThreadedConnectionPool:
    """Lazily initialize and return the process-wide PostgreSQL connection pool."""
    global _shared_pool
    if _shared_pool is not None and not _shared_pool.closed:
        return _shared_pool

    with _pool_lock:
        if _shared_pool is None or _shared_pool.closed:
            minconn, maxconn = _get_pool_bounds()
            _shared_pool = create_db_pool(minconn=minconn, maxconn=maxconn)
            logger.info(
                "Initialized shared PostgreSQL connection pool (min=%d, max=%d)",
                minconn,
                maxconn,
            )
        return _shared_pool


def get_db_pool_stats() -> Dict[str, Any]:
    """Return current checkout and capacity telemetry for the shared DB pool."""
    pool = _shared_pool
    if pool is None or pool.closed:
        minconn, maxconn = _get_pool_bounds()
        return {
            "initialized": False,
            "minconn": minconn,
            "maxconn": maxconn,
            "checked_out": 0,
        }
    gate = _pool_gates.get(pool)
    return {
        "initialized": True,
        "minconn": int(getattr(pool, "minconn", 1)),
        "maxconn": int(getattr(pool, "maxconn", gate.maxconn if gate else 0)),
        "checked_out": int(gate.checked_out) if gate else 0,
    }


@contextmanager
def get_db_connection(
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Iterator[Any]:
    """Borrow a pooled connection with bounded waiting, rollback on error, and safe return."""
    active_pool = connection_pool or get_db_pool()
    gate = _get_or_create_gate(active_pool)
    gate.acquire()
    conn = None
    discard = False
    try:
        conn = active_pool.getconn()
        yield conn
    except Exception:
        if conn is not None:
            try:
                if not conn.closed:
                    conn.rollback()
                else:
                    discard = True
            except Exception:
                discard = True
        raise
    finally:
        if conn is not None:
            if conn.closed:
                discard = True
            try:
                active_pool.putconn(conn, close=discard)
            except Exception as exc:
                logger.warning("Failed to return PostgreSQL connection to pool: %s", exc)
        gate.release()


def close_db_pool() -> None:
    """Close and release all connections in the process-wide pool."""
    global _shared_pool
    with _pool_lock:
        if _shared_pool is not None:
            try:
                if not _shared_pool.closed:
                    _shared_pool.closeall()
            except Exception as exc:
                logger.warning("Error closing shared PostgreSQL pool: %s", exc)
            finally:
                _shared_pool = None


async def run_db(fn: Callable[..., T], *args: Any, **kwargs: Any) -> T:
    """Execute a synchronous database callable on a worker thread without blocking asyncio."""
    return await asyncio.to_thread(fn, *args, **kwargs)
