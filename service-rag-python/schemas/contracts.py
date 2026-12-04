"""Strict Pydantic v2 internal contracts exchanged across RAG module boundaries.

Mirrored in TypeScript at ``frontend/types/rag-contracts.ts``.
"""

from __future__ import annotations

from typing import Annotated, Any, Dict, FrozenSet, List, Literal, Optional, Union
from pydantic import BaseModel, ConfigDict, Field, field_validator

SUPPORTED_EMBEDDING_DIMS: FrozenSet[int] = frozenset({384, 512, 768, 1024, 1536, 3072})


class OcrLine(BaseModel):
    """Single recognized text line emitted by a ``BaseOcrEngine`` adapter."""

    model_config = ConfigDict(extra="forbid")

    text: str
    confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    bbox: List[List[float]] = Field(
        default_factory=list,
        description="Four-point polygon coordinates [[x1, y1], [x2, y2], [x3, y3], [x4, y4]].",
    )


class OcrResult(BaseModel):
    """Canonical OCR output emitted by a ``BaseOcrEngine`` adapter."""

    model_config = ConfigDict(extra="forbid")

    text: str = ""
    lines: List[OcrLine] = Field(default_factory=list)
    mean_confidence: float = Field(default=0.0, ge=0.0, le=1.0)
    engine: str
    languages: List[str] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    latency_ms: int = Field(default=0, ge=0)


class ExtractedSegment(BaseModel):
    """Structured text unit emitted by a ``BaseDocumentParser`` adapter."""

    model_config = ConfigDict(extra="forbid")

    text: str
    metadata: Dict[str, Any] = Field(
        default_factory=dict,
        description="Standard keys: page_number, section_heading, sheet_name, slide_number, row_range.",
    )


class NormalizedDocument(BaseModel):
    """Canonical parser output consumed by ``BaseChunker`` strategies."""

    model_config = ConfigDict(extra="forbid")

    document_id: str
    workspace_id: str
    kb_id: str
    filename: str
    mime_type: Optional[str] = None
    segments: List[ExtractedSegment] = Field(default_factory=list)
    warnings: List[str] = Field(default_factory=list)
    full_text: str = ""


class DocumentChunk(BaseModel):
    """Token-budgeted chunk emitted by ``BaseChunker`` and persisted by ``BaseVectorStore``."""

    model_config = ConfigDict(extra="forbid")

    chunk_id: str
    workspace_id: str
    kb_id: str
    document_id: str
    index_version: int = Field(default=1, ge=1)
    chunk_index: int = Field(ge=0)
    content: str
    token_count: int = Field(default=0, ge=0)
    metadata: Dict[str, Any] = Field(default_factory=dict)
    embedding_model_id: str
    embedding_dim: int
    embedding: Optional[List[float]] = None

    @field_validator("embedding_dim")
    @classmethod
    def _validate_embedding_dim(cls, value: int) -> int:
        if value not in SUPPORTED_EMBEDDING_DIMS:
            raise ValueError(
                f"Unsupported embedding_dim {value}; expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}"
            )
        return value


class RetrievedChunk(BaseModel):
    """Search candidate emitted by ``BaseVectorStore`` and re-scored by ``BaseReranker``."""

    model_config = ConfigDict(extra="forbid")

    chunk_id: str
    document_id: str
    filename: str
    chunk_index: int = Field(ge=0)
    content: str
    metadata: Dict[str, Any] = Field(default_factory=dict)
    vector_similarity: float = 0.0
    fts_rank: float = 0.0
    rrf_score: float = 0.0
    rerank_score: Optional[float] = None


