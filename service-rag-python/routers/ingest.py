"""Thin FastAPI router for bounded ingestion worker nudges and job status polling."""

from __future__ import annotations

import uuid
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Header, HTTPException, Request
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from core.db import get_db_connection, run_db
from services.adapters.chunkers.content_hasher import compute_chunk_content_hash
from services.adapters.chunkers.tokenizer import count_tokens
from services.adapters.embeddings.router import EmbeddingRouter
from services.adapters.pgvector_store import format_pgvector_literal
from services.ingestion_worker import IngestionWorker, get_ingestion_job_sync
from services.pipeline import PipelineInputError
from services.rag_context_loader import load_rag_context

router = APIRouter(prefix="/jobs", tags=["ingest"])
ingest_ops_router = APIRouter(prefix="/ingest", tags=["ingest"])


class ReembedChunkRequest(BaseModel):
    """Input payload for internal POST /ingest/reembed-chunk."""

    model_config = ConfigDict(extra="forbid")

    workspace_id: str
    kb_id: str
    document_id: str
    chunk_id: str = Field(min_length=1)
    content: str = Field(min_length=1, max_length=65536)


class CancelJobsRequest(BaseModel):
    """Input payload for internal POST /jobs/cancel."""

    model_config = ConfigDict(extra="forbid")

    workspace_id: str
    kb_id: Optional[str] = None
    document_ids: List[str] = Field(default_factory=list, max_length=500)
    job_ids: List[str] = Field(default_factory=list, max_length=500)
    cancel_workspace: bool = False

    @field_validator("workspace_id", "kb_id")
    @classmethod
    def _validate_optional_uuid(cls, value: Optional[str]) -> Optional[str]:
        if value is None:
            return None
        cleaned = value.strip()
        try:
            uuid.UUID(cleaned)
        except ValueError as exc:
            raise ValueError("Invalid UUID value.") from exc
        return cleaned

    @field_validator("document_ids", "job_ids")
    @classmethod
    def _validate_uuid_list(cls, values: List[str]) -> List[str]:
        cleaned_list: List[str] = []
        for item in values:
            cleaned = str(item or "").strip()
            try:
                uuid.UUID(cleaned)
            except ValueError as exc:
                raise ValueError("Invalid UUID in cancellation list.") from exc
            cleaned_list.append(cleaned)
        return cleaned_list

    @model_validator(mode="after")
    def _require_target_scope(self) -> "CancelJobsRequest":
        if (
            not self.cancel_workspace
            and not self.kb_id
            and not self.document_ids
            and not self.job_ids
        ):
            raise ValueError(
                "Provide at least one of kb_id, document_ids, job_ids, or cancel_workspace=true."
            )
        return self


@router.post("/nudge")
async def nudge_ingestion_worker(request: Request) -> Dict[str, Any]:
    """Wake the bounded in-process ingestion worker immediately after job enqueue."""
    worker: Optional[IngestionWorker] = getattr(request.app.state, "ingestion_worker", None)
    if worker is not None and worker.is_running:
        worker.nudge()
        return {
            "nudged": True,
            "worker_running": True,
            "active_jobs": worker.active_job_count,
            "max_concurrent": worker.max_concurrent,
        }
    return {"nudged": False, "worker_running": False}


@router.post("/cancel")
async def cancel_ingestion_jobs(
    body: CancelJobsRequest,
    request: Request,
) -> Dict[str, Any]:
    """Cooperatively cancel matching active ingestion or re-index jobs in Python."""
    worker: Optional[IngestionWorker] = getattr(request.app.state, "ingestion_worker", None)
    if worker is None or not worker.is_running:
        return {
            "cancelled": 0,
            "cancelled_job_ids": [],
            "worker_running": False,
        }

    cancelled_ids = worker.cancel_jobs(
        workspace_id=body.workspace_id,
        kb_id=body.kb_id,
        document_ids=body.document_ids,
        job_ids=body.job_ids,
        cancel_workspace=body.cancel_workspace,
    )
    return {
        "cancelled": len(cancelled_ids),
        "cancelled_job_ids": cancelled_ids,
        "worker_running": True,
    }


@router.get("/{job_id}")
async def get_ingestion_job_status(
    job_id: str,
    request: Request,
    x_workspace_id: Optional[str] = Header(default=None, alias="x-workspace-id"),
) -> Dict[str, Any]:
    """Return durable PostgreSQL status for a specific ingestion or re-index job."""
    try:
        uuid.UUID(job_id)
    except ValueError as exc:
        raise HTTPException(status_code=400, detail="Invalid job_id UUID.") from exc

    worker: Optional[IngestionWorker] = getattr(request.app.state, "ingestion_worker", None)
    if worker is not None:
        row = await run_db(worker.get_job_sync, job_id)
    else:
        row = await run_db(get_ingestion_job_sync, job_id)
    if row is None:
        raise HTTPException(status_code=404, detail="Ingestion job not found.")

    if x_workspace_id and x_workspace_id.strip() and str(row["workspace_id"]) != x_workspace_id.strip():
        raise HTTPException(status_code=404, detail="Ingestion job not found.")

    return {
        "id": str(row["id"]),
        "workspace_id": str(row["workspace_id"]),
        "kb_id": str(row["kb_id"]),
        "document_id": str(row["document_id"]) if row.get("document_id") else None,
        "job_type": row["job_type"],
        "status": row["status"],
        "attempts": int(row["attempts"]),
        "max_attempts": int(row["max_attempts"]),
        "last_error": row.get("last_error"),
        "created_at": row["created_at"].isoformat() if row.get("created_at") else None,
        "updated_at": row["updated_at"].isoformat() if row.get("updated_at") else None,
    }


