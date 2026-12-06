"""Composable Chain-of-Responsibility RAG pipeline package."""

from services.pipeline.base import (
    PipelineInputError,
    PipelineRuntime,
    PipelineStage,
    RagPipeline,
)
from services.pipeline.context_expand import ContextExpandAndDiversifyStage
from services.pipeline.federated import FederatedRetrievalCoordinator, MAX_FEDERATED_KBS
from services.pipeline.pii import redact_pii
from services.pipeline.prompt_builder import build_citations, render_system_prompt
from services.pipeline.query_rewrite import QueryRewriteStage, SessionLoadStage
from services.pipeline.semantic_cache_stages import (
    SemanticCacheLookupStage,
    SemanticCacheStoreStage,
)
from services.pipeline.stages import (
    ContextBudgetAndPromptStage,
    HybridSearchStage,
    InputGuardrailStage,
    LlmStreamStage,
    NliGroundingStage,
    PiiRedactionStage,
    QueryEmbedStage,
    RerankStage,
    SimilarityFilterAndAbstentionStage,
    build_chat_pipeline,
    build_retrieval_pipeline,
)

__all__ = [
    "ContextBudgetAndPromptStage",
    "ContextExpandAndDiversifyStage",
    "FederatedRetrievalCoordinator",
    "HybridSearchStage",
    "InputGuardrailStage",
    "LlmStreamStage",
    "MAX_FEDERATED_KBS",
    "NliGroundingStage",
    "PiiRedactionStage",
    "PipelineInputError",
    "PipelineRuntime",
    "PipelineStage",
    "QueryEmbedStage",
    "QueryRewriteStage",
    "RagPipeline",
    "RerankStage",
    "SemanticCacheLookupStage",
    "SemanticCacheStoreStage",
    "SessionLoadStage",
    "SimilarityFilterAndAbstentionStage",
    "build_chat_pipeline",
    "build_citations",
    "build_retrieval_pipeline",
    "redact_pii",
    "render_system_prompt",
]
