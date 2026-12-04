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
  readiness_reason?: string | null;
  connected_key_hint?: string | null;
  connection_id?: string | null;
  catalog_model_id?: string;
  metadata?: Record<string, unknown>;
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

export type ChunkingStrategy = "recursive" | "heading" | "sentence" | "fixed_words";
export type RerankerType = "none" | "cohere" | "jina" | "cross-encoder";
export type KnowledgeBaseStatus = "ready" | "reindexing";

export interface RetrievalConfig {
  top_k: number;
  vector_weight: number;
  fts_weight: number;
  rrf_k: number;
  min_similarity: number;
  reranker: RerankerType;
  rerank_enabled: boolean;
  nli_grounding_enabled: boolean;
  default_metadata_filter: Record<string, unknown> | null;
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
  retrieval_config: RetrievalConfig;
  system_prompt: string;
  prompt_config: PromptConfig;
  generation_config: GenerationConfig;
  guardrail_config: GuardrailConfig;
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

export interface KBDocumentMetadata {
  warnings?: string[];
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
  warnings?: string[];
  file_url?: string;
  latest_job_status?: string | null;
  latest_job_attempts?: number | null;
  created_at: string;
  updated_at: string;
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
}

export interface DocumentChunk {
  chunk_id: string;
  workspace_id: string;
  kb_id: string;
  document_id: string;
  index_version: number;
  chunk_index: number;
  content: string;
  token_count: number;
  metadata: Record<string, unknown>;
  embedding_model_id: string;
  embedding_dim: SupportedEmbeddingDim;
  embedding?: number[] | null;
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

export interface CitationItem {
  chunk_id: string;
  document_id: string;
  filename: string;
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