def _fetch_target_chunk_sync(
    workspace_id: str, kb_id: str, document_id: str, chunk_id: str
) -> Optional[Dict[str, Any]]:
    with get_db_connection(None) as conn:
        with conn.cursor() as cur:
            cur.execute(
                """
                SELECT chunk_id, embedding_dim, embedding_model_id, chunk_role
                FROM public.document_chunks
                WHERE workspace_id = %s::uuid
                  AND kb_id = %s::uuid
                  AND document_id = %s::uuid
                  AND chunk_id = %s::text
                LIMIT 1
                """,
                (workspace_id, kb_id, document_id, chunk_id),
            )
            row = cur.fetchone()
        conn.commit()
    if row is None:
        return None
    return {
        "chunk_id": str(row[0]),
        "embedding_dim": int(row[1]),
        "embedding_model_id": str(row[2]),
        "chunk_role": str(row[3] or "standard"),
    }


def _persist_reembedded_chunk_sync(
    *,
    workspace_id: str,
    kb_id: str,
    document_id: str,
    chunk_id: str,
    content: str,
    content_hash: str,
    token_count: int,
    vector_literal: Optional[str],
) -> None:
    with get_db_connection(None) as conn:
        with conn.cursor() as cur:
            if vector_literal is not None:
                cur.execute(
                    """
                    UPDATE public.document_chunks
                    SET content = %s::text,
                        embed_content = NULL,
                        content_hash = %s::text,
                        token_count = %s::int,
                        embedding = %s::vector
                    WHERE workspace_id = %s::uuid
                      AND kb_id = %s::uuid
                      AND document_id = %s::uuid
                      AND chunk_id = %s::text
                    """,
                    (
                        content,
                        content_hash,
                        token_count,
                        vector_literal,
                        workspace_id,
                        kb_id,
                        document_id,
                        chunk_id,
                    ),
                )
            else:
                cur.execute(
                    """
                    UPDATE public.document_chunks
                    SET content = %s::text,
                        embed_content = NULL,
                        content_hash = %s::text,
                        token_count = %s::int
                    WHERE workspace_id = %s::uuid
                      AND kb_id = %s::uuid
                      AND document_id = %s::uuid
                      AND chunk_id = %s::text
                    """,
                    (
                        content,
                        content_hash,
                        token_count,
                        workspace_id,
                        kb_id,
                        document_id,
                        chunk_id,
                    ),
                )
            cur.execute(
                """
                DELETE FROM public.semantic_cache_entries
                WHERE workspace_id = %s::uuid AND kb_id = %s::uuid
                """,
                (workspace_id, kb_id),
            )
        conn.commit()


@ingest_ops_router.post("/reembed-chunk")
async def reembed_single_chunk(
    payload: ReembedChunkRequest,
    request: Request,
) -> Dict[str, Any]:
    """Recompute embedding and content_hash for a single manually edited chunk."""
    for field_name, val in (
        ("workspace_id", payload.workspace_id),
        ("kb_id", payload.kb_id),
        ("document_id", payload.document_id),
    ):
        try:
            uuid.UUID(val)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid {field_name} UUID.") from exc

    chunk_row = await run_db(
        _fetch_target_chunk_sync,
        payload.workspace_id,
        payload.kb_id,
        payload.document_id,
        payload.chunk_id,
    )
    if chunk_row is None:
        raise HTTPException(status_code=404, detail="Chunk not found in this document.")

    try:
        ctx = await load_rag_context(
            workspace_id=payload.workspace_id,
            kb_id=payload.kb_id,
            require_chat_llm=False,
            embedding_registry=getattr(request.app.state, "embedding_catalog", None),
        )
    except PipelineInputError as exc:
        raise HTTPException(
            status_code=exc.status_code,
            detail={"code": exc.code, "error": exc.message},
        ) from exc

    clean_text = payload.content.strip()
    target_dim = int(chunk_row["embedding_dim"])
    content_hash = compute_chunk_content_hash(clean_text, ctx.embedding_spec.id, target_dim)
    token_count = count_tokens(clean_text)

    vector_literal: Optional[str] = None
    if chunk_row["chunk_role"] != "parent":
        embedder = getattr(request.app.state, "embedder", None) or EmbeddingRouter()
        vectors = await embedder.embed(
            [clean_text],
            ctx.embedding_spec,
            mode="passage",
            target_dim=target_dim,
            api_key=ctx.embedding_api_key,
            base_url=ctx.embedding_base_url,
            auth_header_name=ctx.embedding_auth_header_name,
            auth_header_prefix=ctx.embedding_auth_header_prefix,
            custom_headers=ctx.embedding_custom_headers,
        )
        if not vectors:
            raise HTTPException(status_code=502, detail="Embedder returned no vector.")
        vector_literal = format_pgvector_literal(vectors[0], target_dim)

    await run_db(
        _persist_reembedded_chunk_sync,
        workspace_id=payload.workspace_id,
        kb_id=payload.kb_id,
        document_id=payload.document_id,
        chunk_id=payload.chunk_id,
        content=clean_text,
        content_hash=content_hash,
        token_count=token_count,
        vector_literal=vector_literal,
    )
    return {
        "updated": True,
        "chunk_id": payload.chunk_id,
        "content_hash": content_hash,
        "token_count": token_count,
    }
