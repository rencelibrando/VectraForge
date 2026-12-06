"""FastAPI routers package for VectraForge RAG Service."""

from routers.chat import router as chat_router
from routers.health import router as health_router
from routers.ingest import ingest_ops_router
from routers.ingest import router as ingest_router
from routers.models import router as models_router
from routers.retrieve import router as retrieve_router
from routers.streams import router as streams_router

__all__ = [
    "chat_router",
    "health_router",
    "ingest_ops_router",
    "ingest_router",
    "models_router",
    "retrieve_router",
    "streams_router",
]
