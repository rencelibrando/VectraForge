"""Durable bounded asyncio ingestion worker backed by PostgreSQL ``ingestion_jobs``.

Hexagonal & DIP-compliant:
- Depends only on abstract ports (``BaseVectorStore``, ``BaseEmbedder``,
  ``ParserRegistry``, ``ChunkerRegistry``) injected at construction.
- Claims jobs atomically with ``FOR UPDATE SKIP LOCKED``, maintains a 5-minute
  lease heartbeat every 60s, recovers expired leases after crashes, and retries
  transient failures up to ``max_attempts`` (default 3).
- Runs in-process inside FastAPI's ``lifespan`` when ``ENABLE_INGESTION_WORKER=true``
  in single-node v1, OR as a standalone container via ``python -m services.ingestion_worker``.
"""

from __future__ import annotations

import asyncio
import inspect
import itertools
import json
import logging
import os
import random
import signal
import time
from pathlib import Path
from typing import Any, Awaitable, Callable, Dict, List, Optional
from urllib.parse import quote

import httpx
from psycopg2 import pool as pg_pool
from psycopg2.extras import RealDictCursor, execute_values

from core.config import (
    INGESTION_MAX_CONCURRENT,
    MAX_CHUNKS_PER_DOCUMENT,
    MAX_OCR_PAGES,
    SUPABASE_SERVICE_ROLE_KEY,
    SUPABASE_URL,
)
from core.db import close_db_pool, get_db_connection, run_db
from core.runtime_executors import LocalCpuInferenceGate, local_cpu_inference_gate, run_cpu
from schemas.contracts import (
    DocumentChunk,
    EmbeddingModelSpec,
    ExtractedSegment,
    NormalizedDocument,
)
from services.adapters.chunkers import build_default_chunker_registry
from services.adapters.embeddings.registry import (
    EmbeddingCatalogRegistry,
    build_custom_embedding_spec,
    default_embedding_catalog_registry,
)
from services.adapters.embeddings.router import PROVIDER_MAX_BATCH, EmbeddingRouter
from services.adapters.parsers import build_default_parser_registry
from services.adapters.pgvector_store import PgVectorStore
from services.crypto import decrypt_secret
from services.ports.chunker import ChunkerRegistry
from services.ports.embedder import BaseEmbedder
from services.ports.parser import ParserRegistry, UnsupportedDocumentFormatError
from services.ports.vector_store import BaseVectorStore

logger = logging.getLogger(__name__)

StorageDownloader = Callable[[str], Awaitable[bytes]]

DEFAULT_LEASE_SECONDS = 300
DEFAULT_HEARTBEAT_INTERVAL_SECONDS = 60.0
DEFAULT_POLL_INTERVAL_SECONDS = 2.0
EXPIRED_SWEEP_INTERVAL_SECONDS = 30.0
LOCAL_EMBED_BATCH_SIZE = 16
EMBED_BATCH_SIZE = 32
_STORAGE_TRANSIENT_STATUSES = frozenset({429, 502, 503, 504})
_DOC_META_COLUMNS = """
    id, workspace_id, kb_id, filename, mime_type, file_size_bytes,
    storage_path, content_sha256, status, progress, chunk_count,
    token_count, metadata, created_at, updated_at
"""


def get_ingestion_job_sync(
    job_id: str,
    connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
) -> Optional[Dict[str, Any]]:
    """Fetch a single ingestion_jobs row without instantiating a full IngestionWorker."""
    sql = """
        SELECT id, workspace_id, kb_id, document_id, job_type, payload,
               status, attempts, max_attempts, locked_until, last_error,
               created_at, updated_at
        FROM public.ingestion_jobs
        WHERE id = %s::uuid
        LIMIT 1
    """
    with get_db_connection(connection_pool) as conn:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            cur.execute(sql, (job_id,))
            row = cur.fetchone()
        conn.commit()
    return dict(row) if row else None
_INTERNAL_DOC_META_KEYS = frozenset(
    {
        "warnings",
        "segment_count",
        "segments_preview",
        "embedding_model_id",
        "embedding_dim",
        "index_version",
        "chunking_strategy",
        "ocr_engine",
        "ocr_confidence",
        "ocr_page_count",
    }
)
_IMAGE_EXTENSIONS = frozenset({".png", ".jpg", ".jpeg"})
_REPARSE_MODES = frozenset({"none", "ocr_only", "all"})
DEFAULT_MAX_CHUNKS_CEILING = 100_000
DEFAULT_MAX_OCR_PAGES_CEILING = 500


def _extract_ocr_summary(normalized: NormalizedDocument) -> Dict[str, Any]:
    """Summarize segment-level OCR metadata for persistence on ``kb_documents.metadata``."""
    ocr_segments = [
        seg for seg in normalized.segments if seg.metadata.get("ocr_extracted") is True
    ]
    if not ocr_segments:
        return {}

    engines = [
        str(seg.metadata["ocr_engine"]).strip()
        for seg in ocr_segments
        if seg.metadata.get("ocr_engine")
    ]
    confidences = [
        float(seg.metadata["ocr_confidence"])
        for seg in ocr_segments
        if isinstance(seg.metadata.get("ocr_confidence"), (int, float))
    ]
    summary: Dict[str, Any] = {"ocr_page_count": len(ocr_segments)}
    if engines:
        summary["ocr_engine"] = engines[0]
    if confidences:
        summary["ocr_confidence"] = round(sum(confidences) / len(confidences), 4)
    return summary


def _should_reparse_document(
    doc_row: Dict[str, Any],
    reparse_mode: str,
    *,
    has_ocr_chunks: bool = False,
) -> bool:
    """Decide whether ``_handle_reindex_kb`` must re-download and re-parse a document."""
    mode = (reparse_mode or "none").strip().lower()
    if mode == "all":
        return True
    if mode != "ocr_only":
        return False

    ext = Path(str(doc_row.get("filename") or "")).suffix.lower()
    if ext in _IMAGE_EXTENSIONS:
        return True
    if ext != ".pdf":
        return False

    meta = doc_row.get("metadata") or {}
    existing_engine = str(meta.get("ocr_engine") or "").strip().lower()
    ocr_page_count = int(meta.get("ocr_page_count") or 0)
    if has_ocr_chunks or ocr_page_count > 0:
        return True
    if not existing_engine or existing_engine == "tesseract":
        return True
    return False


