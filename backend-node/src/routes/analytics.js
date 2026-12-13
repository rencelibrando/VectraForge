import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router();

const CACHE_TTL_MS = 30_000;
const REFRESH_COOLDOWN_MS = 5_000;
const MAX_CACHE_ENTRIES = 200;
const overviewCache = new Map();
const inFlightOverviews = new Map();
const lastRefreshTimestamps = new Map();

const analyticsRateLimiter = createInternalRateLimiter({
  routeKey: 'analytics-overview',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_ANALYTICS_RPM || '60', 10) || 60,
});

export function parseDays(raw) {
  const val = String(raw ?? '30').trim().toLowerCase();
  if (val === '7') return { daysKey: '7', daysInt: 7 };
  if (val === '30') return { daysKey: '30', daysInt: 30 };
  if (val === 'all') return { daysKey: 'all', daysInt: null };
  return { daysKey: '30', daysInt: 30 };
}

export function parseSource(raw) {
  const val = String(raw ?? 'all').trim().toLowerCase();
  if (val === 'playground') return 'playground';
  if (val === 'api') return 'api';
  return 'all';
}

export function roundPct(part, total) {
  if (!total || total <= 0 || !part) return 0;
  return Math.round((Number(part) / Number(total)) * 1000) / 10;
}

function getCachedOverview(cacheKey) {
  const entry = overviewCache.get(cacheKey);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    overviewCache.delete(cacheKey);
    return null;
  }
  return entry.data;
}

function setCachedOverview(cacheKey, data) {
  if (overviewCache.has(cacheKey)) {
    overviewCache.delete(cacheKey);
  } else if (overviewCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = overviewCache.keys().next().value;
    overviewCache.delete(oldestKey);
  }
  overviewCache.set(cacheKey, { data, expiresAt: Date.now() + CACHE_TTL_MS });
}

