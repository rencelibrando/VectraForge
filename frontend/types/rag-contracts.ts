/**
 * VectraForge Strict TypeScript Data Contracts
 *
 * Mirrors Python Pydantic v2 contracts in `service-rag-python/schemas/contracts.py`
 * and multi-tenant B2B PostgreSQL schema models.
 */

// 1. Workspaces & Team RBAC

export type WorkspaceRole = "owner" | "admin" | "editor" | "viewer";
export type PlanTier = "starter" | "pro" | "enterprise";

export type ConfigInheritanceSection =
  | "llm"
  | "prompt"
  | "retrieval"
  | "generation"
  | "guardrails"
  | "processing";

export type ConfigInheritanceMode = "inherit" | "override";

export type KbConfigInheritance = Record<ConfigInheritanceSection, ConfigInheritanceMode>;

export interface WorkspaceRagDefaults {
  llm?: {
    default_llm_connection_id?: string | null;
    fallback_llm_connection_id?: string | null;
  };
  prompt?: {
    system_prompt?: string | null;
    prompt_config?: Partial<PromptConfig>;
  };
  retrieval?: {
    retrieval_config?: Partial<RetrievalConfig>;
  };
  generation?: {
    generation_config?: Partial<GenerationConfig>;
  };
  guardrails?: {
    guardrail_config?: Partial<GuardrailConfig>;
  };
  processing?: {
    chunking_strategy?: ChunkingStrategy;
    chunk_size?: number;
    chunk_overlap?: number;
    chunking_config?: Partial<KbChunkingConfig>;
    processing_config?: Partial<KbProcessingConfig>;
  };
}

