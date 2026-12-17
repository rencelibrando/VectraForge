"""Strict Pydantic v2 internal contracts exchanged across RAG module boundaries.

Mirrored in TypeScript at ``frontend/types/rag-contracts.ts``.
"""

from __future__ import annotations

from typing import Annotated, Any, Dict, FrozenSet, List, Literal, Optional, Union
from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from schemas.regex_safety import (
    MAX_CUSTOM_PII_RULES,
    normalize_custom_pii_label,
    validate_safe_regex,
)

SUPPORTED_EMBEDDING_DIMS: FrozenSet[int] = frozenset({384, 512, 768, 1024, 1536, 3072})
TabularMode = Literal["markdown_table", "row_kv_records"]
OcrMode = Literal["scanned_only", "embedded_images", "force_all"]
LexicalQueryMode = Literal["websearch", "relaxed_or", "auto"]
ExactMatchPreset = Literal["legal_citations", "codes_and_ids"]
PiiEntityName = Literal["email", "phone", "credit_card", "ssn_id"]
ChunkingStrategy = Literal[
    "recursive",
    "heading",
    "sentence",
    "fixed_words",
    "hierarchical_context",
    "parent_child",
    "sentence_window",
    "semantic",
    "structure_aware",
    "proposition",
]
ChunkRole = Literal["standard", "parent", "child"]
ConnectionPurpose = Literal["chat", "embedding", "rerank"]
EmbeddingComputeProviderType = Literal[
    "huggingface_tei",
    "runpod_serverless",
    "modal_endpoint",
    "cloudflare_workers_ai",
    "openai_compatible",
    "vectraforge_worker",
    "custom_http",
]
EmbeddingComputeMode = Literal["local_only", "offload_all_local", "offload_selected"]
WorkspaceEmbeddingComputeMode = Literal[
    "inherit_platform", "local_only", "offload_all_local", "offload_selected"
]
EmbeddingComputeFallbackPolicy = Literal["fail_closed", "fallback_to_local"]
EmbeddingExecutionMode = Literal["local", "remote_compute"]


class DiscoveredModelInfo(BaseModel):
    """Metadata for a single model returned by live provider model discovery."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1, max_length=256)
    display_name: Optional[str] = None
    context_window_tokens: Optional[int] = Field(default=None, ge=1)
    owned_by: Optional[str] = None
    capabilities: List[str] = Field(default_factory=list)


class ModelDiscoveryRequest(BaseModel):
    """Validated payload for POST /models/discover."""

    model_config = ConfigDict(extra="forbid")

    connection_id: Optional[str] = None
    workspace_id: Optional[str] = None
    purpose: ConnectionPurpose = "chat"
    provider: Optional[str] = None
    base_url: Optional[str] = None
    api_key: Optional[str] = None
    auth_header_name: Optional[str] = None
    auth_header_prefix: Optional[str] = None
    custom_headers: Optional[Dict[str, str]] = None
    request_adapter: Optional[Dict[str, Any]] = None


class ModelDiscoveryResponse(BaseModel):
    """Standardized response returned by POST /models/discover."""

    model_config = ConfigDict(extra="forbid")

    ok: bool
    provider: str
    purpose: ConnectionPurpose
    discovery_supported: bool = True
    latency_ms: int = Field(ge=0)
    models: List[DiscoveredModelInfo] = Field(default_factory=list)
    total_count: int = Field(default=0, ge=0)
    error_code: Optional[str] = None
    error: Optional[str] = None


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
    metadata: Dict[str, Any] = Field(default_factory=dict)


class IngestCustomPiiRule(BaseModel):
    """Validated custom regex PII rule applied during ingestion preprocessing."""

    model_config = ConfigDict(extra="forbid")

    label: str
    pattern: str

    @field_validator("label")
    @classmethod
    def _validate_label(cls, value: str) -> str:
        return normalize_custom_pii_label(value)

    @field_validator("pattern")
    @classmethod
    def _validate_pattern(cls, value: str) -> str:
        validate_safe_regex(value)
        return value


class IngestPiiConfig(BaseModel):
    """Per-KB ingestion-time PII scrubbing policy applied before persistence."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    entities: List[PiiEntityName] = Field(
        default_factory=lambda: ["email", "phone", "credit_card", "ssn_id"]
    )
    custom_patterns: List[IngestCustomPiiRule] = Field(
        default_factory=list,
        max_length=MAX_CUSTOM_PII_RULES,
    )