class ContextState(BaseModel):
    """Standardized pipeline state passed sequentially across Chain-of-Responsibility RAG stages."""

    model_config = ConfigDict(extra="forbid")

    workspace_id: str
    kb_id: str
    kb_name: str = ""
    company_name: str = ""
    index_version: int = Field(default=1, ge=1)
    embedding_model_id: str = ""
    embedding_dim: int = Field(default=768)
    embedding_connection_id: Optional[str] = None
    session_id: Optional[str] = None
    mode: Literal["chat", "retrieve"] = "chat"
    query: str
    sanitized_query: Optional[str] = None
    metadata_filter: Optional[Dict[str, Any]] = None
    system_prompt: str = ""
    retrieval_config: Dict[str, Any] = Field(default_factory=dict)
    prompt_config: Dict[str, Any] = Field(default_factory=dict)
    generation_config: Dict[str, Any] = Field(default_factory=dict)
    guardrail_config: Dict[str, Any] = Field(default_factory=dict)
    include_citations: bool = True
    abstained: bool = False
    abstention_reason: Optional[str] = None
    short_circuit_response: Optional[str] = None
    redacted_entities: List[str] = Field(default_factory=list)
    query_embedding: Optional[List[float]] = None
    candidates: List[RetrievedChunk] = Field(default_factory=list)
    selected_chunks: List[RetrievedChunk] = Field(default_factory=list)
    citations: List["CitationItem"] = Field(default_factory=list)
    history: List[Dict[str, str]] = Field(default_factory=list)
    assembled_messages: List[Dict[str, str]] = Field(default_factory=list)
    effective_max_tokens: Optional[int] = None
    generated_text: str = ""
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    provider: Optional[str] = None
    model_id: Optional[str] = None
    failover_used: bool = False
    grounding_score: Optional[float] = None
    grounding_status: Optional[Literal["grounded", "unverified", "abstained", "skipped"]] = None
    grounding_verdicts: List["ClaimVerdictItem"] = Field(default_factory=list)
    latency_ms: int = Field(default=0, ge=0)
    stage_timings_ms: Dict[str, int] = Field(default_factory=dict)


class StreamChunk(BaseModel):
    """Normalized incremental chunk yielded by ``BaseLLMProvider.stream_chat``."""

    model_config = ConfigDict(extra="forbid")

    text: str = ""
    finish_reason: Optional[str] = None
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)


class CitationItem(BaseModel):
    """Source citation item emitted in SSE ``citations`` events and JSON responses."""

    model_config = ConfigDict(extra="forbid")

    chunk_id: str
    document_id: str
    filename: str
    page_number: Optional[int] = None
    section_heading: Optional[str] = None
    similarity: float = 0.0
    excerpt: str = ""


class ClaimVerdictItem(BaseModel):
    """Single atomic claim evaluation returned by optional NLI grounding verification."""

    model_config = ConfigDict(extra="forbid")

    claim: str
    verdict: Literal["entailed", "neutral", "contradicted"]
    rationale: str = ""


class RagAnalytics(BaseModel):
    """Telemetry payload emitted at the end of a RAG completion."""

    model_config = ConfigDict(extra="forbid")

    latency_ms: int = Field(default=0, ge=0)
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    grounding_score: Optional[float] = None
    grounding_status: Optional[Literal["grounded", "unverified", "abstained", "skipped"]] = None
    grounding_verdicts: List[ClaimVerdictItem] = Field(default_factory=list)
    provider: Optional[str] = None
    model_id: Optional[str] = None
    reranker: Optional[str] = None
    failover_used: bool = False
    pii_redacted: bool = False
    abstained: bool = False
    abstention_reason: Optional[str] = None


class JobStreamEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["job"] = "job"
    job_id: str


class StatusStreamEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["status"] = "status"
    stage: str
    message: str


class CitationsStreamEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["citations"] = "citations"
    data: List[CitationItem] = Field(default_factory=list)


class TextStreamEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["text"] = "text"
    text: str


class AnalyticsStreamEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["rag_analytics"] = "rag_analytics"
    data: RagAnalytics


class ErrorStreamEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["error"] = "error"
    code: str
    message: str


