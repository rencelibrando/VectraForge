"""VectraForge RAG Service FastAPI entrypoint (~110 lines, thin Hexagonal composition root).

Wires shared ports, adapters, registries, composable pipelines, bounded ingestion worker,
internal-service authentication middleware, restricted CORS, and modular routers.
"""

from __future__ import annotations

import logging
import os
import sys
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from core.auth import InternalServiceAuthMiddleware
from core.config import ALLOWED_ORIGINS, ENABLE_INGESTION_WORKER
from core.db import close_db_pool
from routers import (
    chat_router,
    health_router,
    ingest_router,
    models_router,
    retrieve_router,
    streams_router,
)
from services.adapters.embeddings.router import EmbeddingRouter
from services.adapters.pgvector_store import PgVectorStore
from services.adapters.rerankers import build_default_reranker_registry
from services.ingestion_worker import IngestionWorker
from services.pipeline import build_chat_pipeline, build_retrieval_pipeline

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger("vectraforge.rag")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage shared ports, adapters, and bounded in-process ingestion worker lifecycle."""
    vector_store = PgVectorStore()
    embedder = EmbeddingRouter()
    reranker_registry = build_default_reranker_registry()

    app.state.vector_store = vector_store
    app.state.embedder = embedder
    app.state.reranker_registry = reranker_registry
    app.state.retrieval_pipeline = build_retrieval_pipeline()
    app.state.chat_pipeline = build_chat_pipeline()
    app.state.ingestion_worker = None

    worker_enabled = (
        os.getenv("ENABLE_INGESTION_WORKER", "true" if ENABLE_INGESTION_WORKER else "false")
        .strip()
        .lower()
        == "true"
    )
    if worker_enabled:
        worker = IngestionWorker(vector_store=vector_store, embedder=embedder)
        await worker.start()
        app.state.ingestion_worker = worker

    try:
        yield
    finally:
        logger.info("Shutting down VectraForge RAG service...")
        worker = getattr(app.state, "ingestion_worker", None)
        if worker is not None:
            try:
                await worker.stop()
            except Exception as exc:
                logger.warning("Error stopping ingestion worker: %s", exc)
            finally:
                app.state.ingestion_worker = None

        try:
            await embedder.aclose()
        except Exception as exc:
            logger.warning("Error closing embedding router: %s", exc)

        close_db_pool()


def create_app() -> FastAPI:
    """Construct and configure the FastAPI application instance."""
    application = FastAPI(title="VectraForge RAG Service API", lifespan=lifespan)

    application.add_middleware(InternalServiceAuthMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Content-Type",
            "X-Internal-Service-Key",
            "Last-Event-ID",
            "x-workspace-id",
            "x-kb-id",
            "x-user-id",
            "x-user-email",
            "x-user-name",
            "x-llm-connection-id",
            "x-api-key-id",
        ],
    )

    application.include_router(health_router)
    application.include_router(models_router)
    application.include_router(ingest_router)
    application.include_router(retrieve_router)
    application.include_router(chat_router)
    application.include_router(streams_router)
    return application


app = create_app()