class KbProcessingConfig(BaseModel):
    """Per-KB declarative document preprocessing, table, OCR, and chunk-quality config."""

    model_config = ConfigDict(extra="forbid")

    text_normalization: bool = True
    dehyphenate_pdf: bool = True
    strip_headers_footers: bool = False
    header_footer_min_page_ratio: float = Field(default=0.60, ge=0.30, le=1.0)
    strip_toc_lines: bool = False
    ingest_pii_redaction: IngestPiiConfig = Field(default_factory=IngestPiiConfig)
    extract_tables: bool = True
    tabular_mode: TabularMode = "markdown_table"
    ocr_mode: OcrMode = "scanned_only"
    skip_blank_pages: bool = True
    enrich_metadata: bool = True
    min_chunk_tokens: int = Field(default=15, ge=0, le=200)
    min_alnum_ratio: float = Field(default=0.25, ge=0.0, le=0.95)
    deduplicate_chunks: bool = True
    near_deduplicate_chunks: bool = False
    simhash_max_hamming_distance: int = Field(default=3, ge=0, le=12)


class ContextualEnrichmentConfig(BaseModel):
    """Optional Anthropic-style situated context prefix generated into ``embed_content``."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    llm_connection_id: Optional[str] = None
    max_chunks_to_enrich: int = Field(default=500, ge=1, le=2000)


class KbChunkingConfig(BaseModel):
    """Per-KB declarative tuning options for context-preserving chunking strategies."""

    model_config = ConfigDict(extra="forbid")

    parent_chunk_size: int = Field(default=1000, ge=300, le=4000)
    parent_chunk_overlap: int = Field(default=100, ge=0, le=1000)
    child_chunk_size: int = Field(default=200, ge=64, le=512)
    child_chunk_overlap: int = Field(default=32, ge=0, le=256)
    window_sentences_core: int = Field(default=2, ge=1, le=5)
    window_radius: int = Field(default=3, ge=1, le=8)
    semantic_breakpoint_percentile: int = Field(default=90, ge=70, le=98)
    semantic_min_chunk_tokens: int = Field(default=64, ge=16, le=512)
    proposition_llm_connection_id: Optional[str] = None
    proposition_batch_tokens: int = Field(default=800, ge=200, le=2000)
    contextual_enrichment: ContextualEnrichmentConfig = Field(
        default_factory=ContextualEnrichmentConfig
    )

    @model_validator(mode="after")
    def _validate_hierarchy_bounds(self) -> "KbChunkingConfig":
        if self.parent_chunk_overlap >= self.parent_chunk_size:
            raise ValueError(
                f"parent_chunk_overlap ({self.parent_chunk_overlap}) must be < parent_chunk_size ({self.parent_chunk_size})."
            )
        if self.child_chunk_overlap >= self.child_chunk_size:
            raise ValueError(
                f"child_chunk_overlap ({self.child_chunk_overlap}) must be < child_chunk_size ({self.child_chunk_size})."
            )
        if self.child_chunk_size >= self.parent_chunk_size:
            raise ValueError(
                f"child_chunk_size ({self.child_chunk_size}) must be < parent_chunk_size ({self.parent_chunk_size})."
            )
        return self


class DocumentQualityMetrics(BaseModel):
    """Deterministic processing and quality telemetry persisted on ``kb_documents``."""

    model_config = ConfigDict(extra="forbid")

    stripped_headers_footers_count: int = Field(default=0, ge=0)
    stripped_toc_lines_count: int = Field(default=0, ge=0)
    pii_redacted_entities: List[str] = Field(default_factory=list)
    pii_redacted_count: int = Field(default=0, ge=0)
    dropped_low_signal_chunks: int = Field(default=0, ge=0)
    deduplicated_chunks: int = Field(default=0, ge=0)
    near_deduplicated_chunks: int = Field(default=0, ge=0)
    tables_extracted: int = Field(default=0, ge=0)
    blank_pages_skipped: int = Field(default=0, ge=0)
    embedded_images_ocred: int = Field(default=0, ge=0)
    detected_language: Optional[str] = None
    fts_language: str = "simple"
    doc_title: Optional[str] = None
    keywords: List[str] = Field(default_factory=list)
    sections_count: int = Field(default=0, ge=0)
    reused_chunks: int = Field(default=0, ge=0)
    newly_embedded_chunks: int = Field(default=0, ge=0)
    parent_chunks_count: int = Field(default=0, ge=0)
    child_chunks_count: int = Field(default=0, ge=0)
    contextually_enriched_chunks: int = Field(default=0, ge=0)


class DocumentChunk(BaseModel):
    """Token-budgeted chunk emitted by ``BaseChunker`` and persisted by ``BaseVectorStore``."""

    model_config = ConfigDict(extra="forbid")

    chunk_id: str
    workspace_id: str
    kb_id: str
    document_id: str
    index_version: int = Field(default=1, ge=1)
    chunk_index: int = Field(ge=0)
    chunk_role: ChunkRole = "standard"
    parent_chunk_id: Optional[str] = None
    content: str
    embed_content: Optional[str] = None
    content_hash: Optional[str] = None
    token_count: int = Field(default=0, ge=0)
    metadata: Dict[str, Any] = Field(default_factory=dict)
    fts_language: str = "simple"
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


class QueryRewriteConfig(BaseModel):
    """Per-KB query rewriting and multi-query expansion settings."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    multi_query_count: int = Field(default=1, ge=1, le=3)
    llm_connection_id: Optional[str] = None


