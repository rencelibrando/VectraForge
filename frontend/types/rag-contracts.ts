/**
 * VectraForge Strict TypeScript Data Contracts
 *
 * Mirrors Python Pydantic v2 contracts in `service-rag-python/schemas/contracts.py`
 * and multi-tenant B2B PostgreSQL schema models.
 */

// 1. Workspaces & Team RBAC

export type WorkspaceRole = "owner" | "admin" | "editor" | "viewer";
export type PlanTier = "starter" | "pro" | "enterprise";

export interface WorkspaceSettings {
  company_name?: string;
  default_llm_connection_id?: string | null;
  default_embedding_model_id?: string | null;
  default_system_prompt?: string | null;
  default_guardrail_preset?: string | null;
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
  is_ready?: boolean;
  is_downloaded?: boolean | null;
  readiness_reason?: string | null;
  connected_key_hint?: string | null;
  connection_id?: string | null;
  catalog_model_id?: string;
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

export interface EmbeddingModelsRuntimeInfo {
  embedding_device: string;
  allow_remote_code: boolean;
  hf_hub_offline: boolean;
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

export type ApiKeyScope = "retrieve" | "chat" | "documents:read" | "documents:write";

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
}

export interface ApiKeyListResponse {
  api_keys: ApiKeyRecord[];
}

export interface ApiKeyCreateResponse {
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
  schema_bytes: number;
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
