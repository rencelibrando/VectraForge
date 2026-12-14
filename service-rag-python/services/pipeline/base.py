"""Chain-of-Responsibility base abstractions for the composable RAG pipeline."""

from __future__ import annotations

import logging
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any, Awaitable, Callable, Dict, List, Optional, Sequence, Tuple

from core.queue_manager import QueryQueueManager
from core.runtime_executors import request_id_var
from schemas.contracts import ContextState, EmbeddingModelSpec, RagStreamEvent
from services.ports.embedder import BaseEmbedder
from services.ports.llm import BaseLLMProvider
from services.ports.reranker import RerankerRegistry
from services.ports.semantic_cache import BaseSemanticCache
from services.ports.vector_store import BaseVectorStore

logger = logging.getLogger("vectraforge.rag.pipeline")

StreamEventEmitter = Callable[[RagStreamEvent], Awaitable[None]]
MemoryLoader = Callable[[str, str, Optional[str], int, Optional[str]], Awaitable[List[Dict[str, str]]]]
SummaryLoader = Callable[[str, str, Optional[str], Optional[str]], Awaitable[Optional[str]]]
SessionContextLoader = Callable[
    [str, str, Optional[str], int, Optional[str]],
    Awaitable[Tuple[List[Dict[str, str]], Optional[str]]],
]


class PipelineInputError(ValueError):
    """Client input or configuration error raised inside a pipeline stage."""

    def __init__(self, code: str, message: str, status_code: int = 400) -> None:
        super().__init__(message)
        self.code = code
        self.message = message
        self.status_code = status_code


@dataclass
class PipelineRuntime:
    """Injected Hexagonal ports and runtime dependencies shared across stages."""

    vector_store: BaseVectorStore
    embedder: BaseEmbedder
    reranker_registry: RerankerRegistry
    embedding_spec: EmbeddingModelSpec
    embedding_api_key: Optional[str] = None
    embedding_base_url: Optional[str] = None
    embedding_auth_header_name: str = "Authorization"
    embedding_auth_header_prefix: str = "Bearer "
    embedding_custom_headers: Dict[str, str] = field(default_factory=dict)
    reranker_api_key: Optional[str] = None
    reranker_model_id: Optional[str] = None
    reranker_base_url: Optional[str] = None
    semantic_cache: Optional[BaseSemanticCache] = None
    bypass_cache: bool = False
    acl_groups: Optional[List[str]] = None
    queried_kb_ids: Optional[List[str]] = None
    profiles: List[Dict[str, Any]] = field(default_factory=list)
    rewrite_llm: Optional[BaseLLMProvider] = None
    primary_llm: Optional[BaseLLMProvider] = None
    fallback_llm: Optional[BaseLLMProvider] = None
    active_llm: Optional[BaseLLMProvider] = None
    queue_manager: Optional[QueryQueueManager] = None
    memory_loader: Optional[MemoryLoader] = None
    summary_loader: Optional[SummaryLoader] = None
    session_context_loader: Optional[SessionContextLoader] = None
    emit: Optional[StreamEventEmitter] = None
    user_id: str = "anon"
    user_name: str = ""
    user_email: str = ""
    client_history: List[Dict[str, str]] = field(default_factory=list)
    buffered_text_pending: bool = False


class PipelineStage(ABC):
    """Single composable stage transforming a ContextState object."""

    name: str = "stage"

    @abstractmethod
    async def run(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        """Execute this stage and return the updated ContextState."""
        ...


class RagPipeline:
    """Ordered Chain-of-Responsibility executor over ContextState."""

    def __init__(self, stages: Sequence[PipelineStage]) -> None:
        self._stages: List[PipelineStage] = list(stages)

    @property
    def stage_names(self) -> List[str]:
        return [stage.name for stage in self._stages]

    def with_stage_before(self, target_name: str, stage: PipelineStage) -> "RagPipeline":
        updated = list(self._stages)
        for idx, existing in enumerate(updated):
            if existing.name == target_name:
                updated.insert(idx, stage)
                return RagPipeline(updated)
        updated.append(stage)
        return RagPipeline(updated)

    def with_stage_after(self, target_name: str, stage: PipelineStage) -> "RagPipeline":
        updated = list(self._stages)
        for idx, existing in enumerate(updated):
            if existing.name == target_name:
                updated.insert(idx + 1, stage)
                return RagPipeline(updated)
        updated.append(stage)
        return RagPipeline(updated)

    async def execute(self, state: ContextState, runtime: PipelineRuntime) -> ContextState:
        started_at = time.monotonic()
        current = state
        timings: Dict[str, int] = dict(state.stage_timings_ms)
        for stage in self._stages:
            stage_start = time.monotonic()
            current = await stage.run(current, runtime)
            stage_ms = max(0, int((time.monotonic() - stage_start) * 1000))
            timings.update(current.stage_timings_ms)
            timings[stage.name] = stage_ms
        if current.queue_wait_ms is not None:
            timings["queue_wait_ms"] = int(current.queue_wait_ms)
        if current.ttft_ms is not None:
            timings["ttft_ms"] = int(current.ttft_ms)
        elapsed_ms = max(0, int((time.monotonic() - started_at) * 1000))
        req_id = request_id_var.get()
        logger.info(
            "rag_pipeline mode=%s workspace=%s kb=%s latency_ms=%d cache_hit=%s stages=%s request_id=%s",
            current.mode,
            current.workspace_id,
            current.kb_id,
            elapsed_ms,
            current.cache_hit,
            timings,
            req_id or "-",
        )
        return current.model_copy(
            update={"latency_ms": elapsed_ms, "stage_timings_ms": timings}
        )