class SemanticCacheConfig(BaseModel):
    """Per-KB tenant-scoped semantic response cache configuration."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    similarity_threshold: float = Field(default=0.96, ge=0.90, le=0.999)
    ttl_seconds: int = Field(default=3600, ge=60, le=604800)
    cache_multi_turn: bool = False


class ContextExpandConfig(BaseModel):
    """Neighbor context expansion and MMR diversification configuration."""

    model_config = ConfigDict(extra="forbid")

    neighbor_window: Literal[0, 1, 2] = 0
    mmr_enabled: bool = False
    mmr_lambda: float = Field(default=0.7, ge=0.0, le=1.0)


_METADATA_KEY_PATTERN = r"^[a-zA-Z0-9_.\-]{1,64}$"
MAX_COMPANION_GRAPH_KEYS = 500
MAX_COMPANION_LINKS_PER_KEY = 20


class ExactMatchRule(BaseModel):
    """Validated custom regex rule for exact identifier extraction during retrieval."""

    model_config = ConfigDict(extra="forbid")

    label: str
    pattern: str

    @field_validator("label")
    @classmethod
    def _validate_label(cls, value: str) -> str:
        return normalize_custom_pii_label(value)

    @field_validator("pattern")
    @classmethod
    def _validate_pattern(cls, value: str) -> str:
        validate_safe_regex(value)
        return value


class ExactMatchConfig(BaseModel):
    """Per-KB configuration for exact identifier, number, and citation lookup."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    weight: float = Field(default=2.5, ge=0.0, le=5.0)
    presets: List[ExactMatchPreset] = Field(
        default_factory=lambda: ["legal_citations", "codes_and_ids"]
    )
    metadata_keys: List[str] = Field(
        default_factory=lambda: [
            "identifier",
            "article_id",
            "article_number",
            "gr_number",
            "case_uid",
            "code",
        ],
        max_length=16,
    )
    custom_patterns: List[ExactMatchRule] = Field(
        default_factory=list,
        max_length=MAX_CUSTOM_PII_RULES,
    )
    max_terms: int = Field(default=12, ge=1, le=30)

    @field_validator("metadata_keys")
    @classmethod
    def _validate_metadata_keys(cls, value: List[str]) -> List[str]:
        import re

        key_re = re.compile(_METADATA_KEY_PATTERN)
        cleaned: List[str] = []
        seen = set()
        for raw in value:
            key = str(raw or "").strip()
            if not key or not key_re.match(key):
                raise ValueError(f"Invalid exact_match metadata key '{raw}'.")
            if key not in seen:
                seen.add(key)
                cleaned.append(key)
        return cleaned


