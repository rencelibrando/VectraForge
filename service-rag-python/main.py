"""VectraForge RAG Service FastAPI entrypoint (thin Hexagonal composition root).

Wires shared ports, adapters, registries, shared SSRF-safe HTTP pool, CPU runtime
executors, composable pipelines, bounded ingestion worker, pure ASGI auth and
request correlation middleware, restricted CORS, and modular routers.
"""

from __future__ import annotations

import logging
import sys
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from core.auth import InternalServiceAuthMiddleware, RequestContextMiddleware
from core.config import (
    ALLOWED_ORIGINS,
    LLM_CONNECT_TIMEOUT_SECONDS,
    LLM_PROVIDER_TIMEOUT_SECONDS,
    LOG_LEVEL,
)
from core.db import close_db_pool
from core.runtime_executors import configure_cpu_runtime, shutdown_cpu_executor
from routers import (
    chat_router,
    health_router,
    ingest_ops_router,
    ingest_router,
    models_router,
    retrieve_router,
    streams_router,
)
from services.adapters.embeddings.registry import default_embedding_catalog_registry
from services.adapters.embeddings.router import EmbeddingRouter
from services.adapters.llm_providers.factory import default_llm_provider_factory
from services.adapters.pgvector_store import PgVectorStore
from services.adapters.rerankers import build_default_reranker_registry
from services.adapters.semantic_cache import PgSemanticCache
from services.embedding_compute_manager import EmbeddingComputeManager
from services.pipeline import build_chat_pipeline, build_retrieval_pipeline
from services.runtime_config import RuntimeConfigManager
from services.ssrf import DEFAULT_HTTP_LIMITS, create_ssrf_safe_async_client

_resolved_log_level = getattr(logging, LOG_LEVEL, logging.INFO)
logging.basicConfig(
    level=_resolved_log_level,
    format="%(asctime)s [%(levelname)s] [%(name)s] %(message)s",
    datefmt="%Y-%m-%d %H:%M:%S",
    handlers=[logging.StreamHandler(sys.stdout)],
)
logger = logging.getLogger("vectraforge.rag")


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Manage shared ports, HTTP pool, CPU runtime, and bounded ingestion worker lifecycle."""
    configure_cpu_runtime()

    shared_http_client = create_ssrf_safe_async_client(
        timeout=httpx.Timeout(
            connect=LLM_CONNECT_TIMEOUT_SECONDS,
            read=LLM_PROVIDER_TIMEOUT_SECONDS,
            write=30.0,
            pool=10.0,
        ),
        limits=DEFAULT_HTTP_LIMITS,
    )
    default_llm_provider_factory.set_default_http_client(shared_http_client)

    vector_store = PgVectorStore()
    semantic_cache = PgSemanticCache()
    embedding_compute_manager = EmbeddingComputeManager(
        http_client=shared_http_client,
        catalog_lookup_fn=default_embedding_catalog_registry.get_spec_sync,
    )
    embedder = EmbeddingRouter(
        http_client=shared_http_client,
        compute_manager=embedding_compute_manager,
    )
    reranker_registry = build_default_reranker_registry(http_client=shared_http_client)

    app.state.shared_http_client = shared_http_client
    app.state.embedding_catalog = default_embedding_catalog_registry
    app.state.embedding_compute_manager = embedding_compute_manager
    app.state.llm_factory = default_llm_provider_factory
    app.state.vector_store = vector_store
    app.state.semantic_cache = semantic_cache
    app.state.embedder = embedder
    app.state.reranker_registry = reranker_registry
    app.state.retrieval_pipeline = build_retrieval_pipeline()
    app.state.chat_pipeline = build_chat_pipeline()
    app.state.ingestion_worker = None

    runtime_config_manager = RuntimeConfigManager()
    app.state.runtime_config_manager = runtime_config_manager
    await runtime_config_manager.load_and_apply_startup(app)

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

        default_llm_provider_factory.set_default_http_client(None)
        try:
            if not shared_http_client.is_closed:
                await shared_http_client.aclose()
        except Exception as exc:
            logger.warning("Error closing shared HTTP client: %s", exc)

        shutdown_cpu_executor()
        close_db_pool()


def create_app() -> FastAPI:
    """Construct and configure the FastAPI application instance."""
    application = FastAPI(title="VectraForge RAG Service API", lifespan=lifespan)

    application.add_middleware(InternalServiceAuthMiddleware)
    application.add_middleware(RequestContextMiddleware)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=ALLOWED_ORIGINS,
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Content-Type",
            "X-Internal-Service-Key",
            "X-Request-Id",
            "Last-Event-ID",
            "x-workspace-id",
            "x-kb-id",
            "x-user-id",
            "x-user-email",
            "x-user-name",
            "x-llm-connection-id",
            "x-api-key-id",
            "x-cancel-on-disconnect",
        ],
    )

    application.include_router(health_router)
    application.include_router(models_router)
    application.include_router(ingest_router)
    application.include_router(ingest_ops_router)
    application.include_router(retrieve_router)
    application.include_router(chat_router)
    application.include_router(streams_router)
    return application


app = create_app()
