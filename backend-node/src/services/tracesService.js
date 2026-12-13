/**
 * Workspace-scoped Query Traces explorer service.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { dbPool } from './db.js';

const VALID_SOURCES = new Set(['all', 'playground', 'api']);
const VALID_EVENT_TYPES = new Set(['all', 'retrieve', 'chat_completion']);
const VALID_OUTCOMES = new Set(['all', 'ok', 'abstained', 'guardrail_blocked', 'error']);

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function clampLimit(raw, defaultValue = 25, max = 100) {
  const parsed = Number.parseInt(String(raw ?? defaultValue), 10);
  if (!Number.isInteger(parsed) || parsed < 1) return defaultValue;
  return Math.min(max, parsed);
}

function clampOffset(raw) {
  const parsed = Number.parseInt(String(raw ?? 0), 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0;
}

export function deriveTraceOutcome(row) {
  if (row.error_code) return 'error';
  if (row.guardrail_blocked) return 'guardrail_blocked';
  if (row.abstained) return 'abstained';
  return 'ok';
}

function normalizeGroundingScore(raw) {
  if (raw === null || raw === undefined) return null;
  const n = Number(raw);
  if (!Number.isFinite(n)) return null;
  return n <= 1 ? Math.round(n * 1000) / 10 : Math.round(n * 10) / 10;
}

function formatTraceRow(row) {
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    kb_id: row.kb_id || null,
    kb_name: row.kb_name || null,
    event_type: row.event_type,
    source: row.api_key_id ? 'api' : 'playground',
    api_key_id: row.api_key_id || null,
    api_key_name: row.api_key_name || null,
    api_key_prefix: row.api_key_prefix || null,
    provider: row.provider || null,
    model_id: row.model_id || null,
    input_tokens: Number(row.input_tokens || 0),
    output_tokens: Number(row.output_tokens || 0),
    latency_ms: Number(row.latency_ms || 0),
    grounding_score: normalizeGroundingScore(row.grounding_score),
    stage_timings_ms: row.stage_timings_ms || null,
    cache_hit: Boolean(row.cache_hit),
    queried_kb_ids: Array.isArray(row.queried_kb_ids) ? row.queried_kb_ids : [],
    query_preview: row.query_preview ?? null,
    response_preview: row.response_preview ?? null,
    abstained: Boolean(row.abstained),
    guardrail_blocked: Boolean(row.guardrail_blocked),
    abstention_reason: row.abstention_reason || null,
    error_code: row.error_code || null,
    outcome: deriveTraceOutcome(row),
    session_id: row.session_id || null,
    user_id: row.user_id || null,
    actor_name: row.actor_name || null,
    citations_count: Number(row.citations_count || 0),
    created_at: row.created_at,
  };
}

function buildTraceFilters(workspaceId, filters = {}, allowedKbIds = null) {
  const scopedIds = Array.isArray(allowedKbIds) ? allowedKbIds : null;
  const conditions = [
    'u.workspace_id = $1::uuid',
    "u.event_type IN ('retrieve', 'chat_completion')",
  ];
  const params = [workspaceId];

  if (scopedIds) {
    params.push(scopedIds);
    const p = `$${params.length}::uuid[]`;
    conditions.push(`(u.kb_id = ANY(${p}) OR (u.queried_kb_ids IS NOT NULL AND u.queried_kb_ids && ${p}))`);
  }

  const kbId = String(filters.kb_id || '').trim();
  if (kbId && kbId !== 'all') {
    if (!isValidUuid(kbId)) {
      throw httpError(400, 'kb_id must be a valid UUID.', 'INVALID_KB_ID');
    }
    if (scopedIds && !scopedIds.includes(kbId)) {
      throw httpError(403, 'This API key is not authorized to access the requested Knowledge Base.', 'KB_ACCESS_DENIED');
    }
    params.push(kbId);
    const p = `$${params.length}::uuid`;
    conditions.push(`(u.kb_id = ${p} OR (u.queried_kb_ids IS NOT NULL AND ${p} = ANY(u.queried_kb_ids)))`);
  }

  const source = String(filters.source || 'all').trim().toLowerCase();
  if (!VALID_SOURCES.has(source)) {
    throw httpError(400, `Invalid source filter '${source}'.`, 'INVALID_SOURCE');
  }
  if (source === 'playground') {
    conditions.push('u.api_key_id IS NULL');
  } else if (source === 'api') {
    conditions.push('u.api_key_id IS NOT NULL');
  }

  const apiKeyId = String(filters.api_key_id || '').trim();
  if (apiKeyId && apiKeyId !== 'all') {
    if (!isValidUuid(apiKeyId)) {
      throw httpError(400, 'api_key_id must be a valid UUID.', 'INVALID_API_KEY_ID');
    }
    params.push(apiKeyId);
    conditions.push(`u.api_key_id = $${params.length}::uuid`);
  }

  const eventType = String(filters.event_type || 'all').trim().toLowerCase();
  if (!VALID_EVENT_TYPES.has(eventType)) {
    throw httpError(400, `Invalid event_type filter '${eventType}'.`, 'INVALID_EVENT_TYPE');
  }
  if (eventType !== 'all') {
    params.push(eventType);
    conditions.push(`u.event_type = $${params.length}`);
  }

  const outcome = String(filters.outcome || 'all').trim().toLowerCase();
  if (!VALID_OUTCOMES.has(outcome)) {
    throw httpError(400, `Invalid outcome filter '${outcome}'.`, 'INVALID_OUTCOME');
  }
  if (outcome === 'error') {
    conditions.push('u.error_code IS NOT NULL');
  } else if (outcome === 'guardrail_blocked') {
    conditions.push('u.error_code IS NULL AND u.guardrail_blocked IS TRUE');
  } else if (outcome === 'abstained') {
    conditions.push('u.error_code IS NULL AND u.guardrail_blocked IS FALSE AND u.abstained IS TRUE');
  } else if (outcome === 'ok') {
    conditions.push('u.error_code IS NULL AND u.guardrail_blocked IS FALSE AND u.abstained IS FALSE');
  }

  const cacheHitRaw = String(filters.cache_hit || 'all').trim().toLowerCase();
  if (cacheHitRaw === 'true') {
    conditions.push('u.cache_hit IS TRUE');
  } else if (cacheHitRaw === 'false') {
    conditions.push('u.cache_hit IS FALSE');
  } else if (cacheHitRaw && cacheHitRaw !== 'all') {
    throw httpError(400, `Invalid cache_hit filter '${cacheHitRaw}'.`, 'INVALID_CACHE_FILTER');
  }

  if (filters.min_latency_ms !== undefined && String(filters.min_latency_ms).trim() !== '') {
    const minLatency = Number.parseInt(String(filters.min_latency_ms), 10);
    if (!Number.isInteger(minLatency) || minLatency < 0) {
      throw httpError(400, 'min_latency_ms must be a non-negative integer.', 'INVALID_LATENCY_FILTER');
    }
    params.push(minLatency);
    conditions.push(`u.latency_ms >= $${params.length}::int`);
  }

  if (filters.max_grounding !== undefined && String(filters.max_grounding).trim() !== '') {
    const maxGrounding = Number.parseFloat(String(filters.max_grounding));
    if (!Number.isFinite(maxGrounding) || maxGrounding < 0 || maxGrounding > 100) {
      throw httpError(400, 'max_grounding must be between 0 and 100.', 'INVALID_GROUNDING_FILTER');
    }
    params.push(maxGrounding);
    conditions.push(
      `u.grounding_score IS NOT NULL AND (CASE WHEN u.grounding_score <= 1 THEN u.grounding_score * 100.0 ELSE u.grounding_score END) <= $${params.length}::numeric`
    );
  }

  const daysRaw = String(filters.days || 'all').trim().toLowerCase();
  if (daysRaw && daysRaw !== 'all') {
    const days = Number.parseInt(daysRaw, 10);
    if (!Number.isInteger(days) || days < 1 || days > 365) {
      throw httpError(400, 'days must be an integer between 1 and 365, or "all".', 'INVALID_DAYS');
    }
    params.push(days);
    conditions.push(`u.created_at >= NOW() - make_interval(days => $${params.length}::int)`);
  }

  const search = String(filters.search || '').trim();
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    conditions.push(
      `(COALESCE(u.query_preview, '') ILIKE ${p} OR COALESCE(u.response_preview, '') ILIKE ${p} OR COALESCE(u.error_code, '') ILIKE ${p} OR COALESCE(u.abstention_reason, '') ILIKE ${p} OR COALESCE(u.model_id, '') ILIKE ${p})`
    );
  }

  return { whereSql: conditions.join(' AND '), params };
}

export async function listWorkspaceTraces({
  workspaceId,
  filters = {},
  limit = 25,
  offset = 0,
  allowedKbIds = null,
}) {
  const safeLimit = clampLimit(limit, 25, 100);
  const safeOffset = clampOffset(offset);
  const { whereSql, params } = buildTraceFilters(workspaceId, filters, allowedKbIds);

  const summarySql = `
    SELECT
      COUNT(*)::int AS total,
      COUNT(*) FILTER (WHERE u.cache_hit IS TRUE)::int AS cache_hits,
      COUNT(*) FILTER (WHERE u.error_code IS NULL AND u.guardrail_blocked IS FALSE AND u.abstained IS TRUE)::int AS abstained_count,
      COUNT(*) FILTER (WHERE u.error_code IS NULL AND u.guardrail_blocked IS TRUE)::int AS blocked_count,
      COUNT(*) FILTER (WHERE u.error_code IS NOT NULL)::int AS error_count,
      ROUND((PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY u.latency_ms)
        FILTER (WHERE u.latency_ms > 0))::numeric)::int AS p95_latency_ms
    FROM public.usage_events u
    WHERE ${whereSql}
  `;

  const limitIdx = params.length + 1;
  const offsetIdx = params.length + 2;
  const listSql = `
    SELECT
      u.id,
      u.workspace_id,
      u.kb_id,
      u.api_key_id,
      u.event_type,
      u.provider,
      u.model_id,
      u.input_tokens,
      u.output_tokens,
      u.latency_ms,
      u.grounding_score,
      u.stage_timings_ms,
      u.cache_hit,
      u.queried_kb_ids,
      u.query_preview,
      u.response_preview,
      u.abstained,
      u.guardrail_blocked,
      u.abstention_reason,
      u.error_code,
      u.session_id,
      u.user_id,
      u.citations_count,
      u.created_at,
      kb.name AS kb_name,
      ak.name AS api_key_name,
      ak.key_prefix AS api_key_prefix,
      p.full_name AS actor_name
    FROM public.usage_events u
    LEFT JOIN public.knowledge_bases kb
      ON kb.id = u.kb_id AND kb.workspace_id = u.workspace_id
    LEFT JOIN public.api_keys ak
      ON ak.id = u.api_key_id AND ak.workspace_id = u.workspace_id
    LEFT JOIN public.profiles p
      ON p.id = u.user_id
    WHERE ${whereSql}
    ORDER BY u.created_at DESC, u.id DESC
    LIMIT $${limitIdx} OFFSET $${offsetIdx}
  `;

  const [summaryRes, listRes] = await Promise.all([
    dbPool.query(summarySql, params),
    dbPool.query(listSql, [...params, safeLimit, safeOffset]),
  ]);

  const s = summaryRes.rows[0] || {};
  const total = Number(s.total || 0);
  const cacheHits = Number(s.cache_hits || 0);

  return {
    traces: listRes.rows.map(formatTraceRow),
    total,
    limit: safeLimit,
    offset: safeOffset,
    summary: {
      total,
      cache_hit_rate_pct: total > 0 ? Math.round((cacheHits / total) * 1000) / 10 : 0,
      abstained_count: Number(s.abstained_count || 0),
      blocked_count: Number(s.blocked_count || 0),
      error_count: Number(s.error_count || 0),
      p95_latency_ms: s.p95_latency_ms != null ? Number(s.p95_latency_ms) : null,
    },
  };
}

export async function getWorkspaceTraceDetail({
  workspaceId,
  traceId,
  currentUserId,
  allowedKbIds = null,
}) {
  if (!isValidUuid(traceId)) {
    throw httpError(400, 'Invalid trace ID.', 'INVALID_TRACE_ID');
  }

  const { rows } = await dbPool.query(
    `SELECT
       u.id,
       u.workspace_id,
       u.kb_id,
       u.api_key_id,
       u.event_type,
       u.provider,
       u.model_id,
       u.input_tokens,
       u.output_tokens,
       u.latency_ms,
       u.grounding_score,
       u.stage_timings_ms,
       u.cache_hit,
       u.queried_kb_ids,
       u.query_preview,
       u.response_preview,
       u.abstained,
       u.guardrail_blocked,
       u.abstention_reason,
       u.error_code,
       u.session_id,
       u.user_id,
       u.citations_count,
       u.created_at,
       kb.name AS kb_name,
       ak.name AS api_key_name,
       ak.key_prefix AS api_key_prefix,
       p.full_name AS actor_name,
       s.id AS resolved_session_id,
       s.user_id AS session_owner_id
     FROM public.usage_events u
     LEFT JOIN public.knowledge_bases kb
       ON kb.id = u.kb_id AND kb.workspace_id = u.workspace_id
     LEFT JOIN public.api_keys ak
       ON ak.id = u.api_key_id AND ak.workspace_id = u.workspace_id
     LEFT JOIN public.profiles p
       ON p.id = u.user_id
     LEFT JOIN public.chat_sessions s
       ON s.id = u.session_id AND s.workspace_id = u.workspace_id
     WHERE u.id = $1::uuid
       AND u.workspace_id = $2::uuid
       AND u.event_type IN ('retrieve', 'chat_completion')
     LIMIT 1`,
    [traceId, workspaceId]
  );

  if (rows.length === 0) {
    throw httpError(404, 'Query trace not found.', 'TRACE_NOT_FOUND');
  }

  const row = rows[0];
  const base = formatTraceRow(row);
  const kbIdList = Array.from(
    new Set([
      ...(Array.isArray(row.queried_kb_ids) ? row.queried_kb_ids : []),
      ...(row.kb_id ? [row.kb_id] : []),
    ])
  );
  if (Array.isArray(allowedKbIds)) {
    const allowedSet = new Set(allowedKbIds);
    const permitted = kbIdList.length > 0 && kbIdList.every((id) => allowedSet.has(String(id)));
    if (!permitted) {
      throw httpError(
        403,
        'This API key is not authorized to access one or more Knowledge Bases in this trace.',
        'KB_ACCESS_DENIED'
      );
    }
  }

  let queriedKbs = [];
  if (kbIdList.length > 0) {
    const kbRes = await dbPool.query(
      `SELECT id, name
         FROM public.knowledge_bases
        WHERE workspace_id = $1::uuid
          AND id = ANY($2::uuid[])`,
      [workspaceId, kbIdList]
    );
    const kbMap = new Map(kbRes.rows.map((k) => [k.id, k.name]));
    queriedKbs = kbIdList.map((id) => ({
      id,
      name: kbMap.get(id) || 'Deleted Knowledge Base',
    }));
  }

  const sessionAccessible = Boolean(
    row.resolved_session_id &&
      row.session_owner_id &&
      currentUserId &&
      row.session_owner_id === currentUserId
  );

  return {
    trace: {
      ...base,
      queried_kbs: queriedKbs,
      session_accessible: sessionAccessible,
    },
  };
}