class CompanionGraphConfig(BaseModel):
    """Declarative cross-reference companion graph expanded after primary retrieval."""

    model_config = ConfigDict(extra="forbid")

    enabled: bool = False
    id_metadata_keys: List[str] = Field(
        default_factory=lambda: ["identifier", "article_id", "code"],
        max_length=8,
    )
    link_metadata_key: str = Field(
        default="related_ids",
        pattern=_METADATA_KEY_PATTERN,
    )
    edges: Dict[str, List[str]] = Field(default_factory=dict)
    seed_top_n: int = Field(default=4, ge=1, le=8)
    max_companions: int = Field(default=4, ge=1, le=12)

    @field_validator("id_metadata_keys")
    @classmethod
    def _validate_id_keys(cls, value: List[str]) -> List[str]:
        import re

        key_re = re.compile(_METADATA_KEY_PATTERN)
        cleaned: List[str] = []
        seen = set()
        for raw in value:
            key = str(raw or "").strip()
            if not key or not key_re.match(key):
                raise ValueError(f"Invalid companion_graph metadata key '{raw}'.")
            if key not in seen:
                seen.add(key)
                cleaned.append(key)
        return cleaned or ["identifier"]

    @field_validator("edges")
    @classmethod
    def _validate_edges(cls, value: Dict[str, List[str]]) -> Dict[str, List[str]]:
        if len(value) > MAX_COMPANION_GRAPH_KEYS:
            raise ValueError(
                f"companion_graph.edges cannot exceed {MAX_COMPANION_GRAPH_KEYS} source keys."
            )
        cleaned: Dict[str, List[str]] = {}
        for raw_src, raw_targets in value.items():
            src = str(raw_src or "").strip()
            if not src or len(src) > 120:
                raise ValueError(f"Invalid companion_graph source identifier '{raw_src}'.")
            if not isinstance(raw_targets, list):
                raise ValueError(f"companion_graph.edges['{src}'] must be a list of strings.")
            if len(raw_targets) > MAX_COMPANION_LINKS_PER_KEY:
                raise ValueError(
                    f"companion_graph.edges['{src}'] cannot exceed {MAX_COMPANION_LINKS_PER_KEY} targets."
                )
            targets: List[str] = []
            seen = set()
            for raw_t in raw_targets:
                t = str(raw_t or "").strip()
                if not t or len(t) > 120:
                    raise ValueError(f"Invalid companion target identifier '{raw_t}'.")
                if t != src and t not in seen:
                    seen.add(t)
                    targets.append(t)
            if targets:
                cleaned[src] = targets
        return cleaned


MetadataFilterExpr = Dict[str, Any]


class RetrievalConfig(BaseModel):
    """Typed declarative retrieval configuration persisted on ``knowledge_bases``."""

    model_config = ConfigDict(extra="ignore")

    top_k: int = Field(default=8, ge=1, le=50)
    vector_weight: float = Field(default=1.0, ge=0.0, le=5.0)
    fts_weight: float = Field(default=0.7, ge=0.0, le=5.0)
    rrf_k: int = Field(default=60, ge=1, le=200)
    min_similarity: float = Field(default=0.25, ge=0.0, le=1.0)
    rerank_enabled: bool = False
    reranker: str = "none"
    nli_grounding_enabled: bool = False
    default_metadata_filter: Optional[MetadataFilterExpr] = None
    query_rewrite: QueryRewriteConfig = Field(default_factory=QueryRewriteConfig)
    semantic_cache: SemanticCacheConfig = Field(default_factory=SemanticCacheConfig)
    neighbor_window: Literal[0, 1, 2] = 0
    mmr_enabled: bool = False
    mmr_lambda: float = Field(default=0.7, ge=0.0, le=1.0)
    exclude_expired_documents: bool = True
    lexical_query_mode: LexicalQueryMode = "websearch"
    exact_match: ExactMatchConfig = Field(default_factory=ExactMatchConfig)
    companion_graph: CompanionGraphConfig = Field(default_factory=CompanionGraphConfig)


class MultiKbRetrieveRequest(BaseModel):
    """Federated multi-KB retrieval request contract (hard-capped at 8 KBs)."""

    model_config = ConfigDict(extra="forbid")

    workspace_id: Optional[str] = None
    kb_ids: List[str] = Field(min_length=1, max_length=8)
    query: str = Field(min_length=1)
    top_k: Optional[int] = Field(default=None, ge=1, le=50)
    metadata_filter: Optional[MetadataFilterExpr] = None
    kb_filters: Optional[Dict[str, MetadataFilterExpr]] = None
    acl_groups: Optional[List[str]] = Field(default=None, max_length=64)
    bypass_cache: bool = False