export interface WorkspaceSettings {
  company_name?: string;
  default_llm_connection_id?: string | null;
  default_embedding_model_id?: string | null;
  default_embedding_connection_id?: string | null;
  default_rerank_connection_id?: string | null;
  default_system_prompt?: string | null;
  default_guardrail_preset?: string | null;
  rag_defaults?: WorkspaceRagDefaults;
  [key: string]: unknown;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  owner_id: string;
  plan_tier: PlanTier;
  role?: WorkspaceRole;
  member_count?: number;
  kb_count?: number;
  settings: WorkspaceSettings;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceMember {
  workspace_id: string;
  user_id: string;
  role: WorkspaceRole;
  email?: string;
  full_name?: string | null;
  avatar_url?: string | null;
  created_at: string;
}

// 2. Embedding Models Catalog & LLM / BYOM Connections

export type SupportedEmbeddingDim = 384 | 512 | 768 | 1024 | 1536 | 3072;
export type EmbeddingDeploymentType = "local" | "cloud_api" | "custom_api";
export type EmbeddingExecutionMode = "local" | "remote_compute";

export interface EmbeddingModel {
  id: string;
  provider: string;
  model_name: string;
  display_name: string;
  dimensions: SupportedEmbeddingDim;
  max_tokens: number;
  deployment_type: EmbeddingDeploymentType;
  languages: string;
  query_prefix?: string;
  passage_prefix?: string;
  supports_matryoshka: boolean;
  matryoshka_dims: number[];
  requires_api_key: boolean;
  requires_remote_code: boolean;
  estimated_cost_per_1m_tokens: number;
  recommended_for: string;
  is_enabled?: boolean;
  is_default?: boolean;
  is_ready?: boolean;
  is_downloaded?: boolean | null;
  readiness_reason?: string | null;
  connected_key_hint?: string | null;
  connection_id?: string | null;
  catalog_model_id?: string;
  execution_mode?: EmbeddingExecutionMode;
  compute_target_id?: string | null;
  compute_target_name?: string | null;
  metadata?: Record<string, unknown>;
}

export interface EmbeddingModelDownloadResponse {
  model_id: string;
  model_name: string;
  status?: "downloading" | "completed" | "error";
  is_downloaded: boolean;
  already_cached: boolean;
  download_ms: number;
  cache_dir: string;
}

export interface EmbeddingModelDownloadProgress {
  model_id: string;
  model_name: string;
  status: "downloading" | "completed" | "error";
  progress_percent: number;
  downloaded_bytes: number;
  total_bytes: number;
  files_completed: number;
  total_files: number;
  message: string;
  elapsed_ms: number;
  error?: string | null;
}

export interface EmbeddingModelDeleteResponse {
  model_id: string;
  model_name: string;
  is_downloaded: boolean;
  already_deleted: boolean;
  freed_bytes: number;
}

export type LLMConnectionPurpose = "chat" | "embedding" | "rerank";

export type LLMProviderType =
  | "openai"
  | "anthropic"
  | "google_gemini"
  | "openrouter"
  | "groq"
  | "together"
  | "azure_openai"
  | "cohere"
  | "voyage"
  | "jina"
  | "mistral"
  | "lmstudio"
  | "ollama"
  | "vllm"
  | "custom_openai"
  | "custom_http";

export type LLMTestStatus = "ok" | "error" | "untested";

export interface LLMConnection {
  id: string;
  workspace_id: string;
  name: string;
  purpose: LLMConnectionPurpose;
  provider: LLMProviderType;
  base_url: string | null;
  model_id: string;
  api_key_hint: string | null;
  auth_header_name: string;
  auth_header_prefix: string;
  custom_headers: Record<string, string>;
  request_adapter: Record<string, unknown>;
  default_params: Record<string, unknown>;
  context_window_tokens: number;
  embedding_dim: SupportedEmbeddingDim | null;
  is_default: boolean;
  last_tested_at: string | null;
  last_test_status: LLMTestStatus;
  last_test_error: string | null;
  usage_count?: number;
  created_at: string;
  updated_at: string;
}

export interface LLMConnectionTestResult {
  ok: boolean;
  latency_ms: number;
  models: string[];
  discovered_dimensions: number | null;
  error_code: string | null;
  error: string | null;
  connection?: LLMConnection;
}

export interface DiscoveredModelInfo {
  id: string;
  display_name: string | null;
  context_window_tokens: number | null;
  owned_by: string | null;
  capabilities: string[];
}

export interface ModelDiscoveryResponse {
  ok: boolean;
  provider: LLMProviderType | string;
  purpose: LLMConnectionPurpose;
  discovery_supported: boolean;
  latency_ms: number;
  models: DiscoveredModelInfo[];
  total_count: number;
  error_code: string | null;
  error: string | null;
}

export interface EmbeddingModelsRuntimeInfo {
  embedding_device: string;
  allow_remote_code: boolean;
  hf_hub_offline: boolean;
  embedding_compute_mode?: EmbeddingComputeMode;
  embedding_compute_fallback_policy?: EmbeddingComputeFallbackPolicy;
  default_embedding_compute_target_id?: string | null;
}

export interface EmbeddingModelsCatalogResponse {
  models: EmbeddingModel[];
  runtime?: EmbeddingModelsRuntimeInfo;
}

// 3. Knowledge Bases, Prompt Studio, Guardrails & Retrieval Configuration

export type ChunkingStrategy =
  | "recursive"
  | "heading"
  | "sentence"
  | "fixed_words"
  | "hierarchical_context"
  | "parent_child"
  | "sentence_window"
  | "semantic"
  | "structure_aware"
  | "proposition";
export type ChunkRole = "standard" | "parent" | "child";
export type RerankerType = "none" | "cohere" | "jina" | "cross-encoder";
export type KnowledgeBaseStatus = "ready" | "reindexing";
export type ReparseMode = "none" | "ocr_only" | "all";

export interface ContextualEnrichmentConfig {
  enabled: boolean;
  llm_connection_id: string | null;
  max_chunks_to_enrich: number;
}

export interface KbChunkingConfig {
  parent_chunk_size: number;
  parent_chunk_overlap: number;
  child_chunk_size: number;
  child_chunk_overlap: number;
  window_sentences_core: number;
  window_radius: number;
  semantic_breakpoint_percentile: number;
  semantic_min_chunk_tokens: number;
  proposition_llm_connection_id: string | null;
  proposition_batch_tokens: number;
  contextual_enrichment: ContextualEnrichmentConfig;
}

export interface KbIngestionConfig {
  max_chunks_per_document?: number | null;
  max_ocr_pages?: number | null;
}

export interface PlatformGuardrailLimits {
  default_max_chunks_per_document: number;
  max_chunks_per_document_ceiling: number;
  default_max_ocr_pages: number;
  max_ocr_pages_ceiling: number;
}

export type MetadataFilterOperator =
  | "$eq"
  | "$ne"
  | "$in"
  | "$nin"
  | "$gte"
  | "$lte"
  | "$contains";

export type MetadataFilterExpr = Record<string, unknown>;

export interface QueryRewriteConfig {
  enabled: boolean;
  multi_query_count: number;
  llm_connection_id: string | null;
}

export interface SemanticCacheConfig {
  enabled: boolean;
  similarity_threshold: number;
  ttl_seconds: number;
  cache_multi_turn: boolean;
}

export type LexicalQueryMode = "websearch" | "relaxed_or" | "auto";
export type ExactMatchPreset = "legal_citations" | "codes_and_ids";

export interface ExactMatchRule {
  label: string;
  pattern: string;
}

export interface ExactMatchConfig {
  enabled: boolean;
  weight: number;
  presets: ExactMatchPreset[];
  metadata_keys: string[];
  custom_patterns: ExactMatchRule[];
  max_terms: number;
}

export interface CompanionGraphConfig {
  enabled: boolean;
  id_metadata_keys: string[];
  link_metadata_key: string;
  edges: Record<string, string[]>;
  seed_top_n: number;
  max_companions: number;
}

export interface RetrievalConfig {
  top_k: number;
  vector_weight: number;
  fts_weight: number;
  rrf_k: number;
  min_similarity: number;
  reranker: RerankerType;
  rerank_enabled: boolean;
  nli_grounding_enabled: boolean;
  default_metadata_filter: MetadataFilterExpr | null;
  query_rewrite?: QueryRewriteConfig;
  semantic_cache?: SemanticCacheConfig;
  neighbor_window?: 0 | 1 | 2;
  mmr_enabled?: boolean;
  mmr_lambda?: number;
  exclude_expired_documents?: boolean;
  lexical_query_mode?: LexicalQueryMode;
  exact_match?: ExactMatchConfig;
  companion_graph?: CompanionGraphConfig;
}

export type PromptTone = "professional" | "friendly" | "concise" | "technical" | "formal";
export type OutputFormat = "markdown" | "bullet_points" | "plain_text";
export type CitationStyle = "inline_brackets" | "footnotes" | "source_list_only" | "hidden";

export interface PromptConfig {
  assistant_name: string;
  company_name: string;
  tone: PromptTone;
  output_format: OutputFormat;
  response_language: string;
  citation_style: CitationStyle;
  disclaimer_text: string;
  starter_prompts: string[];
}

export interface GenerationConfig {
  temperature: number;
  max_tokens: number;
  top_p: number;
  memory_enabled: boolean;
  memory_max_turns: number;
}

export type PiiEntityType = "email" | "phone" | "credit_card" | "ssn_id";
export type NliOnFailAction = "warn" | "replace_with_fallback";

export interface PiiRedactionConfig {
  enabled: boolean;
  redact_input: boolean;
  redact_output: boolean;
  entities: PiiEntityType[];
}

export interface GuardrailConfig {
  strict_context_only: boolean;
  abstention_min_similarity: number;
  fallback_message: string;
  blocked_topics: string[];
  blocked_keywords: string[];
  blocked_topic_response: string;
  prompt_injection_defense: boolean;
  pii_redaction: PiiRedactionConfig;
  nli_min_score_threshold: number;
  nli_on_fail_action: NliOnFailAction;
  max_query_chars: number;
}

export type TabularMode = "markdown_table" | "row_kv_records";
export type OcrMode = "scanned_only" | "embedded_images" | "force_all";

export interface IngestCustomPiiRule {
  label: string;
  pattern: string;
}

export interface IngestPiiConfig {
  enabled: boolean;
  entities: PiiEntityType[];
  custom_patterns: IngestCustomPiiRule[];
}

export interface KbProcessingConfig {
  text_normalization: boolean;
  dehyphenate_pdf: boolean;
  strip_headers_footers: boolean;
  header_footer_min_page_ratio: number;
  strip_toc_lines: boolean;
  ingest_pii_redaction: IngestPiiConfig;
  extract_tables: boolean;
  tabular_mode: TabularMode;
  ocr_mode: OcrMode;
  skip_blank_pages: boolean;
  enrich_metadata: boolean;
  min_chunk_tokens: number;
  min_alnum_ratio: number;
  deduplicate_chunks: boolean;
  near_deduplicate_chunks: boolean;
  simhash_max_hamming_distance: number;
}

export interface DocumentQualityMetrics {
  stripped_headers_footers_count?: number;
  stripped_toc_lines_count?: number;
  pii_redacted_entities?: string[];
  pii_redacted_count?: number;
  dropped_low_signal_chunks?: number;
  deduplicated_chunks?: number;
  near_deduplicated_chunks?: number;
  tables_extracted?: number;
  blank_pages_skipped?: number;
  embedded_images_ocred?: number;
  detected_language?: string | null;
  fts_language?: string;
  doc_title?: string | null;
  keywords?: string[];
  sections_count?: number;
  reused_chunks?: number;
  newly_embedded_chunks?: number;
  parent_chunks_count?: number;
  child_chunks_count?: number;
  contextually_enriched_chunks?: number;
}

export interface KbContentProfile {
  id: string;
  workspace_id: string;
  kb_id: string;
  slug: string;
  name: string;
  description: string;
  priority: number;
  is_default: boolean;
  is_enabled: boolean;
  metadata_match: Record<string, unknown>;
  chunking_strategy: ChunkingStrategy | null;
  chunk_size: number | null;
  chunk_overlap: number | null;
  chunking_config: Partial<KbChunkingConfig> | null;
  processing_config: Partial<KbProcessingConfig> | null;
  retrieval_config: Partial<RetrievalConfig> | null;
  guardrail_config: Partial<GuardrailConfig> | null;
  document_count?: number;
  chunk_count?: number;
  created_at: string;
  updated_at: string;
}

export interface KnowledgeBase {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  embedding_model_id: string;
  embedding_dim: SupportedEmbeddingDim;
  embedding_connection_id: string | null;
  default_llm_connection_id: string | null;
  fallback_llm_connection_id: string | null;
  active_index_version: number;
  chunk_size: number;
  chunk_overlap: number;
  chunking_strategy: ChunkingStrategy;
  chunking_config?: KbChunkingConfig;
  retrieval_config: RetrievalConfig;
  system_prompt: string;
  prompt_config: PromptConfig;
  generation_config: GenerationConfig;
  guardrail_config: GuardrailConfig;
  ingestion_config?: KbIngestionConfig;
  processing_config?: KbProcessingConfig;
  config_inheritance?: KbConfigInheritance;
  effective_config?: Record<string, unknown>;
  workspace_rag_defaults?: WorkspaceRagDefaults;
  profile_count?: number;
  status: KnowledgeBaseStatus;
  reindex_progress: number;
  last_reindex_error: string | null;
  embedding_model_display_name?: string;
  embedding_model_max_tokens?: number;
  embedding_deployment_type?: EmbeddingDeploymentType;
  embedding_provider?: string;
  document_count?: number;
  ready_document_count?: number;
  processing_document_count?: number;
  error_document_count?: number;
  chunk_count?: number;
  created_at: string;
  updated_at: string;
}

export interface ChunkSizeWarning {
  code: string;
  message: string;
  recommended_chunk_size?: number;
  model_max_tokens?: number;
}

// 4. Documents, Chunks & Internal RAG Pipeline Contracts

export type KBDocumentStatus =
  | "queued"
  | "extracting"
  | "chunking"
  | "embedding"
  | "ready"
  | "error";

export type DocumentLifecycleStatus = "active" | "archived";
export type FreshnessStatus = "active" | "expiring_soon" | "expired" | "archived";

export interface KBDocumentMetadata {
  warnings?: string[];
  ocr_engine?: string;
  ocr_confidence?: number;
  ocr_page_count?: number;
  [key: string]: unknown;
}

export interface KBDocument {
  id: string;
  workspace_id: string;
  kb_id: string;
  uploaded_by: string | null;
  filename: string;
  mime_type: string | null;
  file_size_bytes: number;
  storage_path: string;
  content_sha256: string | null;
  status: KBDocumentStatus;
  progress: number;
  chunk_count: number;
  token_count: number;
  error_message: string | null;
  metadata: KBDocumentMetadata;
  segments_storage_path?: string | null;
  detected_language?: string | null;
  quality_metrics?: DocumentQualityMetrics;
  warnings?: string[];
  file_url?: string;
  latest_job_status?: string | null;
  latest_job_attempts?: number | null;
  lifecycle_status?: DocumentLifecycleStatus;
  effective_date?: string | null;
  expires_at?: string | null;
  freshness_status?: FreshnessStatus;
  profile_id?: string | null;
  profile_slug?: string | null;
  profile_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface DocumentMetadataPatch {
  tags?: Record<string, unknown>;
  effective_date?: string | null;
  expires_at?: string | null;
  lifecycle_status?: DocumentLifecycleStatus;
}

export type BulkDocumentActionType = "retry" | "delete" | "archive" | "activate" | "tag";

export interface BulkDocumentActionRequest {
  document_ids: string[];
  action: BulkDocumentActionType;
  tags?: Record<string, unknown>;
}

export interface BulkDocumentActionResponse {
  action: BulkDocumentActionType;
  affected_count: number;
  document_ids: string[];
}

export interface ExtractedSegment {
  text: string;
  metadata: {
    page_number?: number;
    section_heading?: string;
    sheet_name?: string;
    slide_number?: number;
    row_range?: string;
    [key: string]: unknown;
  };
}

export interface NormalizedDocument {
  document_id: string;
  workspace_id: string;
  kb_id: string;
  filename: string;
  mime_type: string | null;
  segments: ExtractedSegment[];
  warnings: string[];
  full_text: string;
  metadata?: Record<string, unknown>;
}

export interface DocumentChunk {
  chunk_id: string;
  workspace_id: string;
  kb_id: string;
  document_id: string;
  index_version: number;
  chunk_index: number;
  chunk_role?: ChunkRole;
  parent_chunk_id?: string | null;
  content: string;
  embed_content?: string | null;
  content_hash?: string | null;
  token_count: number;
  metadata: Record<string, unknown>;
  fts_language?: string;
  embedding_model_id: string;
  embedding_dim: SupportedEmbeddingDim;
  is_disabled?: boolean;
  override_note?: string | null;
  embedding?: number[] | null;
}

export interface ChunkPatchRequest {
  is_disabled?: boolean;
  override_note?: string | null;
  content?: string;
}

export interface RetrievedChunk {
  chunk_id: string;
  document_id: string;
  filename: string;
  chunk_index: number;
  content: string;
  metadata: Record<string, unknown>;
  vector_similarity: number;
  fts_rank: number;
  exact_match_score?: number;
  rrf_score: number;
  rerank_score: number | null;
}

export interface StreamChunk {
  text: string;
  finish_reason: string | null;
  input_tokens: number;
  output_tokens: number;
}

export type StageTimingsMs = Record<string, number>;

export interface CitationItem {
  chunk_id: string;
  document_id: string;
  filename: string;
  kb_id?: string | null;
  kb_name?: string | null;
  page_number?: number | null;
  section_heading?: string | null;
  similarity: number;
  excerpt: string;
}

export interface ClaimVerdictItem {
  claim: string;
  verdict: "entailed" | "neutral" | "contradicted";
  rationale?: string;
}

export interface RagAnalytics {
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  grounding_score: number | null;
  grounding_status?: "grounded" | "unverified" | "abstained" | "skipped" | null;
  grounding_verdicts?: ClaimVerdictItem[];
  provider?: string | null;
  model_id?: string | null;
  reranker?: string | null;
  failover_used?: boolean;
  pii_redacted?: boolean;
  abstained?: boolean;
  abstention_reason?: string | null;
  stage_timings_ms?: StageTimingsMs;
  cache_hit?: boolean;
  rewritten_query?: string | null;
  expanded_queries?: string[];
  queried_kb_ids?: string[];
  queue_wait_ms?: number | null;
  ttft_ms?: number | null;
}

export interface RetrieveResponse {
  kb_id: string;
  index_version: number;
  query: string;
  abstained: boolean;
  abstention_reason: string | null;
  chunks: RetrievedChunk[];
  citations: CitationItem[];
  latency_ms: number;
  reranker: string;
  rewritten_query?: string | null;
  expanded_queries?: string[];
  cache_hit?: boolean;
  stage_timings_ms?: StageTimingsMs;
  queried_kb_ids?: string[];
}

export type RagStreamEvent =
  | { type: "job"; job_id: string }
  | { type: "status"; stage: string; message: string }
  | { type: "citations"; data: CitationItem[] }
  | { type: "text"; text: string }
  | { type: "rag_analytics"; data: RagAnalytics }
  | { type: "error"; code: string; message: string }
  | { type: "end"; status: "completed" | "cancelled" | "error" };

// 5. Developer API Keys & Playground Sessions

export type ApiKeyScope =
  | "retrieve"
  | "chat"
  | "documents:read"
  | "documents:write"
  | "kbs:read"
  | "kbs:write"
  | "analytics:read"
  | "ops:read"
  | "ops:write";

export interface ApiKeyUsage30d {
  requests: number;
  errors: number;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  avg_latency_ms: number | null;
}

export interface ApiKeyWorkspaceSummary {
  total_keys: number;
  active_keys: number;
  revoked_or_expired_keys: number;
  requests_30d: number;
  errors_30d: number;
  total_tokens_30d: number;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
}

export interface ApiKeyRecord {
  id: string;
  workspace_id: string;
  created_by: string | null;
  name: string;
  key_prefix: string;
  allowed_kb_ids: string[] | null;
  scopes: ApiKeyScope[];
  rate_limit_rpm: number;
  last_used_at: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  created_at: string;
  usage_30d?: ApiKeyUsage30d;
}

export interface ApiKeyListResponse {
  api_keys: ApiKeyRecord[];
  summary?: ApiKeyWorkspaceSummary;
}

export interface ApiKeyEventBreakdownItem {
  event_type: string;
  requests: number;
  errors: number;
  tokens: number;
  avg_latency_ms: number | null;
}

export interface ApiKeyDetailResponse {
  api_key: ApiKeyRecord;
  breakdown_by_event: ApiKeyEventBreakdownItem[];
}

export interface ApiKeyCreateResponse {
  api_key: ApiKeyRecord;
  secret_key: string;
}

export interface ApiKeyUpdateResponse {
  api_key: ApiKeyRecord;
}

export interface ApiKeyRotateResponse {
  api_key: ApiKeyRecord;
  secret_key: string;
}

export interface ApiKeyRevokeResponse {
  revoked: boolean;
  api_key: ApiKeyRecord;
}

export interface ChatSessionRecord {
  id: string;
  workspace_id: string;
  kb_id: string | null;
  llm_connection_id: string | null;
  user_id: string | null;
  title: string;
  summary: string | null;
  created_at: string;
}

export interface ChatMessageRecord {
  id: string;
  session_id: string;
  role: "user" | "assistant";
  content: string;
  citations: CitationItem[] | null;
  rag_analytics: RagAnalytics | null;
  created_at: string;
}

export interface ApiErrorPayload {
  error: string;
  code?: string;
  message?: string;
  details?: unknown;
}

// 6. Platform Owner Runtime Settings & Multi-Cloud Backups (Phase 7)

export type EmbeddingDeviceOption = "cpu" | "auto" | "cuda" | "mps";

export interface PlatformRuntimeSettings {
  embedding_device: EmbeddingDeviceOption;
  resolved_embedding_device: string;
  cuda_available: boolean;
  allow_trust_remote_code_models: boolean;
  hf_hub_offline: boolean;
  transformers_offline: boolean;
  enable_ingestion_worker: boolean;
  ingestion_worker_running: boolean;
  active_ingestion_jobs: number;
  ingestion_max_concurrent: number;
  default_max_chunks_per_document: number;
  max_chunks_per_document_ceiling: number;
  default_max_ocr_pages: number;
  max_ocr_pages_ceiling: number;
  max_local_gpu_concurrent: number;
  max_queue_size: number;
  queue_timeout_seconds: number;
  embedding_compute_mode?: EmbeddingComputeMode;
  default_embedding_compute_target_id?: string | null;
  embedding_compute_fallback_policy?: EmbeddingComputeFallbackPolicy;
  embedding_compute_active_targets?: number;
  embedding_compute_routes_count?: number;
  env_defaults: Record<string, unknown>;
  applied_overrides: Record<string, unknown>;
}

export interface PlatformAuditLogRecord {
  id: string;
  actor_email: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  details: Record<string, unknown>;
  created_at: string;
}

export interface PlatformRuntimeSettingsResponse {
  settings: PlatformRuntimeSettings;
  db_overrides: Record<string, unknown> | null;
  live_telemetry: Record<string, unknown> | null;
  python_reachable: boolean;
  recent_audit_logs: PlatformAuditLogRecord[];
}

export interface WorkspaceRuntimeHostCeilings {
  embedding_device: EmbeddingDeviceOption;
  enable_ingestion_worker: boolean;
  ingestion_max_concurrent_ceiling: number;
  default_max_chunks_per_document_host: number;
  max_chunks_per_document_ceiling: number;
  default_max_ocr_pages_host: number;
  max_ocr_pages_ceiling: number;
  queue_timeout_seconds_ceiling: number;
  embedding_compute_mode: EmbeddingComputeMode;
}

export interface WorkspaceRuntimeSettings {
  max_concurrent_ingestion_jobs: number;
  default_max_chunks_per_document: number;
  default_max_ocr_pages: number;
  query_queue_timeout_seconds: number;
  overrides: {
    max_concurrent_ingestion_jobs: number | null;
    default_max_chunks_per_document: number | null;
    default_max_ocr_pages: number | null;
    query_queue_timeout_seconds: number | null;
  };
  host_ceilings: WorkspaceRuntimeHostCeilings;
  updated_at: string | null;
}

export interface WorkspaceRuntimeSettingsResponse {
  settings: WorkspaceRuntimeSettings;
  workspace_telemetry: {
    running_jobs: number;
    queued_jobs: number;
    completed_24h: number;
    failed_24h: number;
    total_documents: number;
    ready_documents: number;
    python_reachable: boolean;
  };
}

export type BackupProviderType =
  | "cloudflare_r2"
  | "aws_s3"
  | "gcs"
  | "backblaze_b2"
  | "custom_s3";

export interface BackupProviderCatalogItem {
  id: BackupProviderType;
  name: string;
  description: string;
  requires_endpoint: boolean;
  default_region: string;
  credential_fields: string[];
}

export interface BackupTarget {
  id: string;
  name: string;
  provider: BackupProviderType;
  bucket: string;
  region: string;
  endpoint_url: string | null;
  path_prefix: string;
  force_path_style: boolean;
  credentials_hint: string | null;
  retention_max_backups: number;
  include_storage_files: boolean;
  schedule_enabled: boolean;
  schedule_interval_hours: number | null;
  next_scheduled_run_at: string | null;
  is_default: boolean;
  last_tested_at: string | null;
  last_test_status: "untested" | "ok" | "error";
  last_test_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface BackupRun {
  id: string;
  target_id: string;
  target_name?: string;
  target_provider?: BackupProviderType;
  target_bucket?: string;
  status: "running" | "completed" | "failed";
  trigger_type: "manual" | "scheduled";
  triggered_by: string | null;
  snapshot_prefix: string | null;
  schema_bytes?: number;
  record_counts?: Record<string, number>;
  data_bytes: number;
  storage_bytes: number;
  total_bytes: number;
  pruned_snapshots: string[];
  error_message: string | null;
  started_at: string;
  completed_at: string | null;
}

export interface BackupSnapshotFile {
  key: string;
  name: string;
  size_bytes: number;
}

export interface BackupSnapshot {
  snapshot_id: string;
  prefix: string;
  created_at: string | null;
  file_count: number;
  total_bytes: number;
  files: BackupSnapshotFile[];
}

export interface WorkspaceAuditLogEntry {
  id: string;
  workspace_id: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_type: "user" | "api_key" | "system";
  api_key_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string | null;
  summary: string;
  diff_metadata: Record<string, unknown>;
  ip_address: string | null;
  request_id: string | null;
  created_at: string;
}

export interface WorkspaceAuditLogPage {
  workspace_id: string;
  total: number;
  limit: number;
  offset: number;
  entries: WorkspaceAuditLogEntry[];
}

export type EvalRunMode = "retrieval_only" | "full_rag";
export type EvalRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface EvalDataset {
  id: string;
  workspace_id: string;
  kb_id: string;
  name: string;
  description: string;
  created_by: string | null;
  case_count: number;
  latest_run_status?: EvalRunStatus | null;
  latest_run_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface EvalCase {
  id: string;
  workspace_id: string;
  dataset_id: string;
  question: string;
  expected_answer: string | null;
  expected_document_ids: string[];
  expected_pages: number[];
  expect_abstention: boolean;
  metadata_filter: MetadataFilterExpr | null;
  tags: string[];
  created_at: string;
  updated_at: string;
}

export interface EvalConfigOverrides {
  llm_connection_id?: string | null;
  judge_llm_connection_id?: string | null;
  system_prompt?: string;
  retrieval_config?: Partial<RetrievalConfig>;
  prompt_config?: Partial<PromptConfig>;
  generation_config?: Partial<GenerationConfig>;
  guardrail_config?: Partial<GuardrailConfig>;
}

export interface EvalAggregateMetrics {
  total_cases?: number;
  completed_cases?: number;
  error_cases?: number;
  recall_at_k?: number | null;
  mrr?: number | null;
  ndcg?: number | null;
  citation_hit_rate?: number | null;
  abstention_accuracy?: number | null;
  faithfulness?: number | null;
  answer_relevancy?: number | null;
  answer_correctness?: number | null;
  p50_latency_ms?: number;
  p95_latency_ms?: number;
  total_input_tokens?: number;
  total_output_tokens?: number;
}

export interface EvalRun {
  id: string;
  workspace_id: string;
  kb_id: string;
  dataset_id: string;
  dataset_name?: string;
  baseline_run_id: string | null;
  name: string;
  mode: EvalRunMode;
  status: EvalRunStatus;
  index_version: number;
  llm_connection_id: string | null;
  llm_connection_name?: string | null;
  judge_llm_connection_id: string | null;
  judge_llm_connection_name?: string | null;
  config_snapshot: Record<string, unknown>;
  total_cases: number;
  completed_cases: number;
  aggregate_metrics: EvalAggregateMetrics;
  error_message: string | null;
  created_by: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EvalCaseResult {
  id: string;
  workspace_id: string;
  run_id: string;
  case_id: string;
  question: string;
  generated_answer: string | null;
  abstained: boolean;
  retrieved_chunks: Array<{
    chunk_id: string;
    document_id: string;
    filename: string;
    page_number?: number | null;
    similarity?: number;
    rerank_score?: number | null;
    content?: string;
  }>;
  citations: CitationItem[];
  recall_at_k: number | null;
  mrr: number | null;
  ndcg: number | null;
  citation_hit: boolean | null;
  abstention_correct: boolean | null;
  faithfulness_score: number | null;
  answer_relevancy_score: number | null;
  answer_correctness_score: number | null;
  judge_rationale: Record<string, string>;
  stage_timings_ms: Record<string, number>;
  latency_ms: number;
  input_tokens: number;
  output_tokens: number;
  error_message: string | null;
  created_at: string;
}

export interface EvalComparisonDelta {
  recall_at_k: number | null;
  mrr: number | null;
  ndcg: number | null;
  citation_hit_rate: number | null;
  abstention_accuracy: number | null;
  faithfulness: number | null;
  answer_relevancy: number | null;
  answer_correctness: number | null;
  p50_latency_ms: number;
  p95_latency_ms: number;
  total_tokens: number;
}

export type EvalDiffClassification = "improved" | "regressed" | "unchanged";

export interface EvalComparisonCaseDiff {
  case_id: string;
  question: string;
  expect_abstention: boolean;
  classification: EvalDiffClassification;
  reasons: string[];
  run_a: EvalCaseResult | null;
  run_b: EvalCaseResult | null;
}

export interface EvalComparisonResponse {
  run_a: EvalRun;
  run_b: EvalRun;
  deltas: EvalComparisonDelta;
  summary: {
    total_compared: number;
    improved_count: number;
    regressed_count: number;
    unchanged_count: number;
  };
  cases: EvalComparisonCaseDiff[];
}

// Phase 13: Team Pipeline Operations, Query Traces, Evaluations Hub & Presence

export type PipelineJobType = "ingest_document" | "reindex_kb" | "run_eval";
export type PipelineJobStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface PipelineJob {
  id: string;
  workspace_id: string;
  kb_id: string;
  kb_name: string | null;
  kb_status?: string | null;
  document_id: string | null;
  document_filename: string | null;
  document_status: string | null;
  eval_run_id: string | null;
  eval_run_name: string | null;
  eval_run_status: string | null;
  eval_completed_cases: number | null;
  eval_total_cases: number | null;
  job_type: PipelineJobType;
  status: PipelineJobStatus;
  retryable?: boolean;
  target_name: string;
  progress: number | null;
  attempts: number;
  max_attempts: number;
  last_error: string | null;
  warnings: string[];
  actor_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface PipelineGpuQueueStatus {
  active_queries: number;
  queued_queries: number;
  max_concurrent: number;
  offline: boolean;
}

export interface PipelineJobsSummary {
  active_count: number;
  queued_count: number;
  running_count: number;
  failed_24h_count: number;
  retryable_failed_count?: number;
  gpu_queue: PipelineGpuQueueStatus;
}

export interface PipelineJobsListResponse {
  jobs: PipelineJob[];
  total: number;
  limit: number;
  offset: number;
}

export interface SemanticCacheKbSummary {
  kb_id: string;
  kb_name: string;
  active_entries: number;
  expired_entries: number;
  total_hits: number;
  last_hit_at: string | null;
}

export interface SemanticCacheSummaryResponse {
  total_active_entries: number;
  total_expired_entries: number;
  total_hits: number;
  kbs: SemanticCacheKbSummary[];
}

export type TraceOutcome = "ok" | "abstained" | "guardrail_blocked" | "error";

export interface QueryTraceItem {
  id: string;
  workspace_id: string;
  kb_id: string | null;
  kb_name: string | null;
  event_type: "retrieve" | "chat_completion";
  source: "playground" | "api";
  api_key_id: string | null;
  api_key_name: string | null;
  api_key_prefix: string | null;
  provider: string | null;
  model_id: string | null;
  input_tokens: number;
  output_tokens: number;
  latency_ms: number;
  grounding_score: number | null;
  stage_timings_ms: Record<string, number> | null;
  cache_hit: boolean;
  queried_kb_ids: string[];
  query_preview: string | null;
  response_preview: string | null;
  abstained: boolean;
  guardrail_blocked: boolean;
  abstention_reason: string | null;
  error_code: string | null;
  outcome: TraceOutcome;
  session_id: string | null;
  user_id: string | null;
  actor_name: string | null;
  citations_count: number;
  created_at: string;
}

export interface QueryTraceDetail extends QueryTraceItem {
  queried_kbs: Array<{ id: string; name: string }>;
  session_accessible: boolean;
}

export interface QueryTracesSummary {
  total: number;
  cache_hit_rate_pct: number;
  abstained_count: number;
  blocked_count: number;
  error_count: number;
  p95_latency_ms: number | null;
}

export interface QueryTracesListResponse {
  traces: QueryTraceItem[];
  total: number;
  limit: number;
  offset: number;
  summary: QueryTracesSummary;
}

export interface EvalHubScorecardMetrics {
  run_id: string;
  name: string;
  dataset_id: string;
  dataset_name: string | null;
  mode: EvalRunMode;
  completed_at: string;
  recall_at_k: number | null;
  mrr: number | null;
  ndcg: number | null;
  citation_hit_rate: number | null;
  abstention_accuracy: number | null;
  faithfulness: number | null;
  answer_relevancy: number | null;
  answer_correctness: number | null;
  p95_latency_ms: number | null;
}

export interface EvalHubKbScorecard {
  kb_id: string;
  kb_name: string;
  dataset_count: number;
  case_count: number;
  completed_run_count: number;
  latest_run: EvalHubScorecardMetrics | null;
  previous_run_id: string | null;
  deltas: {
    recall_delta: number | null;
    mrr_delta: number | null;
    faithfulness_delta: number | null;
    correctness_delta: number | null;
    p95_latency_delta: number | null;
  };
}

export interface EvalHubRunItem {
  id: string;
  workspace_id: string;
  kb_id: string;
  kb_name: string;
  dataset_id: string;
  dataset_name: string | null;
  name: string;
  mode: EvalRunMode;
  status: EvalRunStatus;
  index_version: number;
  total_cases: number;
  completed_cases: number;
  aggregate_metrics: EvalAggregateMetrics;
  error_message: string | null;
  llm_connection_name: string | null;
  creator_name: string | null;
  started_at: string | null;
  completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface EvalHubDatasetSummary {
  id: string;
  kb_id: string;
  kb_name: string;
  name: string;
  description: string;
  case_count: number;
}

export interface EvalHubOverviewResponse {
  kpis: {
    total_kbs: number;
    evaluated_kbs: number;
    active_runs: number;
    avg_faithfulness: number | null;
    avg_recall_at_k: number | null;
  };
  kb_scorecards: EvalHubKbScorecard[];
  runs: EvalHubRunItem[];
  total_runs: number;
  limit: number;
  offset: number;
  datasets: EvalHubDatasetSummary[];
}

export interface WorkspaceOnlineMember {
  user_id: string;
  full_name: string;
  avatar_url: string | null;
  role: WorkspaceRole;
  current_view: string;
  last_seen_sec: number;
  is_current_user: boolean;
}

export interface WorkspacePresenceResponse {
  online_count: number;
  members: WorkspaceOnlineMember[];
}

export type DocumentFreshnessStatus = "active" | "expiring_soon" | "expired" | "archived";

export interface WorkspaceFreshnessKpis {
  total_documents: number;
  ready_count: number;
  expiring_soon_count: number;
  expired_count: number;
  error_count: number;
  ocr_warnings_count: number;
  archived_count: number;
}

export interface WorkspaceDocumentHubRow {
  id: string;
  workspace_id: string;
  kb_id: string;
  kb_name: string;
  filename: string;
  mime_type: string | null;
  file_size_bytes: number;
  status: string;
  progress: number;
  chunk_count: number;
  token_count: number;
  error_message: string | null;
  lifecycle_status: "active" | "archived";
  freshness_status: DocumentFreshnessStatus;
  effective_date: string | null;
  expires_at: string | null;
  detected_language: string | null;
  tags: Record<string, unknown>;
  allowed_groups: string[];
  warnings: string[];
  uploader_name: string | null;
  created_at: string;
  updated_at: string;
}

export interface WorkspaceDocumentsOverviewResponse {
  kpis: WorkspaceFreshnessKpis;
  documents: WorkspaceDocumentHubRow[];
  total: number;
  limit: number;
  offset: number;
  expiring_days: number;
}

export type TaxonomyEntryType = "tag_key" | "acl_group";

export interface WorkspaceTaxonomyEntry {
  id: string;
  workspace_id: string;
  entry_type: TaxonomyEntryType;
  key: string;
  label: string;
  description: string;
  allowed_values: string[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export type BlueprintCategory =
  | "general"
  | "support"
  | "legal"
  | "engineering"
  | "compliance"
  | "hr";

export interface PipelineBlueprint {
  id: string;
  workspace_id: string;
  name: string;
  description: string;
  category: BlueprintCategory;
  config: Record<string, unknown>;
  source_kb_id: string | null;
  source_kb_name?: string | null;
  created_by: string | null;
  creator_name?: string | null;
  created_at: string;
  updated_at: string;
}

export interface KbConfigVersion {
  id: string;
  workspace_id: string;
  kb_id: string;
  version_number: number;
  change_summary: string;
  blueprint_id: string | null;
  blueprint_name?: string | null;
  config_snapshot: Record<string, unknown>;
  created_by: string | null;
  creator_name?: string | null;
  created_at: string;
}

export interface KbConfigDiffChange {
  path: string;
  before: unknown;
  after: unknown;
  kind: "added" | "removed" | "changed";
}

export interface KbConfigDiffResponse {
  from_version: {
    id: string;
    version_number: number;
    change_summary: string;
    created_at: string;
  };
  to_version: {
    id: string;
    version_number: number;
    change_summary: string;
    created_at: string;
  };
  changes: KbConfigDiffChange[];
}

export type WebhookEventType =
  | "document.ready"
  | "document.failed"
  | "kb.reindexed"
  | "eval.completed"
  | "eval.regressed"
  | "alert.triggered"
  | "webhook.test";

export interface WorkspaceWebhook {
  id: string;
  workspace_id: string;
  name: string;
  target_url: string;
  secret_hint: string;
  subscribed_events: WebhookEventType[];
  is_enabled: boolean;
  last_status_code: number | null;
  last_delivered_at: string | null;
  last_error: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookDelivery {
  id: string;
  workspace_id: string;
  webhook_id: string;
  webhook_name?: string;
  target_url?: string;
  event_type: string;
  event_id: string;
  payload: Record<string, unknown>;
  status: "pending" | "delivered" | "failed";
  attempt_count: number;
  max_attempts: number;
  http_status: number | null;
  response_preview: string | null;
  error_message: string | null;
  latency_ms: number | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
}

export type AlertRuleType =
  | "document_failed"
  | "document_expiring"
  | "eval_regressed"
  | "kb_reindexed"
  | "rate_limit_spike";

export type AlertChannelType = "webhook" | "slack" | "teams" | "discord" | "email";

export interface WorkspaceAlertRule {
  id: string;
  workspace_id: string;
  name: string;
  rule_type: AlertRuleType;
  channel_type: AlertChannelType;
  webhook_id: string | null;
  channel_target_hint: string | null;
  threshold_config: Record<string, unknown>;
  is_enabled: boolean;
  last_triggered_at: string | null;
  trigger_count: number;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

// Phase 15: Remote Cloud Embedding Compute Offload

export type EmbeddingComputeProviderType =
  | "huggingface_tei"
  | "runpod_serverless"
  | "modal_endpoint"
  | "cloudflare_workers_ai"
  | "openai_compatible"
  | "vectraforge_worker"
  | "custom_http";

export type EmbeddingComputeMode = "local_only" | "offload_all_local" | "offload_selected";
export type WorkspaceEmbeddingComputeMode = "inherit_platform" | EmbeddingComputeMode;
export type EmbeddingComputeFallbackPolicy = "fail_closed" | "fallback_to_local";

export interface EmbeddingComputeProviderField {
  key: string;
  label: string;
  type: "text" | "password" | "number" | "boolean" | "select" | "json";
  required?: boolean;
  placeholder?: string;
  help?: string;
  default_value?: unknown;
  options?: Array<{ value: string; label: string }>;
}

export interface EmbeddingComputeProviderCatalogItem {
  id: EmbeddingComputeProviderType;
  name: string;
  description: string;
  endpoint_placeholder: string;
  endpoint_required: boolean;
  default_endpoint_url?: string | null;
  default_auth_header_name: string;
  default_auth_header_prefix: string;
  requires_api_key: boolean;
  default_max_batch_size: number;
  default_max_concurrent_requests: number;
  default_read_timeout_seconds: number;
  config_fields: EmbeddingComputeProviderField[];
  supports_worker_quickstart: boolean;
}

export interface EmbeddingComputeTarget {
  id: string;
  name: string;
  provider: EmbeddingComputeProviderType;
  endpoint_url: string;
  credentials_hint: string | null;
  auth_header_name: string;
  auth_header_prefix: string;
  custom_headers: Record<string, string>;
  provider_config: Record<string, unknown>;
  model_overrides: Record<string, string>;
  max_batch_size: number;
  max_concurrent_requests: number;
  connect_timeout_seconds: number;
  read_timeout_seconds: number;
  is_enabled: boolean;
  last_tested_at: string | null;
  last_test_status: "untested" | "ok" | "error";
  last_test_error: string | null;
  last_probe_latency_ms: number | null;
  verified_models: Record<string, { dimensions?: number; latency_ms?: number; tested_at?: string }>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export interface EmbeddingComputeRoute {
  model_id: string;
  target_id: string;
  remote_model_id: string | null;
  updated_by: string | null;
  updated_at: string;
}

export interface EmbeddingComputeCircuitStatus {
  target_id: string;
  state: "closed" | "open" | "half_open";
  consecutive_failures: number;
  cooldown_remaining_seconds: number;
  last_error: string | null;
  total_requests: number;
  total_failures: number;
}

export interface EmbeddingComputeTelemetry {
  workspace_id?: string | null;
  mode: WorkspaceEmbeddingComputeMode;
  default_target_id: string | null;
  fallback_policy: EmbeddingComputeFallbackPolicy;
  targets_count: number;
  enabled_targets_count: number;
  routes_count: number;
  fallback_activations: number;
  circuits: EmbeddingComputeCircuitStatus[];
}

export interface EmbeddingComputeStateResponse {
  embedding_compute_mode: WorkspaceEmbeddingComputeMode;
  default_embedding_compute_target_id: string | null;
  embedding_compute_fallback_policy: EmbeddingComputeFallbackPolicy;
  platform_default_mode?: EmbeddingComputeMode;
  platform_default_fallback_policy?: EmbeddingComputeFallbackPolicy;
  targets: EmbeddingComputeTarget[];
  routes: EmbeddingComputeRoute[];
  local_catalog_models: EmbeddingModel[];
  live_telemetry: EmbeddingComputeTelemetry | null;
  python_reachable: boolean;
}

export interface EmbeddingComputeProbeResult {
  ok: boolean;
  provider: EmbeddingComputeProviderType;
  catalog_model_id: string;
  remote_model_id: string;
  latency_ms: number;
  discovered_dimensions: number | null;
  expected_dimensions: number | null;
  dimension_match: boolean;
  worker_device: string | null;
  worker_gpu_name: string | null;
  error_code: string | null;
  error: string | null;
  target?: EmbeddingComputeTarget;
}

export interface EmbeddingComputeTargetInput {
  name: string;
  provider: EmbeddingComputeProviderType;
  endpoint_url: string;
  api_key?: string;
  auth_header_name?: string;
  auth_header_prefix?: string;
  custom_headers?: Record<string, string>;
  provider_config?: Record<string, unknown>;
  model_overrides?: Record<string, string>;
  max_batch_size?: number;
  max_concurrent_requests?: number;
  connect_timeout_seconds?: number;
  read_timeout_seconds?: number;
  is_enabled?: boolean;
}
