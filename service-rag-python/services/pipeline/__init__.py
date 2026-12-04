"""Composable Chain-of-Responsibility RAG pipeline package."""

from services.pipeline.base import (
    PipelineInputError,
    PipelineRuntime,
    PipelineStage,
    RagPipeline,
)
from services.pipeline.pii import redact_pii
from services.pipeline.prompt_builder import build_citations, render_system_prompt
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
    "HybridSearchStage",
    "InputGuardrailStage",
    "LlmStreamStage",
    "NliGroundingStage",
    "PiiRedactionStage",
    "PipelineInputError",
    "PipelineRuntime",
    "PipelineStage",
    "QueryEmbedStage",
    "RagPipeline",
    "RerankStage",
    "SimilarityFilterAndAbstentionStage",
    "build_chat_pipeline",
    "build_citations",
    "build_retrieval_pipeline",
    "redact_pii",
    "render_system_prompt",
]
