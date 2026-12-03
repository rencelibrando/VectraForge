import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';

const router = express.Router();

const CACHE_TTL_MS = 10_000;
const MAX_CACHE_ENTRIES = 200;
const overviewCache = new Map();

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
  if (overviewCache.size >= MAX_CACHE_ENTRIES) {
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
 * Builds the strictly workspace-isolated `WorkspaceAnalyticsOverviewResponse` payload.
 *
 * @param {{ workspaceId: string, daysKey: '7'|'30'|'all', daysInt: number|null, kbId: string|null, source: 'all'|'playground'|'api' }} opts
 */
export async function buildWorkspaceAnalyticsOverview({
  workspaceId,
  daysKey = '30',
  daysInt = 30,
  kbId = null,
  source = 'all',
}) {
  // 1. Knowledge bases, active-version chunk counts, embedding dims & NLI count
  const kbStatsSql = `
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
    ),
    doc_counts AS (
      SELECT
        d.kb_id,
        COUNT(*)::int AS document_count,
        COUNT(*) FILTER (WHERE d.status = 'ready')::int AS ready_documents,
        COUNT(*) FILTER (WHERE d.status IN ('queued', 'extracting', 'chunking', 'embedding'))::int AS processing_documents,
        COUNT(*) FILTER (WHERE d.status = 'error')::int AS error_documents
      FROM public.kb_documents d
      JOIN scoped_kbs k ON k.id = d.kb_id
      WHERE d.workspace_id = $1::uuid
      GROUP BY d.kb_id
    ),
    chunk_counts AS (
      SELECT
        c.kb_id,
        COUNT(*)::int AS chunk_count
      FROM public.document_chunks c
      JOIN scoped_kbs k
        ON k.id = c.kb_id
       AND c.index_version = k.active_index_version
      WHERE c.workspace_id = $1::uuid
      GROUP BY c.kb_id
    ),
    query_counts AS (
      SELECT
        u.kb_id,
        COUNT(*)::int AS query_count,
        ROUND(AVG(u.latency_ms))::int AS avg_latency_ms
      FROM public.usage_events u
      WHERE u.workspace_id = $1::uuid
        AND u.event_type IN ('retrieve', 'chat_completion')
        AND ($2::uuid IS NULL OR u.kb_id = $2::uuid)
        AND ($3::int IS NULL OR u.created_at >= NOW() - make_interval(days => $3::int))
        AND (
          $4::text = 'all'
          OR ($4::text = 'playground' AND u.api_key_id IS NULL)
          OR ($4::text = 'api' AND u.api_key_id IS NOT NULL)
        )
      GROUP BY u.kb_id
    )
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
      COALESCE(cc.chunk_count, 0)::int AS chunk_count,
      COALESCE(qc.query_count, 0)::int AS query_count,
      qc.avg_latency_ms
    FROM scoped_kbs k
    LEFT JOIN doc_counts dc ON dc.kb_id = k.id
    LEFT JOIN chunk_counts cc ON cc.kb_id = k.id
    LEFT JOIN query_counts qc ON qc.kb_id = k.id
    ORDER BY COALESCE(qc.query_count, 0) DESC, COALESCE(cc.chunk_count, 0) DESC, k.name ASC
  `;

  // 2. Usage event summary (queries, Playground vs /v1 split, p50/p95 latency, tokens, grounding)
  const usageSummarySql = `
    WITH filtered AS (
      SELECT
        event_type,
        api_key_id,
        input_tokens,
        output_tokens,
        latency_ms,
        CASE
          WHEN grounding_score IS NULL THEN NULL
          WHEN grounding_score <= 1 THEN grounding_score * 100.0
          ELSE grounding_score
        END AS norm_grounding
      FROM public.usage_events
      WHERE workspace_id = $1::uuid
        AND ($2::uuid IS NULL OR kb_id = $2::uuid)
        AND ($3::int IS NULL OR created_at >= NOW() - make_interval(days => $3::int))
        AND (
          $4::text = 'all'
          OR ($4::text = 'playground' AND api_key_id IS NULL)
          OR ($4::text = 'api' AND api_key_id IS NOT NULL)
        )
    )
    SELECT
      COUNT(*) FILTER (WHERE event_type IN ('retrieve', 'chat_completion'))::int AS total_queries,
      COUNT(*) FILTER (WHERE event_type IN ('retrieve', 'chat_completion') AND api_key_id IS NULL)::int AS playground_queries,
      COUNT(*) FILTER (WHERE event_type IN ('retrieve', 'chat_completion') AND api_key_id IS NOT NULL)::int AS api_queries,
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
  `;

  // 3. Connected LLMs & active API keys for the workspace
  const infraCountsSql = `
    SELECT
      (SELECT COUNT(*)::int FROM public.llm_connections WHERE workspace_id = $1::uuid) AS connected_llms,
      (SELECT COUNT(*)::int FROM public.api_keys
        WHERE workspace_id = $1::uuid
          AND revoked_at IS NULL
          AND (expires_at IS NULL OR expires_at > NOW())) AS active_api_keys
  `;

  // 4. Query volume timeline (zero-filled series when days=7 or 30; auto day/week on all)
  const timelineSql = `
    WITH bounds AS (
      SELECT
        (
          SELECT MIN(created_at AT TIME ZONE 'UTC')
          FROM public.usage_events
          WHERE workspace_id = $1::uuid
            AND event_type IN ('retrieve', 'chat_completion')
            AND ($2::uuid IS NULL OR kb_id = $2::uuid)
            AND (
              $4::text = 'all'
              OR ($4::text = 'playground' AND api_key_id IS NULL)
              OR ($4::text = 'api' AND api_key_id IS NOT NULL)
            )
        ) AS earliest_utc,
        (NOW() AT TIME ZONE 'UTC') AS now_utc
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
    agg AS (
      SELECT
        date_trunc(c.granularity, u.created_at AT TIME ZONE 'UTC') AS bucket,
        COUNT(*) FILTER (WHERE u.api_key_id IS NULL)::int AS playground_queries,
        COUNT(*) FILTER (WHERE u.api_key_id IS NOT NULL)::int AS api_queries,
        COUNT(*) FILTER (WHERE u.event_type = 'retrieve')::int AS retrieve_calls,
        COUNT(*) FILTER (WHERE u.event_type = 'chat_completion')::int AS chat_calls
      FROM public.usage_events u
      CROSS JOIN cfg c
      WHERE u.workspace_id = $1::uuid
        AND u.event_type IN ('retrieve', 'chat_completion')
        AND ($2::uuid IS NULL OR u.kb_id = $2::uuid)
        AND ($3::int IS NULL OR u.created_at >= NOW() - make_interval(days => $3::int))
        AND (
          $4::text = 'all'
          OR ($4::text = 'playground' AND u.api_key_id IS NULL)
          OR ($4::text = 'api' AND u.api_key_id IS NOT NULL)
        )
      GROUP BY 1
    )
    SELECT
      to_char(s.bucket, 'YYYY-MM-DD') AS date_key,
      s.granularity,
      COALESCE(a.playground_queries, 0)::int AS playground_queries,
      COALESCE(a.api_queries, 0)::int AS api_queries,
      COALESCE(a.retrieve_calls, 0)::int AS retrieve_calls,
      COALESCE(a.chat_calls, 0)::int AS chat_calls
    FROM series s
    LEFT JOIN agg a ON a.bucket = s.bucket
    ORDER BY s.bucket ASC
  `;

  // 5. Token consumption by provider / model
  const tokensByModelSql = `
    SELECT
      COALESCE(NULLIF(trim(provider), ''), 'unknown') AS provider,
      COALESCE(NULLIF(trim(model_id), ''), 'default') AS model_id,
      COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens,
      COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens,
      COUNT(*)::int AS request_count
    FROM public.usage_events
    WHERE workspace_id = $1::uuid
      AND ($2::uuid IS NULL OR kb_id = $2::uuid)
      AND ($3::int IS NULL OR created_at >= NOW() - make_interval(days => $3::int))
      AND (
        $4::text = 'all'
        OR ($4::text = 'playground' AND api_key_id IS NULL)
        OR ($4::text = 'api' AND api_key_id IS NOT NULL)
      )
      AND (input_tokens > 0 OR output_tokens > 0)
    GROUP BY 1, 2
    ORDER BY (COALESCE(SUM(input_tokens), 0) + COALESCE(SUM(output_tokens), 0)) DESC
    LIMIT 8
  `;

  // 6. Recent documents feed
  const recentDocsSql = `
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
    ORDER BY d.updated_at DESC
    LIMIT 8
  `;

  // 7. Recent playground sessions feed
  const recentSessionsSql = `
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
    ORDER BY s.created_at DESC
    LIMIT 6
  `;

  const scopedParams = [workspaceId, kbId, daysInt, source];

  const [
    kbStatsRes,
    usageRes,
    infraRes,
    timelineRes,
    tokensRes,
    recentDocsRes,
    recentSessionsRes,
  ] = await Promise.all([
    dbPool.query(kbStatsSql, scopedParams),
    dbPool.query(usageSummarySql, scopedParams),
    dbPool.query(infraCountsSql, [workspaceId]),
    dbPool.query(timelineSql, scopedParams),
    dbPool.query(tokensByModelSql, scopedParams),
    dbPool.query(recentDocsSql, [workspaceId, kbId]),
    dbPool.query(recentSessionsSql, [workspaceId, kbId]),
  ]);

  const kbRows = kbStatsRes.rows || [];
  let readyKbs = 0;
  let reindexingKbs = 0;
  let totalDocuments = 0;
  let readyDocuments = 0;
  let processingDocuments = 0;
  let errorDocuments = 0;
  let totalChunks = 0;
  let nliEnabledKbs = 0;
  const dimSet = new Set();

  const topKnowledgeBases = kbRows.map((row) => {
    if (row.status === 'reindexing') reindexingKbs += 1;
    else readyKbs += 1;
    if (row.nli_enabled) nliEnabledKbs += 1;

    const docCount = Number(row.document_count || 0);
    const readyCount = Number(row.ready_documents || 0);
    const procCount = Number(row.processing_documents || 0);
    const errCount = Number(row.error_documents || 0);
    const chunkCount = Number(row.chunk_count || 0);

    totalDocuments += docCount;
    readyDocuments += readyCount;
    processingDocuments += procCount;
    errorDocuments += errCount;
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
      query_count: Number(row.query_count || 0),
      avg_latency_ms:
        row.avg_latency_ms !== null && row.avg_latency_ms !== undefined
          ? Number(row.avg_latency_ms)
          : null,
    };
  });

  const usage = usageRes.rows[0] || {};
  const infra = infraRes.rows[0] || {};

  const finishedDocs = readyDocuments + errorDocuments;
  const ingestionSuccessRate =
    finishedDocs > 0 ? roundPct(readyDocuments, finishedDocs) : null;

  const ingestionHealth = {
    success_rate_percent: ingestionSuccessRate,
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

  const queryTimeline = (timelineRes.rows || []).map((row) => ({
    date: row.date_key,
    label: formatTimelineLabel(row.date_key, row.granularity),
    playground_queries: Number(row.playground_queries || 0),
    api_queries: Number(row.api_queries || 0),
    retrieve_calls: Number(row.retrieve_calls || 0),
    chat_calls: Number(row.chat_calls || 0),
  }));

  const tokensByModel = (tokensRes.rows || []).map((row) => ({
    provider: row.provider,
    model_id: row.model_id,
    input_tokens: Number(row.input_tokens || 0),
    output_tokens: Number(row.output_tokens || 0),
    request_count: Number(row.request_count || 0),
  }));

  const recentDocuments = (recentDocsRes.rows || []).map((row) => ({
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

  const recentSessions = (recentSessionsRes.rows || []).map((row) => ({
    id: row.id,
    kb_id: row.kb_id || null,
    kb_name: row.kb_name || null,
    llm_name: row.llm_name || null,
    title: row.title || 'New Playground Chat',
    created_at: row.created_at,
  }));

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
      total_chunks: totalChunks,
      embedding_dims: [...dimSet].sort((a, b) => a - b),
      total_queries: Number(usage.total_queries || 0),
      playground_queries: Number(usage.playground_queries || 0),
      api_queries: Number(usage.api_queries || 0),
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
      connected_llms: Number(infra.connected_llms || 0),
      active_api_keys: Number(infra.active_api_keys || 0),
      avg_grounding_score: groundingDistribution.avg_score,
      nli_enabled_kbs: nliEnabledKbs,
    },
    query_timeline: queryTimeline,
    tokens_by_model: tokensByModel,
    ingestion_health: ingestionHealth,
    top_knowledge_bases: topKnowledgeBases,
    grounding_distribution: groundingDistribution,
    recent_documents: recentDocuments,
    recent_sessions: recentSessions,
  };
}

// ============================================================================
// GET /api/analytics/overview?days=7|30|all&kb_id=<uuid>&source=all|playground|api
// Strictly workspace-isolated B2B RAG analytics endpoint
// ============================================================================
router.get(
  '/overview',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const workspaceId = req.workspaceId;
      const { daysKey, daysInt } = parseDays(req.query.days);
      const source = parseSource(req.query.source);
      const bypassCache = req.query.refresh === '1' || req.query.refresh === 'true';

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
      if (!bypassCache) {
        const cached = getCachedOverview(cacheKey);
        if (cached) {
          return res.json(cached);
        }
      }

      const payload = await buildWorkspaceAnalyticsOverview({
        workspaceId,
        daysKey,
        daysInt,
        kbId,
        source,
      });

      setCachedOverview(cacheKey, payload);
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
