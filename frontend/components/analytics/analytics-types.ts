export type AnalyticsDays = "7" | "30" | "all";
export type AnalyticsSource = "all" | "playground" | "api";

export interface WorkspaceAnalyticsSummary {
  total_kbs: number;
  ready_kbs: number;
  reindexing_kbs: number;
  total_documents: number;
  ready_documents: number;
  processing_documents: number;
  error_documents: number;
  expired_documents?: number;
  expiring_soon_documents?: number;
  total_chunks: number;
  embedding_dims: number[];
  total_queries: number;
  playground_queries: number;
  api_queries: number;
  cache_hits?: number;
  cache_hit_rate?: number | null;
  p50_latency_ms: number | null;
  p95_latency_ms: number | null;
  total_input_tokens: number;
  total_output_tokens: number;
  connected_llms: number;
  active_api_keys: number;
  avg_grounding_score: number | null;
  nli_enabled_kbs: number;
}

export interface QueryTimelinePoint {
  date: string;
  label: string;
  playground_queries: number;
  api_queries: number;
  retrieve_calls: number;
  chat_calls: number;
}

export interface ModelTokenUsageMetric {
  provider: string;
  model_id: string;
  input_tokens: number;
  output_tokens: number;
  request_count: number;
}

export interface IngestionStageMetric {
  key: "ready" | "processing" | "error";
  label: string;
  count: number;
  share_percent: number;
}

export interface IngestionHealthMetric {
  success_rate_percent: number | null;
  stages: IngestionStageMetric[];
}

export interface TopKnowledgeBaseMetric {
  kb_id: string;
  name: string;
  embedding_model_id: string;
  embedding_dim: number;
  active_index_version?: number;
  status: "ready" | "reindexing";
  reindex_progress: number;
  document_count: number;
  chunk_count: number;
  query_count: number;
  avg_latency_ms: number | null;
}

export interface GroundingBandMetric {
  key: "high" | "medium" | "low";
  label: string;
  count: number;
  share_percent: number;
}

export interface GroundingDistributionMetric {
  scored_count: number;
  avg_score: number | null;
  bands: GroundingBandMetric[];
}

export interface RecentDocumentFeedItem {
  id: string;
  kb_id: string;
  kb_name: string;
  filename: string;
  status: string;
  progress: number;
  chunk_count: number;
  warnings_count: number;
  updated_at: string;
}

export interface RecentSessionFeedItem {
  id: string;
  kb_id: string | null;
  kb_name: string | null;
  llm_name?: string | null;
  title: string;
  created_at: string;
}

export interface StageLatencyBreakdownItem {
  stage: string;
  p50_ms: number;
  p95_ms: number;
  avg_ms: number;
  sample_count: number;
}

export interface WorkspaceAnalyticsOverviewResponse {
  workspace_id: string;
  days: AnalyticsDays;
  kb_id: string | null;
  source: AnalyticsSource;
  generated_at: string;
  summary: WorkspaceAnalyticsSummary;
  stage_latency_breakdown?: StageLatencyBreakdownItem[];
  query_timeline: QueryTimelinePoint[];
  tokens_by_model: ModelTokenUsageMetric[];
  ingestion_health: IngestionHealthMetric;
  top_knowledge_bases: TopKnowledgeBaseMetric[];
  grounding_distribution: GroundingDistributionMetric;
  recent_documents: RecentDocumentFeedItem[];
  recent_sessions: RecentSessionFeedItem[];
}