class MultiKbChatRequest(BaseModel):
    """Federated multi-KB chat request contract (hard-capped at 8 KBs)."""

    model_config = ConfigDict(extra="ignore")

    workspace_id: Optional[str] = None
    kb_ids: List[str] = Field(min_length=1, max_length=8)
    session_id: Optional[str] = None
    llm_connection_id: Optional[str] = None
    api_key_id: Optional[str] = None
    query: str = Field(min_length=1)
    stream: bool = True
    include_citations: bool = True
    history: List[Dict[str, str]] = Field(default_factory=list)
    user_context: Optional[str] = Field(default=None, max_length=1500)
    metadata_filter: Optional[MetadataFilterExpr] = None
    kb_filters: Optional[Dict[str, MetadataFilterExpr]] = None
    acl_groups: Optional[List[str]] = Field(default=None, max_length=64)
    bypass_cache: bool = False


class RetrievedChunk(BaseModel):
    """Search candidate emitted by ``BaseVectorStore`` and re-scored by ``BaseReranker``."""

    model_config = ConfigDict(extra="forbid")

    chunk_id: str
    document_id: str
    filename: str
    chunk_index: int = Field(ge=0)
    chunk_role: ChunkRole = "standard"
    parent_chunk_id: Optional[str] = None
    content: str
    metadata: Dict[str, Any] = Field(default_factory=dict)
    vector_similarity: float = 0.0
    fts_rank: float = 0.0
    exact_match_score: float = 0.0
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
    rewritten_query: Optional[str] = None
    expanded_queries: List[str] = Field(default_factory=list)
    expanded_query_embeddings: List[List[float]] = Field(default_factory=list)
    metadata_filter: Optional[MetadataFilterExpr] = None
    acl_groups: Optional[List[str]] = None
    profiles: Optional[List[str]] = None
    bypass_cache: bool = False
    cache_hit: bool = False
    exclude_expired_documents: bool = True
    user_context: Optional[str] = None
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
    session_summary: Optional[str] = None
    session_loaded: bool = False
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
    queue_wait_ms: Optional[int] = Field(default=None, ge=0)
    ttft_ms: Optional[int] = Field(default=None, ge=0)
    queried_kb_ids: List[str] = Field(default_factory=list)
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
    kb_id: Optional[str] = None
    kb_name: Optional[str] = None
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
    stage_timings_ms: Dict[str, int] = Field(default_factory=dict)
    cache_hit: bool = False
    rewritten_query: Optional[str] = None
    expanded_queries: List[str] = Field(default_factory=list)
    queried_kb_ids: List[str] = Field(default_factory=list)
    queue_wait_ms: Optional[int] = Field(default=None, ge=0)
    ttft_ms: Optional[int] = Field(default=None, ge=0)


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
    embedding_compute_mode: EmbeddingComputeMode = "local_only"
    default_embedding_compute_target_id: Optional[str] = None
    embedding_compute_fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed"
    embedding_compute_active_targets: int = Field(default=0, ge=0)
    embedding_compute_routes_count: int = Field(default=0, ge=0)
    env_defaults: Dict[str, Any] = Field(default_factory=dict)
    applied_overrides: Dict[str, Any] = Field(default_factory=dict)