def _invoke_parser(
    parser: Any,
    file_bytes: bytes,
    filename: str,
    *,
    document_id: str,
    workspace_id: str,
    kb_id: str,
    mime_type: Optional[str],
    max_ocr_pages: Optional[int] = None,
) -> NormalizedDocument:
    """Call ``parser.parse`` passing ``max_ocr_pages`` when supported by the adapter."""
    kwargs: Dict[str, Any] = {
        "document_id": document_id,
        "workspace_id": workspace_id,
        "kb_id": kb_id,
        "mime_type": mime_type,
    }
    if max_ocr_pages is not None:
        try:
            sig = inspect.signature(parser.parse)
            if "max_ocr_pages" in sig.parameters:
                kwargs["max_ocr_pages"] = max_ocr_pages
        except (TypeError, ValueError):
            pass
    return parser.parse(file_bytes, filename, **kwargs)


class PermanentIngestionError(RuntimeError):
    """Error that should NOT be retried (e.g. unreadable/empty file or unsupported format)."""


def _sanitize_error_message(exc: Exception) -> str:
    msg = str(exc).strip() or exc.__class__.__name__
    # Never leak bearer keys or long stack traces into user-visible DB fields
    if len(msg) > 500:
        msg = msg[:497] + "..."
    return msg


class SupabaseStorageDownloader:
    """Downloads private documents from Supabase Storage using the Service Role key."""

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

    async def download(self, storage_path: str) -> bytes:
        if not self._service_key:
            raise RuntimeError(
                "SUPABASE_SERVICE_ROLE_KEY is required to download from the private documents bucket."
            )
        clean_path = storage_path.lstrip("/")
        encoded_path = "/".join(quote(seg, safe="") for seg in clean_path.split("/"))
        url = f"{self._base_url}/storage/v1/object/authenticated/{self._bucket}/{encoded_path}"
        headers = {
            "Authorization": f"Bearer {self._service_key}",
            "apikey": self._service_key,
        }
        last_resp: Optional[httpx.Response] = None
        for attempt in range(3):
            try:
                resp = await self._http.get(url, headers=headers)
            except (httpx.ConnectError, httpx.RemoteProtocolError):
                if attempt < 2:
                    await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                    continue
                raise

            last_resp = resp
            if resp.status_code == 404:
                raise PermanentIngestionError(
                    f"Document object '{storage_path}' was not found in private storage."
                )
            if resp.status_code in _STORAGE_TRANSIENT_STATUSES and attempt < 2:
                await asyncio.sleep(0.35 * (2**attempt) + random.uniform(0.0, 0.15))
                continue
            resp.raise_for_status()
            return resp.content

        assert last_resp is not None
        last_resp.raise_for_status()
        return last_resp.content