class EndStreamEvent(BaseModel):
    model_config = ConfigDict(extra="forbid")
    type: Literal["end"] = "end"
    status: Literal["completed", "cancelled", "error"]


RagStreamEvent = Annotated[
    Union[
        JobStreamEvent,
        StatusStreamEvent,
        CitationsStreamEvent,
        TextStreamEvent,
        AnalyticsStreamEvent,
        ErrorStreamEvent,
        EndStreamEvent,
    ],
    Field(discriminator="type"),
]


class EmbeddingModelSpec(BaseModel):
    """Descriptor for an embedding model from the catalog or a custom connection."""

    model_config = ConfigDict(extra="forbid")

    id: str
    provider: str
    model_name: str
    dimensions: int
    deployment_type: Literal["local", "cloud_api", "custom_api"]
    max_tokens: int = Field(default=512, ge=1)
    query_prefix: str = ""
    passage_prefix: str = ""
    supports_matryoshka: bool = False
    matryoshka_dims: List[int] = Field(default_factory=list)
    requires_remote_code: bool = False

    @field_validator("dimensions")
    @classmethod
    def _validate_dimensions(cls, value: int) -> int:
        if value not in SUPPORTED_EMBEDDING_DIMS:
            raise ValueError(
                f"Unsupported dimensions {value}; expected one of {sorted(SUPPORTED_EMBEDDING_DIMS)}"
            )
        return value


class RuntimeConfigPatch(BaseModel):
    """Validated live patch payload for ``POST /system/runtime-config``."""

    model_config = ConfigDict(extra="forbid")

    reset_to_env_defaults: bool = False
    embedding_device: Optional[Literal["cpu", "auto", "cuda", "mps"]] = None
    allow_trust_remote_code_models: Optional[bool] = None
    hf_hub_offline: Optional[bool] = None
    transformers_offline: Optional[bool] = None
    enable_ingestion_worker: Optional[bool] = None
    ingestion_max_concurrent: Optional[int] = Field(default=None, ge=1, le=8)
    default_max_chunks_per_document: Optional[int] = Field(default=None, ge=1, le=100000)
    max_chunks_per_document_ceiling: Optional[int] = Field(default=None, ge=100, le=250000)
    default_max_ocr_pages: Optional[int] = Field(default=None, ge=0, le=500)
    max_ocr_pages_ceiling: Optional[int] = Field(default=None, ge=1, le=1000)
    max_local_gpu_concurrent: Optional[int] = Field(default=None, ge=1, le=32)
    max_queue_size: Optional[int] = Field(default=None, ge=1, le=500)
    queue_timeout_seconds: Optional[int] = Field(default=None, ge=10, le=600)


class RuntimeConfigState(BaseModel):
    """Live effective Python runtime settings alongside env defaults and hardware telemetry."""

    model_config = ConfigDict(extra="forbid")

    embedding_device: Literal["cpu", "auto", "cuda", "mps"]
    resolved_embedding_device: str
    cuda_available: bool
    allow_trust_remote_code_models: bool
    hf_hub_offline: bool
    transformers_offline: bool
    enable_ingestion_worker: bool
    ingestion_worker_running: bool
    active_ingestion_jobs: int = Field(default=0, ge=0)
    ingestion_max_concurrent: int = Field(ge=1, le=8)
    default_max_chunks_per_document: int = Field(ge=1)
    max_chunks_per_document_ceiling: int = Field(ge=100)
    default_max_ocr_pages: int = Field(ge=0)
    max_ocr_pages_ceiling: int = Field(ge=1)
    max_local_gpu_concurrent: int = Field(ge=1)
    max_queue_size: int = Field(ge=1)
    queue_timeout_seconds: int = Field(ge=10)
    env_defaults: Dict[str, Any] = Field(default_factory=dict)
    applied_overrides: Dict[str, Any] = Field(default_factory=dict)


ContextState.model_rebuild()
