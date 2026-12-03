"""Shared thread-safe PostgreSQL connection pool and asyncio thread offload helper.

Per 12-Factor & DIP principles, database URLs and pool limits are read strictly
from ``core.config`` / environment variables, and async orchestration runs sync
psycopg2 work off the event loop via ``run_db`` (``asyncio.to_thread``).
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
from contextlib import contextmanager
from typing import Any, Callable, Iterator, Optional, TypeVar

from psycopg2 import pool as pg_pool

from core.config import POSTGRES_DB_URL

logger = logging.getLogger(__name__)

T = TypeVar("T")

_pool_lock = threading.Lock()
_shared_pool: Optional[pg_pool.ThreadedConnectionPool] = None


def _get_pool_bounds() -> tuple[int, int]:
    minconn = max(1, int(os.getenv("DB_POOL_MIN", "1")))
    maxconn = max(minconn, int(os.getenv("DB_POOL_MAX", "20")))
    return minconn, maxconn


def create_db_pool(
    dsn: Optional[str] = None,
    *,
    minconn: Optional[int] = None,
    maxconn: Optional[int] = None,
) -> pg_pool.ThreadedConnectionPool:
    """Create a standalone ``ThreadedConnectionPool`` (useful for isolated tests)."""
    default_min, default_max = _get_pool_bounds()
    resolved_min = max(1, minconn if minconn is not None else default_min)
    resolved_max = max(resolved_min, maxconn if maxconn is not None else default_max)
    resolved_dsn = dsn or os.getenv("POSTGRES_DB_URL") or os.getenv("DATABASE_URL") or POSTGRES_DB_URL
    return pg_pool.ThreadedConnectionPool(resolved_min, resolved_max, dsn=resolved_dsn)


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


@contextmanager
def get_db_connection(
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Iterator[Any]:
    """Borrow a connection from the pool, rolling back on error and returning it safely."""
    active_pool = connection_pool or get_db_pool()
    conn = active_pool.getconn()
    discard = False
    try:
        yield conn
    except Exception:
        try:
            if not conn.closed:
                conn.rollback()
            else:
                discard = True
        except Exception:
            discard = True
        raise
    finally:
        if conn.closed:
            discard = True
        try:
            active_pool.putconn(conn, close=discard)
        except Exception as exc:
            logger.warning("Failed to return PostgreSQL connection to pool: %s", exc)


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