class IngestionWorker:
    """Bounded in-process or standalone asyncio worker for ``public.ingestion_jobs``."""

    def __init__(
        self,
        *,
        vector_store: Optional[BaseVectorStore] = None,
        embedder: Optional[BaseEmbedder] = None,
        parser_registry: Optional[ParserRegistry] = None,
        chunker_registry: Optional[ChunkerRegistry] = None,
        embedding_registry: Optional[EmbeddingCatalogRegistry] = None,
        storage_downloader: Optional[StorageDownloader] = None,
        connection_pool: Optional[pg_pool.ThreadedConnectionPool] = None,
        max_concurrent: Optional[int] = None,
        lease_seconds: int = DEFAULT_LEASE_SECONDS,
        heartbeat_interval_seconds: float = DEFAULT_HEARTBEAT_INTERVAL_SECONDS,
        poll_interval_seconds: float = DEFAULT_POLL_INTERVAL_SECONDS,
        max_chunks_per_document: Optional[int] = None,
        max_ocr_pages: Optional[int] = None,
        max_chunks_ceiling: int = DEFAULT_MAX_CHUNKS_CEILING,
        max_ocr_pages_ceiling: int = DEFAULT_MAX_OCR_PAGES_CEILING,
        cpu_gate: Optional[LocalCpuInferenceGate] = None,
    ) -> None:
        self._pool = connection_pool
        self._vector_store: BaseVectorStore = vector_store or PgVectorStore(
            connection_pool=connection_pool
        )
        self._owns_embedder = embedder is None
        self._embedder: BaseEmbedder = embedder or EmbeddingRouter()
        self._parser_registry: ParserRegistry = (
            parser_registry or build_default_parser_registry()
        )
        self._chunker_registry: ChunkerRegistry = (
            chunker_registry or build_default_chunker_registry()
        )
        self._embedding_registry: EmbeddingCatalogRegistry = (
            embedding_registry
            or (
                EmbeddingCatalogRegistry(connection_pool=connection_pool)
                if connection_pool is not None
                else default_embedding_catalog_registry
            )
        )

        self._default_downloader: Optional[SupabaseStorageDownloader] = None
        if storage_downloader is not None:
            self._storage_downloader: StorageDownloader = storage_downloader
        else:
            self._default_downloader = SupabaseStorageDownloader()
            self._storage_downloader = self._default_downloader.download

        self._max_concurrent = max(
            1,
            max_concurrent
            if max_concurrent is not None
            else int(os.getenv("INGESTION_MAX_CONCURRENT", str(INGESTION_MAX_CONCURRENT))),
        )
        self._lease_seconds = max(10, int(lease_seconds))
        self._heartbeat_interval = max(1.0, float(heartbeat_interval_seconds))
        self._poll_interval = max(0.1, float(poll_interval_seconds))
        self._max_chunks_per_doc = max(
            1,
            max_chunks_per_document
            if max_chunks_per_document is not None
            else int(os.getenv("MAX_CHUNKS_PER_DOCUMENT", str(MAX_CHUNKS_PER_DOCUMENT))),
        )
        self._max_ocr_pages = max(
            0,
            max_ocr_pages
            if max_ocr_pages is not None
            else int(os.getenv("MAX_OCR_PAGES", str(MAX_OCR_PAGES))),
        )
        self._max_chunks_ceiling = max(self._max_chunks_per_doc, int(max_chunks_ceiling))
        self._max_ocr_pages_ceiling = max(self._max_ocr_pages, int(max_ocr_pages_ceiling))
        self._cpu_gate = cpu_gate or local_cpu_inference_gate

        self._slot_freed_event = asyncio.Event()
        self._slot_freed_event.set()
        self._stop_event = asyncio.Event()
        self._wakeup_event = asyncio.Event()
        self._loop_task: Optional[asyncio.Task[None]] = None
        self._active_tasks: set[asyncio.Task[None]] = set()
        self._started = False

    @property
    def is_running(self) -> bool:
        return self._started and self._loop_task is not None and not self._loop_task.done()

    @property
    def active_job_count(self) -> int:
        return len(self._active_tasks)

    @property
    def max_concurrent(self) -> int:
        return self._max_concurrent

    @property
    def default_max_chunks_per_document(self) -> int:
        return self._max_chunks_per_doc

    @property
    def default_max_ocr_pages(self) -> int:
        return self._max_ocr_pages

    def update_runtime_limits(
        self,
        *,
        max_concurrent: Optional[int] = None,
        default_max_chunks: Optional[int] = None,
        max_chunks_ceiling: Optional[int] = None,
        default_max_ocr_pages: Optional[int] = None,
        max_ocr_pages_ceiling: Optional[int] = None,
    ) -> None:
        """Hot-apply concurrency and default ingestion guardrails without restarting."""
        if max_concurrent is not None:
            self._max_concurrent = max(1, min(8, int(max_concurrent)))
            if len(self._active_tasks) < self._max_concurrent:
                self._slot_freed_event.set()
            self._wakeup_event.set()
        if max_chunks_ceiling is not None:
            self._max_chunks_ceiling = max(1, int(max_chunks_ceiling))
        if default_max_chunks is not None:
            self._max_chunks_per_doc = max(
                1, min(self._max_chunks_ceiling, int(default_max_chunks))
            )
        if max_ocr_pages_ceiling is not None:
            self._max_ocr_pages_ceiling = max(0, int(max_ocr_pages_ceiling))
        if default_max_ocr_pages is not None:
            self._max_ocr_pages = max(
                0, min(self._max_ocr_pages_ceiling, int(default_max_ocr_pages))
            )

    def _resolve_kb_guardrails(self, kb_row: Dict[str, Any]) -> tuple[int, int]:
        """Resolve per-KB max_chunks_per_document and max_ocr_pages clamped to platform ceilings."""
        ingestion_cfg = kb_row.get("ingestion_config")
        if not isinstance(ingestion_cfg, dict):
            ingestion_cfg = {}

        raw_chunks = ingestion_cfg.get("max_chunks_per_document")
        if raw_chunks is None:
            effective_chunks = self._max_chunks_per_doc
        else:
            effective_chunks = max(1, min(self._max_chunks_ceiling, int(raw_chunks)))

        raw_ocr = ingestion_cfg.get("max_ocr_pages")
        if raw_ocr is None:
            effective_ocr = self._max_ocr_pages
        else:
            effective_ocr = max(0, min(self._max_ocr_pages_ceiling, int(raw_ocr)))

        return effective_chunks, effective_ocr

    def nudge(self) -> None:
        """Immediately wake the polling loop (called after new job enqueue)."""
        self._wakeup_event.set()

    async def start(self) -> None:
        if self._started:
            return
        self._stop_event.clear()
        self._wakeup_event.clear()
        self._started = True
        self._loop_task = asyncio.create_task(self._poll_loop(), name="ingestion-worker-loop")
        logger.info(
            "Started bounded IngestionWorker (max_concurrent=%d, lease=%ds)",
            self._max_concurrent,
            self._lease_seconds,
        )

    async def stop(self, *, drain_timeout: float = 15.0) -> None:
        if not self._started:
            return
        self._started = False
        self._stop_event.set()
        self._wakeup_event.set()

        if self._loop_task is not None:
            try:
                await asyncio.wait_for(self._loop_task, timeout=5.0)
            except asyncio.TimeoutError:
                self._loop_task.cancel()
                try:
                    await self._loop_task
                except asyncio.CancelledError:
                    pass
            self._loop_task = None

        if self._active_tasks:
            done, pending = await asyncio.wait(
                list(self._active_tasks), timeout=drain_timeout
            )
            for task in pending:
                task.cancel()
            if pending:
                await asyncio.gather(*pending, return_exceptions=True)
            self._active_tasks.clear()

        if self._default_downloader is not None:
            await self._default_downloader.aclose()
        if self._owns_embedder and isinstance(self._embedder, EmbeddingRouter):
            await self._embedder.aclose()
        logger.info("Stopped IngestionWorker cleanly.")

    async def _poll_loop(self) -> None:
        last_expired_sweep = 0.0
        while not self._stop_event.is_set():
            try:
                now = time.monotonic()
                if now - last_expired_sweep >= EXPIRED_SWEEP_INTERVAL_SECONDS:
                    await run_db(self._fail_exhausted_expired_jobs_sync)
                    last_expired_sweep = now

                # Wait until active task count is below the live max_concurrent bound.
                while len(self._active_tasks) >= self._max_concurrent and not self._stop_event.is_set():
                    self._slot_freed_event.clear()
                    try:
                        await asyncio.wait_for(
                            self._slot_freed_event.wait(), timeout=self._poll_interval
                        )
                    except asyncio.TimeoutError:
                        pass

                if self._stop_event.is_set():
                    break

                job = await run_db(self._claim_next_job_sync)
                if job is None:
                    self._wakeup_event.clear()
                    try:
                        await asyncio.wait_for(
                            self._wakeup_event.wait(), timeout=self._poll_interval
                        )
                    except asyncio.TimeoutError:
                        pass
                    continue

                task = asyncio.create_task(
                    self._run_claimed_job(job),
                    name=f"ingestion-job-{job['id']}",
                )
                self._active_tasks.add(task)
                task.add_done_callback(self._on_job_task_done)
            except asyncio.CancelledError:
                break
            except Exception as exc:
                logger.exception("IngestionWorker poll loop error: %s", exc)
                try:
                    await asyncio.wait_for(self._stop_event.wait(), timeout=self._poll_interval)
                except asyncio.TimeoutError:
                    pass

    def _on_job_task_done(self, task: asyncio.Task[None]) -> None:
        self._active_tasks.discard(task)
        if len(self._active_tasks) < self._max_concurrent:
            self._slot_freed_event.set()
        if not task.cancelled():
            exc = task.exception()
            if exc is not None:
                logger.error("Unhandled exception in ingestion job task: %s", exc)

    async def process_one_job(self) -> Optional[Dict[str, Any]]:
        """Claim and process a single queued/expired job synchronously (ideal for tests/CLI)."""
        await run_db(self._fail_exhausted_expired_jobs_sync)
        job = await run_db(self._claim_next_job_sync)
        if job is None:
            return None
        await self._execute_job(job)
        return await run_db(self.get_job_sync, str(job["id"]))

    async def _run_claimed_job(self, job: Dict[str, Any]) -> None:
        await self._execute_job(job)

    # PostgreSQL Queue Claiming, Heartbeat & Status Persistence

    def get_job_sync(self, job_id: str) -> Optional[Dict[str, Any]]:
        return get_ingestion_job_sync(job_id, connection_pool=self._pool)

    def _fail_exhausted_expired_jobs_sync(self) -> int:
        """Fail jobs whose lease expired after already exhausting ``max_attempts``."""
        select_sql = """
            UPDATE public.ingestion_jobs
            SET status = 'failed',
                locked_until = NULL,
                last_error = COALESCE(
                    last_error,
                    'Worker crashed or lease expired after maximum retry attempts.'
                ),
                updated_at = NOW()
            WHERE status = 'running'
              AND locked_until < NOW()
              AND attempts >= max_attempts
            RETURNING id, workspace_id, kb_id, document_id, job_type, payload, last_error
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(select_sql)
                expired = [dict(r) for r in cur.fetchall()]
                for job in expired:
                    err = str(job.get("last_error") or "Ingestion failed after max attempts.")
                    if job["job_type"] == "ingest_document" and job.get("document_id"):
                        cur.execute(
                            """
                            UPDATE public.kb_documents
                            SET status = 'error',
                                error_message = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (err, str(job["document_id"])),
                        )
                    elif job["job_type"] == "reindex_kb":
                        target_ver = int((job.get("payload") or {}).get("target_version") or 0)
                        if target_ver >= 1:
                            cur.execute(
                                """
                                DELETE FROM public.document_chunks
                                WHERE workspace_id = %s::uuid
                                  AND kb_id = %s::uuid
                                  AND index_version = %s::int
                                """,
                                (str(job["workspace_id"]), str(job["kb_id"]), target_ver),
                            )
                        cur.execute(
                            """
                            UPDATE public.knowledge_bases
                            SET status = 'ready',
                                reindex_progress = 100,
                                last_reindex_error = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (err, str(job["kb_id"])),
                        )
            conn.commit()
        return len(expired)

    def _claim_next_job_sync(self) -> Optional[Dict[str, Any]]:
        sql = """
            WITH candidates AS (
                (
                    SELECT id, workspace_id, created_at
                    FROM public.ingestion_jobs
                    WHERE status = 'queued'
                      AND attempts < max_attempts
                    ORDER BY created_at ASC
                    LIMIT 32
                )
                UNION ALL
                (
                    SELECT id, workspace_id, created_at
                    FROM public.ingestion_jobs
                    WHERE status = 'running'
                      AND locked_until < NOW()
                      AND attempts < max_attempts
                    ORDER BY locked_until ASC, created_at ASC
                    LIMIT 16
                )
            ),
            running_counts AS (
                SELECT workspace_id, COUNT(*) AS active_count
                FROM public.ingestion_jobs
                WHERE status = 'running'
                  AND (locked_until IS NULL OR locked_until >= NOW())
                GROUP BY workspace_id
            ),
            next_job AS (
                SELECT j.id
                FROM public.ingestion_jobs j
                JOIN candidates c ON c.id = j.id
                LEFT JOIN running_counts rc ON rc.workspace_id = j.workspace_id
                ORDER BY COALESCE(rc.active_count, 0) ASC, j.created_at ASC
                FOR UPDATE OF j SKIP LOCKED
                LIMIT 1
            )
            UPDATE public.ingestion_jobs j
            SET status = 'running',
                attempts = j.attempts + 1,
                locked_until = NOW() + make_interval(secs => %s),
                updated_at = NOW()
            FROM next_job
            WHERE j.id = next_job.id
            RETURNING j.*
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(sql, (self._lease_seconds,))
                row = cur.fetchone()
            conn.commit()
        return dict(row) if row else None

    def _renew_lease_sync(self, job_id: str) -> None:
        sql = """
            UPDATE public.ingestion_jobs
            SET locked_until = NOW() + make_interval(secs => %s),
                updated_at = NOW()
            WHERE id = %s::uuid
              AND status = 'running'
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (self._lease_seconds, job_id))
            conn.commit()

    def _complete_job_sync(self, job_id: str) -> None:
        sql = """
            UPDATE public.ingestion_jobs
            SET status = 'completed',
                locked_until = NULL,
                last_error = NULL,
                updated_at = NOW()
            WHERE id = %s::uuid
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(sql, (job_id,))
            conn.commit()

    def _requeue_or_fail_job_sync(
        self,
        job: Dict[str, Any],
        error_message: str,
        *,
        permanent: bool = False,
    ) -> str:
        attempts = int(job.get("attempts") or 1)
        max_attempts = int(job.get("max_attempts") or 3)
        should_fail = permanent or attempts >= max_attempts

        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                if should_fail:
                    cur.execute(
                        """
                        UPDATE public.ingestion_jobs
                        SET status = 'failed',
                            locked_until = NULL,
                            last_error = %s,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (error_message, str(job["id"])),
                    )
                    if job["job_type"] == "ingest_document" and job.get("document_id"):
                        cur.execute(
                            """
                            UPDATE public.kb_documents
                            SET status = 'error',
                                error_message = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (error_message, str(job["document_id"])),
                        )
                    elif job["job_type"] == "reindex_kb":
                        target_ver = int((job.get("payload") or {}).get("target_version") or 0)
                        if target_ver >= 1:
                            cur.execute(
                                """
                                DELETE FROM public.document_chunks
                                WHERE workspace_id = %s::uuid
                                  AND kb_id = %s::uuid
                                  AND index_version = %s::int
                                """,
                                (str(job["workspace_id"]), str(job["kb_id"]), target_ver),
                            )
                        cur.execute(
                            """
                            UPDATE public.knowledge_bases
                            SET status = 'ready',
                                reindex_progress = 100,
                                last_reindex_error = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (error_message, str(job["kb_id"])),
                        )
                else:
                    cur.execute(
                        """
                        UPDATE public.ingestion_jobs
                        SET status = 'queued',
                            locked_until = NULL,
                            last_error = %s,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (error_message, str(job["id"])),
                    )
                    if job["job_type"] == "ingest_document" and job.get("document_id"):
                        cur.execute(
                            """
                            UPDATE public.kb_documents
                            SET status = 'queued',
                                progress = 0,
                                error_message = %s,
                                updated_at = NOW()
                            WHERE id = %s::uuid
                            """,
                            (f"Retrying ({attempts}/{max_attempts}): {error_message}", str(job["document_id"])),
                        )
            conn.commit()
        return "failed" if should_fail else "queued"

    async def _heartbeat_loop(self, job_id: str) -> None:
        while True:
            await asyncio.sleep(self._heartbeat_interval)
            try:
                await run_db(self._renew_lease_sync, job_id)
            except Exception as exc:
                logger.warning("Failed to renew lease for job %s: %s", job_id, exc)

    # Job Dispatch & Execution

    async def _execute_job(self, job: Dict[str, Any]) -> None:
        job_id = str(job["id"])
        heartbeat = asyncio.create_task(self._heartbeat_loop(job_id))
        try:
            job_type = str(job.get("job_type") or "")
            if job_type == "ingest_document":
                await self._handle_ingest_document(job)
            elif job_type == "reindex_kb":
                await self._handle_reindex_kb(job)
            else:
                raise PermanentIngestionError(f"Unsupported ingestion job_type '{job_type}'.")
            await run_db(self._complete_job_sync, job_id)
        except PermanentIngestionError as exc:
            sanitized = _sanitize_error_message(exc)
            logger.warning("Job %s permanently failed: %s", job_id, sanitized)
            await run_db(self._requeue_or_fail_job_sync, job, sanitized, permanent=True)
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            sanitized = _sanitize_error_message(exc)
            logger.exception("Job %s failed on attempt %s: %s", job_id, job.get("attempts"), sanitized)
            await run_db(self._requeue_or_fail_job_sync, job, sanitized, permanent=False)
        finally:
            heartbeat.cancel()
            try:
                await heartbeat
            except asyncio.CancelledError:
                pass

    # Helper: Resolve Embedding Spec + Decrypted Connection Credentials

    def _load_embedding_context_sync(
        self,
        *,
        workspace_id: str,
        embedding_model_id: str,
        embedding_dim: int,
        embedding_connection_id: Optional[str],
    ) -> Dict[str, Any]:
        spec = self._embedding_registry.get_spec_sync(embedding_model_id)
        api_key: Optional[str] = None
        base_url: Optional[str] = None
        auth_header_name = "Authorization"
        auth_header_prefix = "Bearer "
        custom_headers: Dict[str, str] = {}

        conn_row: Optional[Dict[str, Any]] = None
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                if embedding_connection_id:
                    cur.execute(
                        """
                        SELECT *
                        FROM public.llm_connections
                        WHERE id = %s::uuid
                          AND workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (embedding_connection_id, workspace_id),
                    )
                    row = cur.fetchone()
                    if row:
                        conn_row = dict(row)
                elif spec.deployment_type == "cloud_api":
                    # Auto-resolve workspace's saved credential for this provider if present
                    cur.execute(
                        """
                        SELECT *
                        FROM public.llm_connections
                        WHERE workspace_id = %s::uuid
                          AND provider = %s
                          AND encrypted_api_key IS NOT NULL
                        ORDER BY (purpose = 'embedding') DESC, is_default DESC, created_at ASC
                        LIMIT 1
                        """,
                        (workspace_id, spec.provider),
                    )
                    row = cur.fetchone()
                    if row:
                        conn_row = dict(row)
            conn.commit()

        if conn_row is not None:
            if conn_row.get("encrypted_api_key"):
                api_key = decrypt_secret(str(conn_row["encrypted_api_key"]), workspace_id)
            if conn_row.get("base_url"):
                base_url = str(conn_row["base_url"])
            if conn_row.get("auth_header_name"):
                auth_header_name = str(conn_row["auth_header_name"])
            if conn_row.get("auth_header_prefix") is not None:
                auth_header_prefix = str(conn_row["auth_header_prefix"])
            if isinstance(conn_row.get("custom_headers"), dict):
                custom_headers = {
                    str(k): str(v) for k, v in conn_row["custom_headers"].items()
                }
            if spec.deployment_type == "custom_api":
                spec = build_custom_embedding_spec(
                    catalog_id=spec.id,
                    provider=str(conn_row.get("provider") or spec.provider),
                    model_name=str(conn_row.get("model_id") or spec.model_name),
                    dimensions=int(conn_row.get("embedding_dim") or embedding_dim),
                    max_tokens=spec.max_tokens,
                )

        return {
            "spec": spec,
            "target_dim": int(embedding_dim),
            "api_key": api_key,
            "base_url": base_url,
            "auth_header_name": auth_header_name,
            "auth_header_prefix": auth_header_prefix,
            "custom_headers": custom_headers,
        }

    def _update_document_progress_sync(
        self,
        document_id: str,
        *,
        status: str,
        progress: int,
        error_message: Optional[str] = None,
    ) -> None:
        sql = """
            UPDATE public.kb_documents
            SET status = %s,
                progress = %s,
                error_message = %s,
                updated_at = NOW()
            WHERE id = %s::uuid
        """
        with get_db_connection(self._pool) as conn:
            with conn.cursor() as cur:
                cur.execute(
                    sql,
                    (status, max(0, min(100, int(progress))), error_message, document_id),
                )
            conn.commit()

    def _record_usage_event_sync(
        self,
        *,
        workspace_id: str,
        kb_id: str,
        provider: str,
        model_id: str,
        input_tokens: int,
        latency_ms: int,
    ) -> None:
        sql = """
            INSERT INTO public.usage_events (
                workspace_id,
                kb_id,
                event_type,
                provider,
                model_id,
                input_tokens,
                output_tokens,
                latency_ms
            )
            VALUES (%s::uuid, %s::uuid, 'ingest_embed', %s, %s, %s, 0, %s)
        """
        try:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        sql,
                        (
                            workspace_id,
                            kb_id,
                            provider,
                            model_id,
                            max(0, int(input_tokens)),
                            max(0, int(latency_ms)),
                        ),
                    )
                conn.commit()
        except Exception as exc:
            logger.warning("Failed to insert ingest_embed usage event: %s", exc)

    # Handler 1: ingest_document

    def _fetch_doc_and_kb_sync(
        self, workspace_id: str, kb_id: str, document_id: str
    ) -> tuple[Dict[str, Any], Dict[str, Any]]:
        with get_db_connection(self._pool) as conn:
            with conn.cursor(cursor_factory=RealDictCursor) as cur:
                cur.execute(
                    f"""
                    SELECT {_DOC_META_COLUMNS}
                    FROM public.kb_documents
                    WHERE id = %s::uuid
                      AND kb_id = %s::uuid
                      AND workspace_id = %s::uuid
                    LIMIT 1
                    """,
                    (document_id, kb_id, workspace_id),
                )
                doc_row = cur.fetchone()
                cur.execute(
                    """
                    SELECT *
                    FROM public.knowledge_bases
                    WHERE id = %s::uuid
                      AND workspace_id = %s::uuid
                    LIMIT 1
                    """,
                    (kb_id, workspace_id),
                )
                kb_row = cur.fetchone()
            conn.commit()

        if doc_row is None:
            raise PermanentIngestionError(f"Document '{document_id}' no longer exists.")
        if kb_row is None:
            raise PermanentIngestionError(f"Knowledge base '{kb_id}' no longer exists.")
        return dict(doc_row), dict(kb_row)

    async def _embed_chunks_in_batches(
        self,
        chunks: List[DocumentChunk],
        embed_ctx: Dict[str, Any],
        *,
        on_progress: Optional[Callable[[int, int], Awaitable[None]]] = None,
    ) -> List[DocumentChunk]:
        spec: EmbeddingModelSpec = embed_ctx["spec"]
        target_dim: int = embed_ctx["target_dim"]
        total = len(chunks)
        embedded: List[DocumentChunk] = []

        if spec.deployment_type == "local":
            batch_size = LOCAL_EMBED_BATCH_SIZE
        else:
            batch_size = PROVIDER_MAX_BATCH.get(spec.provider, EMBED_BATCH_SIZE)

        for start in range(0, total, batch_size):
            batch = chunks[start : start + batch_size]
            vectors = await self._embedder.embed(
                [c.content for c in batch],
                spec,
                mode="passage",
                target_dim=target_dim,
                api_key=embed_ctx["api_key"],
                base_url=embed_ctx["base_url"],
                auth_header_name=embed_ctx["auth_header_name"],
                auth_header_prefix=embed_ctx["auth_header_prefix"],
                custom_headers=embed_ctx["custom_headers"],
            )
            for chunk, vec in zip(batch, vectors):
                embedded.append(chunk.model_copy(update={"embedding": vec}))
            if on_progress is not None:
                await on_progress(len(embedded), total)

        return embedded

    async def _handle_ingest_document(self, job: Dict[str, Any]) -> None:
        started_at = time.monotonic()
        workspace_id = str(job["workspace_id"])
        kb_id = str(job["kb_id"])
        document_id = str(job.get("document_id") or (job.get("payload") or {}).get("document_id") or "")
        if not document_id:
            raise PermanentIngestionError("ingest_document job is missing document_id.")

        doc_row, kb_row = await run_db(
            self._fetch_doc_and_kb_sync, workspace_id, kb_id, document_id
        )

        filename = str(doc_row["filename"])
        storage_path = str(doc_row["storage_path"])
        mime_type = doc_row.get("mime_type")
        index_version = int(kb_row["active_index_version"])
        embedding_model_id = str(kb_row["embedding_model_id"])
        embedding_dim = int(kb_row["embedding_dim"])
        embedding_conn_id = (
            str(kb_row["embedding_connection_id"])
            if kb_row.get("embedding_connection_id")
            else None
        )
        chunk_size = int(kb_row["chunk_size"])
        chunk_overlap = int(kb_row["chunk_overlap"])
        chunking_strategy = str(kb_row.get("chunking_strategy") or "recursive")
        effective_max_chunks, effective_max_ocr_pages = self._resolve_kb_guardrails(kb_row)

        # Stage 1: Extracting
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="extracting",
            progress=10,
        )

        try:
            parser = self._parser_registry.get_for_filename(filename)
        except UnsupportedDocumentFormatError as exc:
            raise PermanentIngestionError(str(exc)) from exc

        file_bytes = await self._storage_downloader(storage_path)
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="extracting",
            progress=25,
        )

        async with self._cpu_gate.acquire(priority="low"):
            normalized: NormalizedDocument = await run_cpu(
                _invoke_parser,
                parser,
                file_bytes,
                filename,
                document_id=document_id,
                workspace_id=workspace_id,
                kb_id=kb_id,
                mime_type=mime_type,
                max_ocr_pages=effective_max_ocr_pages,
            )
        # Release raw download bytes immediately after parsing to reduce peak RSS
        file_bytes = b""

        warnings: List[str] = list(normalized.warnings)
        alnum_chars = sum(
            1 for _ in itertools.islice((ch for ch in normalized.full_text if ch.isalnum()), 5)
        )
        if alnum_chars < 5:
            warn_suffix = f" ({'; '.join(warnings)})" if warnings else ""
            raise PermanentIngestionError(
                f"No readable text could be extracted from '{filename}'{warn_suffix}."
            )

        # Stage 2: Chunking
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="chunking",
            progress=40,
        )

        embed_ctx = await run_db(
            self._load_embedding_context_sync,
            workspace_id=workspace_id,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
            embedding_connection_id=embedding_conn_id,
        )
        spec: EmbeddingModelSpec = embed_ctx["spec"]
        if chunk_size > spec.max_tokens:
            warnings.append(
                f"KB chunk_size ({chunk_size} tokens) exceeds embedding model max_tokens ({spec.max_tokens}); "
                "long chunks may be truncated by the embedder."
            )

        chunker = self._chunker_registry.get(chunking_strategy)
        chunks = await run_cpu(
            chunker.chunk,
            normalized,
            chunk_size,
            chunk_overlap,
            index_version=index_version,
            embedding_model_id=embedding_model_id,
            embedding_dim=embedding_dim,
        )

        if not chunks:
            raise PermanentIngestionError(
                f"Document '{filename}' produced zero indexable chunks."
            )

        # Hard chunk guardrail (honors per-KB ingestion_config clamped to platform ceiling)
        if len(chunks) > effective_max_chunks:
            original_count = len(chunks)
            chunks = chunks[:effective_max_chunks]
            warnings.append(
                f"Document produced {original_count:,} chunks and was capped at "
                f"MAX_CHUNKS_PER_DOCUMENT ({effective_max_chunks:,})."
            )

        # Merge user-supplied custom document metadata tags onto every chunk
        existing_doc_meta = dict(doc_row.get("metadata") or {})
        user_tags = {
            k: v for k, v in existing_doc_meta.items() if k not in _INTERNAL_DOC_META_KEYS
        }
        if user_tags:
            chunks = [
                c.model_copy(update={"metadata": {**user_tags, **c.metadata}})
                for c in chunks
            ]

        # Stage 3: Embedding
        await run_db(
            self._update_document_progress_sync,
            document_id,
            status="embedding",
            progress=60,
        )

        last_reported_pct = 60
        last_reported_at = time.monotonic()

        async def report_embed_progress(done_count: int, total_count: int) -> None:
            nonlocal last_reported_pct, last_reported_at
            pct = min(92, 60 + int((done_count / max(1, total_count)) * 30))
            now = time.monotonic()
            if (
                done_count < total_count
                and pct - last_reported_pct < 5
                and (now - last_reported_at) < 2.0
            ):
                return
            last_reported_pct = pct
            last_reported_at = now
            await run_db(
                self._update_document_progress_sync,
                document_id,
                status="embedding",
                progress=pct,
            )

        embed_start = time.monotonic()
        embedded_chunks = await self._embed_chunks_in_batches(
            chunks, embed_ctx, on_progress=report_embed_progress
        )
        embed_latency_ms = int((time.monotonic() - embed_start) * 1000)

        # Stage 4: Persist via BaseVectorStore (DIP) & finalize kb_documents
        await self._vector_store.delete_document_chunks(workspace_id, kb_id, document_id)
        await self._vector_store.upsert_chunks(embedded_chunks)

        total_tokens = sum(c.token_count for c in embedded_chunks)
        ocr_summary = _extract_ocr_summary(normalized)
        updated_meta = {
            **user_tags,
            "warnings": warnings,
            "segment_count": len(normalized.segments),
            "embedding_model_id": embedding_model_id,
            "embedding_dim": embedding_dim,
            "index_version": index_version,
            "chunking_strategy": chunking_strategy,
            **ocr_summary,
        }

        def finalize_doc_sync() -> None:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE public.kb_documents
                        SET status = 'ready',
                            progress = 100,
                            chunk_count = %s,
                            token_count = %s,
                            error_message = NULL,
                            extracted_text = %s,
                            metadata = %s::jsonb,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (
                            len(embedded_chunks),
                            total_tokens,
                            normalized.full_text,
                            json.dumps(updated_meta),
                            document_id,
                        ),
                    )
                conn.commit()

        await run_db(finalize_doc_sync)
        await run_db(
            self._record_usage_event_sync,
            workspace_id=workspace_id,
            kb_id=kb_id,
            provider=spec.provider,
            model_id=spec.model_name,
            input_tokens=total_tokens,
            latency_ms=embed_latency_ms,
        )

        total_ms = int((time.monotonic() - started_at) * 1000)
        logger.info(
            "Ingested document %s (%s): %d chunks, %d tokens, dim=%d in %dms",
            document_id,
            filename,
            len(embedded_chunks),
            total_tokens,
            embedding_dim,
            total_ms,
        )

    # Handler 2: reindex_kb (zero-downtime index_version swap)

    async def _handle_reindex_kb(self, job: Dict[str, Any]) -> None:
        workspace_id = str(job["workspace_id"])
        kb_id = str(job["kb_id"])
        payload = dict(job.get("payload") or {})

        def load_kb_and_docs_sync() -> tuple[Dict[str, Any], List[Dict[str, Any]]]:
            with get_db_connection(self._pool) as conn:
                with conn.cursor(cursor_factory=RealDictCursor) as cur:
                    cur.execute(
                        """
                        SELECT * FROM public.knowledge_bases
                        WHERE id = %s::uuid AND workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (kb_id, workspace_id),
                    )
                    kb = cur.fetchone()
                    cur.execute(
                        """
                        SELECT id, filename, mime_type, storage_path, metadata
                        FROM public.kb_documents
                        WHERE kb_id = %s::uuid
                          AND workspace_id = %s::uuid
                          AND status = 'ready'
                        ORDER BY created_at ASC
                        """,
                        (kb_id, workspace_id),
                    )
                    docs = [dict(r) for r in cur.fetchall()]
                conn.commit()
            if kb is None:
                raise PermanentIngestionError(f"Knowledge base '{kb_id}' not found.")
            return dict(kb), docs

        def load_doc_extracted_text_sync(target_doc_id: str) -> str:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT extracted_text
                        FROM public.kb_documents
                        WHERE id = %s::uuid
                          AND kb_id = %s::uuid
                          AND workspace_id = %s::uuid
                        LIMIT 1
                        """,
                        (target_doc_id, kb_id, workspace_id),
                    )
                    row = cur.fetchone()
                conn.commit()
            return str(row[0] or "").strip() if row else ""

        def load_ocr_doc_ids_sync() -> set[str]:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        SELECT DISTINCT document_id::text
                        FROM public.document_chunks
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                          AND (metadata->>'ocr_extracted') = 'true'
                        """,
                        (workspace_id, kb_id),
                    )
                    rows = cur.fetchall()
                conn.commit()
            return {str(r[0]) for r in rows if r and r[0]}

        kb_row, ready_docs = await run_db(load_kb_and_docs_sync)

        reparse_mode = str(payload.get("reparse") or "none").strip().lower()
        if reparse_mode not in _REPARSE_MODES:
            reparse_mode = "none"

        ocr_chunk_doc_ids: set[str] = (
            await run_db(load_ocr_doc_ids_sync) if reparse_mode == "ocr_only" else set()
        )
        effective_max_chunks, effective_max_ocr_pages = self._resolve_kb_guardrails(kb_row)

        target_version = int(payload.get("target_version") or (int(kb_row["active_index_version"]) + 1))
        new_model_id = str(payload.get("embedding_model_id") or kb_row["embedding_model_id"])
        new_dim = int(payload.get("embedding_dim") or kb_row["embedding_dim"])
        new_conn_id = (
            payload.get("embedding_connection_id")
            if "embedding_connection_id" in payload
            else kb_row.get("embedding_connection_id")
        )
        new_chunk_size = int(payload.get("chunk_size") or kb_row["chunk_size"])
        new_chunk_overlap = int(
            payload.get("chunk_overlap")
            if payload.get("chunk_overlap") is not None
            else kb_row["chunk_overlap"]
        )
        new_strategy = str(payload.get("chunking_strategy") or kb_row["chunking_strategy"])

        embed_ctx = await run_db(
            self._load_embedding_context_sync,
            workspace_id=workspace_id,
            embedding_model_id=new_model_id,
            embedding_dim=new_dim,
            embedding_connection_id=str(new_conn_id) if new_conn_id else None,
        )
        chunker = self._chunker_registry.get(new_strategy)

        # Clean up any partial chunks from an aborted previous attempt for this target_version
        await self._vector_store.delete_index_version(workspace_id, kb_id, target_version)

        # Each entry: (doc_id, chunk_count, token_count, new_extracted_text_or_none, meta_patch_json)
        doc_updates: List[tuple[str, int, int, Optional[str], str]] = []
        total_reindexed_tokens = 0
        reindex_started_at = time.monotonic()
        total_docs = len(ready_docs)
        last_reindex_pct = -1
        for idx, doc_row in enumerate(ready_docs):
            doc_id = str(doc_row["id"])
            filename = str(doc_row["filename"])
            must_reparse = _should_reparse_document(
                doc_row,
                reparse_mode,
                has_ocr_chunks=(doc_id in ocr_chunk_doc_ids),
            )
            extracted_text = (
                "" if must_reparse else await run_db(load_doc_extracted_text_sync, doc_id)
            )

            reparsed = False
            normalized: NormalizedDocument
            if extracted_text and not must_reparse:
                normalized = NormalizedDocument(
                    document_id=doc_id,
                    workspace_id=workspace_id,
                    kb_id=kb_id,
                    filename=filename,
                    mime_type=doc_row.get("mime_type"),
                    segments=[ExtractedSegment(text=extracted_text, metadata={})],
                    warnings=[],
                    full_text=extracted_text,
                )
            else:
                parser = self._parser_registry.get_for_filename(filename)
                raw = await self._storage_downloader(str(doc_row["storage_path"]))
                async with self._cpu_gate.acquire(priority="low"):
                    normalized = await run_cpu(
                        _invoke_parser,
                        parser,
                        raw,
                        filename,
                        document_id=doc_id,
                        workspace_id=workspace_id,
                        kb_id=kb_id,
                        mime_type=doc_row.get("mime_type"),
                        max_ocr_pages=effective_max_ocr_pages,
                    )
                raw = b""
                reparsed = True

            chunks = await run_cpu(
                chunker.chunk,
                normalized,
                new_chunk_size,
                new_chunk_overlap,
                index_version=target_version,
                embedding_model_id=new_model_id,
                embedding_dim=new_dim,
            )
            doc_warnings = list(normalized.warnings)
            if len(chunks) > effective_max_chunks:
                original_count = len(chunks)
                chunks = chunks[:effective_max_chunks]
                doc_warnings.append(
                    f"Document produced {original_count:,} chunks and was capped at "
                    f"MAX_CHUNKS_PER_DOCUMENT ({effective_max_chunks:,})."
                )

            existing_doc_meta = dict(doc_row.get("metadata") or {})
            user_tags = {
                k: v for k, v in existing_doc_meta.items() if k not in _INTERNAL_DOC_META_KEYS
            }
            if user_tags:
                chunks = [
                    c.model_copy(update={"metadata": {**user_tags, **c.metadata}})
                    for c in chunks
                ]

            meta_patch: Dict[str, Any] = {
                "embedding_model_id": new_model_id,
                "embedding_dim": new_dim,
                "index_version": target_version,
                "chunking_strategy": new_strategy,
            }
            new_extracted: Optional[str] = None
            if reparsed:
                new_extracted = normalized.full_text
                meta_patch["warnings"] = doc_warnings
                meta_patch["segment_count"] = len(normalized.segments)
                meta_patch.update(_extract_ocr_summary(normalized))

            if chunks:
                embedded = await self._embed_chunks_in_batches(chunks, embed_ctx)
                await self._vector_store.upsert_chunks(embedded)
                doc_tokens = sum(c.token_count for c in embedded)
                total_reindexed_tokens += doc_tokens
                doc_updates.append(
                    (doc_id, len(embedded), doc_tokens, new_extracted, json.dumps(meta_patch))
                )
            else:
                doc_updates.append((doc_id, 0, 0, new_extracted, json.dumps(meta_patch)))

            progress = int(((idx + 1) / max(1, total_docs)) * 95)
            if idx == total_docs - 1 or progress - last_reindex_pct >= 5:
                last_reindex_pct = progress

                def update_reindex_progress(pct: int = progress) -> None:
                    with get_db_connection(self._pool) as conn:
                        with conn.cursor() as cur:
                            cur.execute(
                                """
                                UPDATE public.knowledge_bases
                                SET reindex_progress = %s,
                                    updated_at = NOW()
                                WHERE id = %s::uuid
                                """,
                                (pct, kb_id),
                            )
                        conn.commit()

                await run_db(update_reindex_progress)

        # Atomic version swap + cleanup of older versions
        def swap_version_sync() -> None:
            with get_db_connection(self._pool) as conn:
                with conn.cursor() as cur:
                    cur.execute(
                        """
                        UPDATE public.knowledge_bases
                        SET active_index_version = %s,
                            embedding_model_id = %s,
                            embedding_dim = %s,
                            embedding_connection_id = %s::uuid,
                            chunk_size = %s,
                            chunk_overlap = %s,
                            chunking_strategy = %s,
                            status = 'ready',
                            reindex_progress = 100,
                            last_reindex_error = NULL,
                            updated_at = NOW()
                        WHERE id = %s::uuid
                        """,
                        (
                            target_version,
                            new_model_id,
                            new_dim,
                            str(new_conn_id) if new_conn_id else None,
                            new_chunk_size,
                            new_chunk_overlap,
                            new_strategy,
                            kb_id,
                        ),
                    )
                    if doc_updates:
                        execute_values(
                            cur,
                            """
                            UPDATE public.kb_documents AS d
                            SET chunk_count = v.c_count,
                                token_count = v.t_count,
                                extracted_text = COALESCE(v.new_extracted_text, d.extracted_text),
                                metadata = COALESCE(d.metadata, '{}'::jsonb) || v.meta_patch::jsonb,
                                updated_at = NOW()
                            FROM (VALUES %s) AS v(doc_id, c_count, t_count, new_extracted_text, meta_patch)
                            WHERE d.id = v.doc_id::uuid
                            """,
                            doc_updates,
                            template="(%s::uuid, %s::int, %s::int, %s::text, %s::text)",
                            page_size=250,
                        )
                    cur.execute(
                        """
                        DELETE FROM public.document_chunks
                        WHERE workspace_id = %s::uuid
                          AND kb_id = %s::uuid
                          AND index_version < %s::int
                        """,
                        (workspace_id, kb_id, target_version),
                    )
                conn.commit()

        await run_db(swap_version_sync)
        if total_reindexed_tokens > 0:
            reindex_ms = int((time.monotonic() - reindex_started_at) * 1000)
            spec: EmbeddingModelSpec = embed_ctx["spec"]
            await run_db(
                self._record_usage_event_sync,
                workspace_id=workspace_id,
                kb_id=kb_id,
                provider=spec.provider,
                model_id=spec.model_name,
                input_tokens=total_reindexed_tokens,
                latency_ms=reindex_ms,
            )
        logger.info(
            "Re-indexed KB %s to index_version=%d (%s, %d-d, %d docs)",
            kb_id,
            target_version,
            new_model_id,
            new_dim,
            total_docs,
        )


async def _run_standalone_cli() -> None:
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
    )
    worker = IngestionWorker()
    stop_future: asyncio.Future[None] = asyncio.get_running_loop().create_future()

    def _signal_handler() -> None:
        if not stop_future.done():
            stop_future.set_result(None)

    loop = asyncio.get_running_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            loop.add_signal_handler(sig, _signal_handler)
        except NotImplementedError:
            pass

    await worker.start()
    try:
        await stop_future
    finally:
        await worker.stop()
        close_db_pool()


if __name__ == "__main__":
    asyncio.run(_run_standalone_cli())