function formatTimelineLabel(isoDate, granularity) {
  const [y, m, d] = String(isoDate).split('-').map(Number);
  const dt = new Date(Date.UTC(y, (m || 1) - 1, d || 1));
  const short = dt.toLocaleDateString('en-US', {
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  return granularity === 'week' ? `Wk ${short}` : short;
}

/**
 * Builds the strictly workspace-isolated `WorkspaceAnalyticsOverviewResponse` payload
 * using 3 consolidated SQL queries (single scan of usage_events + KB metadata/docs + recent feeds).
 *
 * @param {{ workspaceId: string, daysKey: '7'|'30'|'all', daysInt: number|null, kbId: string|null, source: 'all'|'playground'|'api' }} opts
 */
export async function buildWorkspaceAnalyticsOverview({
  workspaceId,
  daysKey = '30',
  daysInt = 30,
  kbId = null,
  source = 'all',
  allowedKbIds = null,
}) {
  const scopedAllowedKbIds = Array.isArray(allowedKbIds) ? allowedKbIds : null;
  if (scopedAllowedKbIds && kbId && !scopedAllowedKbIds.includes(kbId)) {
    const err = new Error('This API key is not authorized to access the requested Knowledge Base.');
    err.status = 403;
    err.code = 'KB_ACCESS_DENIED';
    throw err;
  }

  // Query 1: Knowledge bases, document/chunk counters from kb_documents (avoids document_chunks scan),
  // and workspace infra counts (connected LLMs & active API keys)
  const kbAndInfraSql = `
    WITH scoped_kbs AS (
      SELECT
        kb.id,
        kb.name,
        kb.embedding_model_id,
        kb.embedding_dim,
        kb.active_index_version,
        kb.status,
        kb.reindex_progress,
        COALESCE((kb.retrieval_config->>'nli_grounding_enabled')::boolean, FALSE) AS nli_enabled
      FROM public.knowledge_bases kb
      WHERE kb.workspace_id = $1::uuid
        AND ($2::uuid IS NULL OR kb.id = $2::uuid)
        AND ($3::uuid[] IS NULL OR kb.id = ANY($3::uuid[]))
    ),
    doc_counts AS (
      SELECT
        d.kb_id,
        COUNT(*)::int AS document_count,
        COUNT(*) FILTER (WHERE d.status = 'ready')::int AS ready_documents,
        COUNT(*) FILTER (WHERE d.status IN ('queued', 'extracting', 'chunking', 'embedding'))::int AS processing_documents,
        COUNT(*) FILTER (WHERE d.status = 'error')::int AS error_documents,
        COUNT(*) FILTER (
          WHERE d.lifecycle_status = 'active'
            AND d.expires_at IS NOT NULL
            AND d.expires_at <= NOW()
        )::int AS expired_documents,
        COUNT(*) FILTER (
          WHERE d.lifecycle_status = 'active'
            AND d.expires_at IS NOT NULL
            AND d.expires_at > NOW()
            AND d.expires_at <= NOW() + INTERVAL '30 days'
        )::int AS expiring_soon_documents,
        COALESCE(SUM(d.chunk_count) FILTER (WHERE d.status = 'ready'), 0)::int AS chunk_count
      FROM public.kb_documents d
      JOIN scoped_kbs k ON k.id = d.kb_id
      WHERE d.workspace_id = $1::uuid
      GROUP BY d.kb_id
    ),
    kb_list AS (
      SELECT
        k.id AS kb_id,
        k.name,
        k.embedding_model_id,
        k.embedding_dim,
        k.active_index_version,
        k.status,
        k.reindex_progress,
        k.nli_enabled,
        COALESCE(dc.document_count, 0)::int AS document_count,
        COALESCE(dc.ready_documents, 0)::int AS ready_documents,
        COALESCE(dc.processing_documents, 0)::int AS processing_documents,
        COALESCE(dc.error_documents, 0)::int AS error_documents,
        COALESCE(dc.expired_documents, 0)::int AS expired_documents,
        COALESCE(dc.expiring_soon_documents, 0)::int AS expiring_soon_documents,
        COALESCE(dc.chunk_count, 0)::int AS chunk_count
      FROM scoped_kbs k
      LEFT JOIN doc_counts dc ON dc.kb_id = k.id
    )
    SELECT
      COALESCE((SELECT json_agg(kb_list) FROM kb_list), '[]'::json) AS kbs,
      (SELECT COUNT(*)::int FROM public.llm_connections WHERE workspace_id = $1::uuid) AS connected_llms,
      (SELECT COUNT(*)::int FROM public.api_keys
        WHERE workspace_id = $1::uuid
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > NOW())) AS active_api_keys
  `;

  // Query 2: Single materialized scan of scoped usage_events producing summary, per-KB query stats,
  // zero-filled timeline, and top-8 tokens by model
  const usageConsolidatedSql = `
    WITH filtered AS (
      SELECT
        kb_id,
        event_type,
        api_key_id,
        provider,
        model_id,
        input_tokens,
        output_tokens,
        latency_ms,
        stage_timings_ms,
        cache_hit,
        queried_kb_ids,
        created_at,
        CASE
          WHEN grounding_score IS NULL THEN NULL
          WHEN grounding_score <= 1 THEN grounding_score * 100.0
          ELSE grounding_score
        END AS norm_grounding
      FROM public.usage_events
      WHERE workspace_id = $1::uuid
        AND error_code IS NULL
        AND (
          $2::uuid IS NULL
          OR kb_id = $2::uuid
          OR (queried_kb_ids IS NOT NULL AND $2::uuid = ANY(queried_kb_ids))
        )
        AND (
          $5::uuid[] IS NULL
          OR kb_id = ANY($5::uuid[])
          OR (queried_kb_ids IS NOT NULL AND queried_kb_ids && $5::uuid[])
        )
        AND ($3::int IS NULL OR created_at >= NOW() - make_interval(days => $3::int))
        AND (
          $4::text = 'all'
          OR ($4::text = 'playground' AND api_key_id IS NULL)
          OR ($4::text = 'api' AND api_key_id IS NOT NULL)
        )
    ),
    summary_agg AS (
      SELECT
        COUNT(*) FILTER (WHERE event_type IN ('retrieve', 'chat_completion'))::int AS total_queries,
        COUNT(*) FILTER (WHERE event_type IN ('retrieve', 'chat_completion') AND api_key_id IS NULL)::int AS playground_queries,
        COUNT(*) FILTER (WHERE event_type IN ('retrieve', 'chat_completion') AND api_key_id IS NOT NULL)::int AS api_queries,
        COUNT(*) FILTER (WHERE event_type IN ('retrieve', 'chat_completion') AND cache_hit IS TRUE)::int AS cache_hits,
        ROUND((PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY latency_ms)
          FILTER (WHERE event_type IN ('retrieve', 'chat_completion') AND latency_ms > 0))::numeric)::int AS p50_latency_ms,
        ROUND((PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY latency_ms)
          FILTER (WHERE event_type IN ('retrieve', 'chat_completion') AND latency_ms > 0))::numeric)::int AS p95_latency_ms,
        COALESCE(SUM(input_tokens), 0)::bigint AS total_input_tokens,
        COALESCE(SUM(output_tokens), 0)::bigint AS total_output_tokens,
        COUNT(*) FILTER (WHERE norm_grounding IS NOT NULL)::int AS scored_count,
        ROUND(AVG(norm_grounding) FILTER (WHERE norm_grounding IS NOT NULL), 1) AS avg_grounding_score,
        COUNT(*) FILTER (WHERE norm_grounding IS NOT NULL AND norm_grounding >= 80)::int AS high_grounding,
        COUNT(*) FILTER (WHERE norm_grounding IS NOT NULL AND norm_grounding >= 60 AND norm_grounding < 80)::int AS medium_grounding,
        COUNT(*) FILTER (WHERE norm_grounding IS NOT NULL AND norm_grounding < 60)::int AS low_grounding
      FROM filtered
    ),
    stage_rows AS (
      SELECT
        kv.key AS stage,
        (kv.value)::numeric AS ms
      FROM filtered f
      CROSS JOIN LATERAL jsonb_each_text(COALESCE(f.stage_timings_ms, '{}'::jsonb)) kv
      WHERE f.event_type IN ('retrieve', 'chat_completion')
        AND f.stage_timings_ms IS NOT NULL
        AND kv.value ~ '^\d+$'
    ),
    stage_agg AS (
      SELECT
        stage,
        ROUND((PERCENTILE_CONT(0.50) WITHIN GROUP (ORDER BY ms))::numeric)::int AS p50_ms,
        ROUND((PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ms))::numeric)::int AS p95_ms,
        ROUND(AVG(ms))::int AS avg_ms,
        COUNT(*)::int AS sample_count
      FROM stage_rows
      GROUP BY stage
      ORDER BY p95_ms DESC, stage ASC
    ),
    per_kb_agg AS (
      SELECT
        kb_id,
        COUNT(*)::int AS query_count,
        ROUND(AVG(latency_ms))::int AS avg_latency_ms
      FROM filtered
      WHERE event_type IN ('retrieve', 'chat_completion')
        AND kb_id IS NOT NULL
      GROUP BY kb_id
    ),
    bounds AS (
      SELECT
        MIN(created_at AT TIME ZONE 'UTC') FILTER (WHERE event_type IN ('retrieve', 'chat_completion')) AS earliest_utc,
        (NOW() AT TIME ZONE 'UTC') AS now_utc
      FROM filtered
    ),
    cfg AS (
      SELECT
        CASE
          WHEN $3::int IS NOT NULL THEN 'day'
          WHEN earliest_utc IS NULL THEN 'day'
          WHEN EXTRACT(DAY FROM (now_utc - earliest_utc)) > 45 THEN 'week'
          ELSE 'day'
        END AS granularity,
        CASE
          WHEN $3::int IS NOT NULL THEN date_trunc('day', now_utc) - make_interval(days => ($3::int - 1))
          WHEN earliest_utc IS NULL THEN NULL
          WHEN EXTRACT(DAY FROM (now_utc - earliest_utc)) > 45 THEN date_trunc('week', earliest_utc)
          ELSE date_trunc('day', earliest_utc)
        END AS start_bucket,
        CASE
          WHEN $3::int IS NOT NULL THEN date_trunc('day', now_utc)
          WHEN earliest_utc IS NULL THEN NULL
          WHEN EXTRACT(DAY FROM (now_utc - earliest_utc)) > 45 THEN date_trunc('week', now_utc)
          ELSE date_trunc('day', now_utc)
        END AS end_bucket
      FROM bounds
    ),
    series AS (
      SELECT gs::timestamp AS bucket, c.granularity
      FROM cfg c,
           LATERAL generate_series(
             c.start_bucket,
             c.end_bucket,
             CASE WHEN c.granularity = 'week' THEN interval '1 week' ELSE interval '1 day' END
           ) gs
      WHERE c.start_bucket IS NOT NULL
    ),
    timeline_agg AS (
      SELECT
        date_trunc(c.granularity, f.created_at AT TIME ZONE 'UTC') AS bucket,
        COUNT(*) FILTER (WHERE f.api_key_id IS NULL)::int AS playground_queries,
        COUNT(*) FILTER (WHERE f.api_key_id IS NOT NULL)::int AS api_queries,
        COUNT(*) FILTER (WHERE f.event_type = 'retrieve')::int AS retrieve_calls,
        COUNT(*) FILTER (WHERE f.event_type = 'chat_completion')::int AS chat_calls
      FROM filtered f
      CROSS JOIN cfg c
      WHERE f.event_type IN ('retrieve', 'chat_completion')
      GROUP BY 1
    ),
    timeline_rows AS (
      SELECT
        to_char(s.bucket, 'YYYY-MM-DD') AS date_key,
        s.granularity,
        COALESCE(a.playground_queries, 0)::int AS playground_queries,
        COALESCE(a.api_queries, 0)::int AS api_queries,
        COALESCE(a.retrieve_calls, 0)::int AS retrieve_calls,
        COALESCE(a.chat_calls, 0)::int AS chat_calls
      FROM series s
      LEFT JOIN timeline_agg a ON a.bucket = s.bucket
      ORDER BY s.bucket ASC
    ),
    token_rows AS (
      SELECT
        COALESCE(NULLIF(trim(provider), ''), 'unknown') AS provider,
        COALESCE(NULLIF(trim(model_id), ''), 'default') AS model_id,
        COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
        COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
        COUNT(*)::int AS request_count
      FROM filtered
      WHERE input_tokens > 0 OR output_tokens > 0
      GROUP BY 1, 2
      ORDER BY (COALESCE(SUM(input_tokens), 0) + COALESCE(SUM(output_tokens), 0)) DESC
      LIMIT 8
    )
    SELECT
      (SELECT row_to_json(summary_agg) FROM summary_agg) AS summary,
      COALESCE((SELECT json_agg(per_kb_agg) FROM per_kb_agg), '[]'::json) AS per_kb,
      COALESCE((SELECT json_agg(timeline_rows) FROM timeline_rows), '[]'::json) AS timeline,
      COALESCE((SELECT json_agg(token_rows) FROM token_rows), '[]'::json) AS tokens_by_model,
      COALESCE((SELECT json_agg(stage_agg) FROM stage_agg), '[]'::json) AS stage_latency_breakdown
  `;

  // Query 3: Recent documents and recent playground sessions feeds combined
  const recentFeedsSql = `
    WITH recent_docs AS (
      SELECT
        d.id,
        d.kb_id,
        kb.name AS kb_name,
        d.filename,
        d.status,
        d.progress,
        d.chunk_count,
        CASE
          WHEN jsonb_typeof(d.metadata->'warnings') = 'array'
          THEN jsonb_array_length(d.metadata->'warnings')
          ELSE 0
        END::int AS warnings_count,
        d.updated_at
      FROM public.kb_documents d
      JOIN public.knowledge_bases kb
        ON kb.id = d.kb_id
       AND kb.workspace_id = d.workspace_id
      WHERE d.workspace_id = $1::uuid
        AND ($2::uuid IS NULL OR d.kb_id = $2::uuid)
        AND ($3::uuid[] IS NULL OR d.kb_id = ANY($3::uuid[]))
      ORDER BY d.updated_at DESC
      LIMIT 8
    ),
    recent_sessions AS (
      SELECT
        s.id,
        s.kb_id,
        kb.name AS kb_name,
        lc.name AS llm_name,
        s.title,
        s.created_at
      FROM public.chat_sessions s
      LEFT JOIN public.knowledge_bases kb
        ON kb.id = s.kb_id
       AND kb.workspace_id = s.workspace_id
      LEFT JOIN public.llm_connections lc
        ON lc.id = s.llm_connection_id
       AND lc.workspace_id = s.workspace_id
      WHERE s.workspace_id = $1::uuid
        AND ($2::uuid IS NULL OR s.kb_id = $2::uuid)
        AND ($3::uuid[] IS NULL OR s.kb_id = ANY($3::uuid[]))
      ORDER BY s.created_at DESC
      LIMIT 6
    )
    SELECT
      COALESCE((SELECT json_agg(recent_docs) FROM recent_docs), '[]'::json) AS recent_documents,
      COALESCE((SELECT json_agg(recent_sessions) FROM recent_sessions), '[]'::json) AS recent_sessions
  `;

  const scopedParams = [workspaceId, kbId, daysInt, source, scopedAllowedKbIds];

  const [kbAndInfraRes, usageConsolidatedRes, recentFeedsRes] = await Promise.all([
    dbPool.query(kbAndInfraSql, [workspaceId, kbId, scopedAllowedKbIds]),
    dbPool.query(usageConsolidatedSql, scopedParams),
    dbPool.query(recentFeedsSql, [workspaceId, kbId, scopedAllowedKbIds]),
  ]);

  const kbAndInfraRow = kbAndInfraRes.rows[0] || {};
  const usageConsolidatedRow = usageConsolidatedRes.rows[0] || {};
  const recentFeedsRow = recentFeedsRes.rows[0] || {};

  const kbRows = Array.isArray(kbAndInfraRow.kbs) ? kbAndInfraRow.kbs : [];
  const perKbMap = new Map();
  for (const item of Array.isArray(usageConsolidatedRow.per_kb) ? usageConsolidatedRow.per_kb : []) {
    perKbMap.set(String(item.kb_id), item);
  }

  let readyKbs = 0;
  let reindexingKbs = 0;
  let totalDocuments = 0;
  let readyDocuments = 0;
  let processingDocuments = 0;
  let errorDocuments = 0;
  let expiredDocuments = 0;
  let expiringSoonDocuments = 0;
  let totalChunks = 0;
  let nliEnabledKbs = 0;
  const dimSet = new Set();

  const topKnowledgeBases = kbRows
    .map((row) => {
      if (row.status === 'reindexing') reindexingKbs += 1;
      else readyKbs += 1;
      if (row.nli_enabled) nliEnabledKbs += 1;

      const docCount = Number(row.document_count || 0);
      const readyCount = Number(row.ready_documents || 0);
      const procCount = Number(row.processing_documents || 0);
      const errCount = Number(row.error_documents || 0);
      const expCount = Number(row.expired_documents || 0);
      const expSoonCount = Number(row.expiring_soon_documents || 0);
      const chunkCount = Number(row.chunk_count || 0);
      const qStats = perKbMap.get(String(row.kb_id)) || {};

      totalDocuments += docCount;
      readyDocuments += readyCount;
      processingDocuments += procCount;
      errorDocuments += errCount;
      expiredDocuments += expCount;
      expiringSoonDocuments += expSoonCount;
      totalChunks += chunkCount;
      if (row.embedding_dim) dimSet.add(Number(row.embedding_dim));

      return {
        kb_id: row.kb_id,
        name: row.name,
        embedding_model_id: row.embedding_model_id,
        embedding_dim: Number(row.embedding_dim),
        active_index_version: Number(row.active_index_version || 1),
        status: row.status,
        reindex_progress: Number(row.reindex_progress ?? 100),
        document_count: docCount,
        chunk_count: chunkCount,
        query_count: Number(qStats.query_count || 0),
        avg_latency_ms:
          qStats.avg_latency_ms !== null && qStats.avg_latency_ms !== undefined
            ? Number(qStats.avg_latency_ms)
            : null,
      };
    })
    .sort((a, b) => {
      if (b.query_count !== a.query_count) return b.query_count - a.query_count;
      if (b.chunk_count !== a.chunk_count) return b.chunk_count - a.chunk_count;
      return String(a.name).localeCompare(String(b.name));
    });

  const usage = usageConsolidatedRow.summary || {};

  const finishedDocs = readyDocuments + errorDocuments;
  const ingestionSuccessRate =
    finishedDocs > 0 ? roundPct(readyDocuments, finishedDocs) : null;

  const ingestionHealth = {
    success_rate_percent: ingestionSuccessRate,
    expired_documents: expiredDocuments,
    expiring_soon_documents: expiringSoonDocuments,
    stages: [
      {
        key: 'ready',
        label: 'Indexed & Ready',
        count: readyDocuments,
        share_percent: roundPct(readyDocuments, totalDocuments),
      },
      {
        key: 'processing',
        label: 'Processing Queue',
        count: processingDocuments,
        share_percent: roundPct(processingDocuments, totalDocuments),
      },
      {
        key: 'error',
        label: 'Failed / Error',
        count: errorDocuments,
        share_percent: roundPct(errorDocuments, totalDocuments),
      },
    ],
  };

  const scoredCount = Number(usage.scored_count || 0);
  const highGrounding = Number(usage.high_grounding || 0);
  const mediumGrounding = Number(usage.medium_grounding || 0);
  const lowGrounding = Number(usage.low_grounding || 0);

  const groundingDistribution = {
    scored_count: scoredCount,
    avg_score:
      usage.avg_grounding_score !== null && usage.avg_grounding_score !== undefined
        ? Number(usage.avg_grounding_score)
        : null,
    bands: [
      {
        key: 'high',
        label: 'Grounded (>= 80%)',
        count: highGrounding,
        share_percent: roundPct(highGrounding, scoredCount),
      },
      {
        key: 'medium',
        label: 'Moderate (60–79%)',
        count: mediumGrounding,
        share_percent: roundPct(mediumGrounding, scoredCount),
      },
      {
        key: 'low',
        label: 'Low / Warned (< 60%)',
        count: lowGrounding,
        share_percent: roundPct(lowGrounding, scoredCount),
      },
    ],
  };

  const timelineRows = Array.isArray(usageConsolidatedRow.timeline)
    ? usageConsolidatedRow.timeline
    : [];
  const queryTimeline = timelineRows.map((row) => ({
    date: row.date_key,
    label: formatTimelineLabel(row.date_key, row.granularity),
    playground_queries: Number(row.playground_queries || 0),
    api_queries: Number(row.api_queries || 0),
    retrieve_calls: Number(row.retrieve_calls || 0),
    chat_calls: Number(row.chat_calls || 0),
  }));

  const tokenRows = Array.isArray(usageConsolidatedRow.tokens_by_model)
    ? usageConsolidatedRow.tokens_by_model
    : [];
  const tokensByModel = tokenRows.map((row) => ({
    provider: row.provider,
    model_id: row.model_id,
    input_tokens: Number(row.input_tokens || 0),
    output_tokens: Number(row.output_tokens || 0),
    request_count: Number(row.request_count || 0),
  }));

  const recentDocs = Array.isArray(recentFeedsRow.recent_documents)
    ? recentFeedsRow.recent_documents
    : [];
  const recentDocuments = recentDocs.map((row) => ({
    id: row.id,
    kb_id: row.kb_id,
    kb_name: row.kb_name,
    filename: row.filename,
    status: row.status,
    progress: Number(row.progress || 0),
    chunk_count: Number(row.chunk_count || 0),
    warnings_count: Number(row.warnings_count || 0),
    updated_at: row.updated_at,
  }));

  const recentSess = Array.isArray(recentFeedsRow.recent_sessions)
    ? recentFeedsRow.recent_sessions
    : [];
  const recentSessions = recentSess.map((row) => ({
    id: row.id,
    kb_id: row.kb_id || null,
    kb_name: row.kb_name || null,
    llm_name: row.llm_name || null,
    title: row.title || 'New Playground Chat',
    created_at: row.created_at,
  }));

  const stageLatencyRows = Array.isArray(usageConsolidatedRow.stage_latency_breakdown)
    ? usageConsolidatedRow.stage_latency_breakdown
    : [];
  const stageLatencyBreakdown = stageLatencyRows.map((row) => ({
    stage: String(row.stage || ''),
    p50_ms: Number(row.p50_ms || 0),
    p95_ms: Number(row.p95_ms || 0),
    avg_ms: Number(row.avg_ms || 0),
    sample_count: Number(row.sample_count || 0),
  }));

  const totalQueriesCount = Number(usage.total_queries || 0);
  const cacheHitsCount = Number(usage.cache_hits || 0);

  return {
    workspace_id: workspaceId,
    days: daysKey,
    kb_id: kbId,
    source,
    generated_at: new Date().toISOString(),
    summary: {
      total_kbs: kbRows.length,
      ready_kbs: readyKbs,
      reindexing_kbs: reindexingKbs,
      total_documents: totalDocuments,
      ready_documents: readyDocuments,
      processing_documents: processingDocuments,
      error_documents: errorDocuments,
      expired_documents: expiredDocuments,
      expiring_soon_documents: expiringSoonDocuments,
      total_chunks: totalChunks,
      embedding_dims: [...dimSet].sort((a, b) => a - b),
      total_queries: totalQueriesCount,
      playground_queries: Number(usage.playground_queries || 0),
      api_queries: Number(usage.api_queries || 0),
      cache_hits: cacheHitsCount,
      cache_hit_rate:
        totalQueriesCount > 0 ? Math.round((cacheHitsCount / totalQueriesCount) * 1000) / 10 : null,
      p50_latency_ms:
        usage.p50_latency_ms !== null && usage.p50_latency_ms !== undefined
          ? Number(usage.p50_latency_ms)
          : null,
      p95_latency_ms:
        usage.p95_latency_ms !== null && usage.p95_latency_ms !== undefined
          ? Number(usage.p95_latency_ms)
          : null,
      total_input_tokens: Number(usage.total_input_tokens || 0),
      total_output_tokens: Number(usage.total_output_tokens || 0),
      connected_llms: Number(kbAndInfraRow.connected_llms || 0),
      active_api_keys: Number(kbAndInfraRow.active_api_keys || 0),
      avg_grounding_score: groundingDistribution.avg_score,
      nli_enabled_kbs: nliEnabledKbs,
    },
    stage_latency_breakdown: stageLatencyBreakdown,
    query_timeline: queryTimeline,
    tokens_by_model: tokensByModel,
    ingestion_health: ingestionHealth,
    top_knowledge_bases: topKnowledgeBases,
    grounding_distribution: groundingDistribution,
    recent_documents: recentDocuments,
    recent_sessions: recentSessions,
  };
}

// GET /api/analytics/overview?days=7|30|all&kb_id=<uuid>&source=all|playground|api
router.get(
  '/overview',
  requireAuth,
  requireWorkspaceRole(null),
  analyticsRateLimiter,
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceId;
      const { daysKey, daysInt } = parseDays(req.query.days);
      const source = parseSource(req.query.source);
      const wantsRefresh = req.query.refresh === '1' || req.query.refresh === 'true';

      let kbId = null;
      if (req.query.kb_id && String(req.query.kb_id).trim() !== '' && req.query.kb_id !== 'all') {
        const candidate = String(req.query.kb_id).trim();
        if (!isValidUuid(candidate)) {
          return res.status(400).json({
            error: 'kb_id must be a valid UUID.',
            code: 'INVALID_KB_ID',
          });
        }
        const kbCheck = await dbPool.query(
          `SELECT id FROM public.knowledge_bases
            WHERE id = $1::uuid AND workspace_id = $2::uuid
            LIMIT 1`,
          [candidate, workspaceId]
        );
        if (kbCheck.rows.length === 0) {
          return res.status(404).json({
            error: 'Knowledge Base not found in this workspace.',
            code: 'KB_NOT_FOUND',
          });
        }
        kbId = candidate;
      }

      const cacheKey = `${workspaceId}:${daysKey}:${kbId || 'all'}:${source}`;
      const now = Date.now();
      const cached = getCachedOverview(cacheKey);
      let allowBypass = false;
      if (wantsRefresh) {
        const lastRefresh = lastRefreshTimestamps.get(cacheKey) || 0;
        if (now - lastRefresh >= REFRESH_COOLDOWN_MS) {
          allowBypass = true;
          if (lastRefreshTimestamps.size > MAX_CACHE_ENTRIES) {
            lastRefreshTimestamps.clear();
          }
          lastRefreshTimestamps.set(cacheKey, now);
        }
      }

      if (cached && !allowBypass) {
        return res.json(cached);
      }

      // Single-flight deduplication coalesces concurrent cache misses per scope key
      let promise = inFlightOverviews.get(cacheKey);
      if (!promise) {
        promise = buildWorkspaceAnalyticsOverview({
          workspaceId,
          daysKey,
          daysInt,
          kbId,
          source,
        })
          .then((payload) => {
            setCachedOverview(cacheKey, payload);
            return payload;
          })
          .finally(() => {
            inFlightOverviews.delete(cacheKey);
          });
        inFlightOverviews.set(cacheKey, promise);
      }

      const payload = await promise;
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