class EmbeddingComputeTargetConfig(BaseModel):
    """Typed runtime representation of a Platform Owner remote embedding compute target."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(min_length=1)
    name: str = Field(min_length=2, max_length=100)
    provider: EmbeddingComputeProviderType
    endpoint_url: str = Field(min_length=8, max_length=512)
    api_key: Optional[str] = None
    credentials_hint: Optional[str] = None
    auth_header_name: str = "Authorization"
    auth_header_prefix: str = "Bearer "
    custom_headers: Dict[str, str] = Field(default_factory=dict)
    provider_config: Dict[str, Any] = Field(default_factory=dict)
    model_overrides: Dict[str, str] = Field(default_factory=dict)
    max_batch_size: int = Field(default=64, ge=1, le=512)
    max_concurrent_requests: int = Field(default=4, ge=1, le=16)
    connect_timeout_seconds: float = Field(default=10.0, ge=1.0, le=60.0)
    read_timeout_seconds: float = Field(default=120.0, ge=5.0, le=300.0)
    is_enabled: bool = True
    last_test_status: Literal["untested", "ok", "error"] = "untested"


class EmbeddingComputeRouteConfig(BaseModel):
    """Per-catalog-model mapping to a remote compute target and optional remote model ID."""

    model_config = ConfigDict(extra="forbid")

    model_id: str = Field(min_length=1)
    target_id: str = Field(min_length=1)
    remote_model_id: Optional[str] = None


class EmbeddingExecutionPolicy(BaseModel):
    """Execution policy resolved by ``BaseEmbedder`` for batching and CPU-gate bypass."""

    model_config = ConfigDict(extra="forbid")

    is_remote: bool = False
    execution_mode: EmbeddingExecutionMode = "local"
    target_id: Optional[str] = None
    target_name: Optional[str] = None
    max_batch_size: int = Field(default=16, ge=1, le=512)
    max_concurrent_requests: int = Field(default=1, ge=1, le=16)


class EmbeddingComputeProbeRequest(BaseModel):
    """Validated request payload for ``POST /system/embedding-compute/test``."""

    model_config = ConfigDict(extra="forbid")

    workspace_id: Optional[str] = None
    target_id: Optional[str] = None
    name: Optional[str] = None
    provider: EmbeddingComputeProviderType
    endpoint_url: str = Field(min_length=8, max_length=512)
    api_key: Optional[str] = None
    auth_header_name: str = "Authorization"
    auth_header_prefix: str = "Bearer "
    custom_headers: Dict[str, str] = Field(default_factory=dict)
    provider_config: Dict[str, Any] = Field(default_factory=dict)
    model_overrides: Dict[str, str] = Field(default_factory=dict)
    max_batch_size: int = Field(default=64, ge=1, le=512)
    max_concurrent_requests: int = Field(default=4, ge=1, le=16)
    connect_timeout_seconds: float = Field(default=10.0, ge=1.0, le=60.0)
    read_timeout_seconds: float = Field(default=120.0, ge=5.0, le=300.0)
    catalog_model_id: str = Field(default="BAAI/bge-m3", min_length=1)
    remote_model_id: Optional[str] = None
    expected_dim: Optional[int] = Field(default=None, ge=1)


class EmbeddingComputeProbeResponse(BaseModel):
    """Standardized probe response returned by ``BaseEmbeddingComputeProvider.probe``."""

    model_config = ConfigDict(extra="forbid")

    ok: bool
    provider: EmbeddingComputeProviderType
    catalog_model_id: str
    remote_model_id: str
    latency_ms: int = Field(default=0, ge=0)
    discovered_dimensions: Optional[int] = Field(default=None, ge=1)
    expected_dimensions: Optional[int] = Field(default=None, ge=1)
    dimension_match: bool = False
    worker_device: Optional[str] = None
    worker_gpu_name: Optional[str] = None
    error_code: Optional[str] = None
    error: Optional[str] = None


class EmbeddingComputeCircuitStatus(BaseModel):
    """Live circuit-breaker state for a single remote compute target."""

    model_config = ConfigDict(extra="forbid")

    target_id: str
    state: Literal["closed", "open", "half_open"] = "closed"
    consecutive_failures: int = Field(default=0, ge=0)
    cooldown_remaining_seconds: float = Field(default=0.0, ge=0.0)
    last_error: Optional[str] = None
    total_requests: int = Field(default=0, ge=0)
    total_failures: int = Field(default=0, ge=0)


class EmbeddingComputeStatusResponse(BaseModel):
    """Internal snapshot returned by ``GET /system/embedding-compute/status``."""

    model_config = ConfigDict(extra="forbid")

    workspace_id: Optional[str] = None
    mode: WorkspaceEmbeddingComputeMode = "local_only"
    default_target_id: Optional[str] = None
    fallback_policy: EmbeddingComputeFallbackPolicy = "fail_closed"
    targets_count: int = Field(default=0, ge=0)
    enabled_targets_count: int = Field(default=0, ge=0)
    routes_count: int = Field(default=0, ge=0)
    fallback_activations: int = Field(default=0, ge=0)
    circuits: List[EmbeddingComputeCircuitStatus] = Field(default_factory=list)


EvalRunMode = Literal["retrieval_only", "full_rag"]
EvalRunStatus = Literal["queued", "running", "completed", "failed", "cancelled"]


class EvalDataset(BaseModel):
    """Golden evaluation dataset scoped to a single workspace Knowledge Base."""

    model_config = ConfigDict(extra="forbid")

    id: str
    workspace_id: str
    kb_id: str
    name: str = Field(min_length=1, max_length=120)
    description: str = ""
    created_by: Optional[str] = None
    case_count: int = Field(default=0, ge=0)


class EvalCase(BaseModel):
    """Single golden evaluation Q&A case inside an ``EvalDataset``."""

    model_config = ConfigDict(extra="forbid")

    id: str
    workspace_id: str
    dataset_id: str
    question: str = Field(min_length=1)
    expected_answer: Optional[str] = None
    expected_document_ids: List[str] = Field(default_factory=list)
    expected_pages: List[int] = Field(default_factory=list)
    expect_abstention: bool = False
    metadata_filter: Optional[MetadataFilterExpr] = None
    tags: List[str] = Field(default_factory=list)


class EvalConfigOverrides(BaseModel):
    """Ephemeral pipeline config overrides applied in-memory during an eval run."""

    model_config = ConfigDict(extra="forbid")

    llm_connection_id: Optional[str] = None
    judge_llm_connection_id: Optional[str] = None
    system_prompt: Optional[str] = None
    retrieval_config: Dict[str, Any] = Field(default_factory=dict)
    prompt_config: Dict[str, Any] = Field(default_factory=dict)
    generation_config: Dict[str, Any] = Field(default_factory=dict)
    guardrail_config: Dict[str, Any] = Field(default_factory=dict)


class EvalRunConfig(BaseModel):
    """Typed execution specification for a single durable ``run_eval`` job."""

    model_config = ConfigDict(extra="forbid")

    run_id: str
    workspace_id: str
    kb_id: str
    dataset_id: str
    baseline_run_id: Optional[str] = None
    name: str = Field(min_length=1, max_length=160)
    mode: EvalRunMode = "full_rag"
    index_version: int = Field(default=1, ge=1)
    llm_connection_id: Optional[str] = None
    judge_llm_connection_id: Optional[str] = None
    config_overrides: EvalConfigOverrides = Field(default_factory=EvalConfigOverrides)


class EvalCaseResult(BaseModel):
    """Per-case retrieval, generation, and metric scores persisted to ``eval_results``."""

    model_config = ConfigDict(extra="forbid")

    id: Optional[str] = None
    workspace_id: str
    run_id: str
    case_id: str
    question: str
    generated_answer: Optional[str] = None
    abstained: bool = False
    retrieved_chunks: List[Dict[str, Any]] = Field(default_factory=list)
    citations: List[CitationItem] = Field(default_factory=list)
    recall_at_k: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    mrr: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    ndcg: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    citation_hit: Optional[bool] = None
    abstention_correct: Optional[bool] = None
    faithfulness_score: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    answer_relevancy_score: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    answer_correctness_score: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    judge_rationale: Dict[str, str] = Field(default_factory=dict)
    stage_timings_ms: Dict[str, int] = Field(default_factory=dict)
    latency_ms: int = Field(default=0, ge=0)
    input_tokens: int = Field(default=0, ge=0)
    output_tokens: int = Field(default=0, ge=0)
    error_message: Optional[str] = None


class EvalAggregateMetrics(BaseModel):
    """Summary metrics and latency percentiles stored on ``eval_runs.aggregate_metrics``."""

    model_config = ConfigDict(extra="forbid")

    total_cases: int = Field(default=0, ge=0)
    completed_cases: int = Field(default=0, ge=0)
    error_cases: int = Field(default=0, ge=0)
    recall_at_k: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    mrr: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    ndcg: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    citation_hit_rate: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    abstention_accuracy: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    faithfulness: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    answer_relevancy: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    answer_correctness: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    p50_latency_ms: int = Field(default=0, ge=0)
    p95_latency_ms: int = Field(default=0, ge=0)
    total_input_tokens: int = Field(default=0, ge=0)
    total_output_tokens: int = Field(default=0, ge=0)


ContextState.model_rebuild()
