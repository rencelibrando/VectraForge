/**
 * Workspace-wide Evaluations Hub overview service.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { dbPool } from './db.js';

const VALID_RUN_STATUSES = new Set(['queued', 'running', 'completed', 'failed', 'cancelled']);
const VALID_RUN_MODES = new Set(['retrieval_only', 'full_rag']);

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

function numericOrNull(obj, key) {
  if (!obj || typeof obj !== 'object') return null;
  const val = obj[key];
  if (val === null || val === undefined || val === '') return null;
  const num = Number(val);
  return Number.isFinite(num) ? num : null;
}

function roundMetric(value, decimals = 4) {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

function diffMetric(latestVal, prevVal, decimals = 4) {
  if (latestVal === null || prevVal === null) return null;
  return roundMetric(latestVal - prevVal, decimals);
}

function extractScorecardMetrics(runRow) {
  if (!runRow) return null;
  const agg = runRow.aggregate_metrics && typeof runRow.aggregate_metrics === 'object'
    ? runRow.aggregate_metrics
    : {};
  const isRetrievalOnly = runRow.mode === 'retrieval_only';

  return {
    run_id: runRow.id,
    name: runRow.name,
    dataset_id: runRow.dataset_id,
    dataset_name: runRow.dataset_name || null,
    mode: runRow.mode,
    completed_at: runRow.completed_at || runRow.updated_at || runRow.created_at,
    recall_at_k: roundMetric(numericOrNull(agg, 'recall_at_k')),
    mrr: roundMetric(numericOrNull(agg, 'mrr')),
    ndcg: roundMetric(numericOrNull(agg, 'ndcg')),
    citation_hit_rate: roundMetric(numericOrNull(agg, 'citation_hit_rate')),
    abstention_accuracy: roundMetric(numericOrNull(agg, 'abstention_accuracy')),
    faithfulness: isRetrievalOnly ? null : roundMetric(numericOrNull(agg, 'faithfulness')),
    answer_relevancy: isRetrievalOnly ? null : roundMetric(numericOrNull(agg, 'answer_relevancy')),
    answer_correctness: isRetrievalOnly ? null : roundMetric(numericOrNull(agg, 'answer_correctness')),
    p95_latency_ms: numericOrNull(agg, 'p95_latency_ms') !== null
      ? Math.round(numericOrNull(agg, 'p95_latency_ms'))
      : null,
  };
}

export async function getWorkspaceEvaluationsOverview({
  workspaceId,
  kbId = '',
  status = '',
  mode = '',
  limit = 25,
  offset = 0,
}) {
  const safeLimit = clampLimit(limit, 25, 100);
  const safeOffset = clampOffset(offset);

  const runConditions = ['r.workspace_id = $1::uuid'];
  const runParams = [workspaceId];

  const cleanKbId = String(kbId || '').trim();
  if (cleanKbId && cleanKbId !== 'all') {
    if (!isValidUuid(cleanKbId)) {
      throw httpError(400, 'kb_id must be a valid UUID.', 'INVALID_KB_ID');
    }
    runParams.push(cleanKbId);
    runConditions.push(`r.kb_id = $${runParams.length}::uuid`);
  }

  const cleanStatus = String(status || '').trim().toLowerCase();
  if (cleanStatus && cleanStatus !== 'all') {
    if (!VALID_RUN_STATUSES.has(cleanStatus)) {
      throw httpError(400, `Unsupported eval status filter '${cleanStatus}'.`, 'INVALID_EVAL_STATUS');
    }
    runParams.push(cleanStatus);
    runConditions.push(`r.status = $${runParams.length}`);
  }

  const cleanMode = String(mode || '').trim().toLowerCase();
  if (cleanMode && cleanMode !== 'all') {
    if (!VALID_RUN_MODES.has(cleanMode)) {
      throw httpError(400, `Unsupported eval mode filter '${cleanMode}'.`, 'INVALID_EVAL_MODE');
    }
    runParams.push(cleanMode);
    runConditions.push(`r.mode = $${runParams.length}`);
  }

  const runWhereSql = runConditions.join(' AND ');
  const limitIdx = runParams.length + 1;
  const offsetIdx = runParams.length + 2;

  const [kbsRes, datasetsRes, completedRunsRes, activeRunsRes, filteredCountRes, filteredRunsRes] =
    await Promise.all([
      dbPool.query(
        `SELECT id, name, status, active_index_version
           FROM public.knowledge_bases
          WHERE workspace_id = $1::uuid
          ORDER BY name ASC`,
        [workspaceId]
      ),
      dbPool.query(
        `SELECT
           d.id,
           d.kb_id,
           kb.name AS kb_name,
           d.name,
           d.description,
           COUNT(c.id)::int AS case_count,
           d.created_at,
           d.updated_at
         FROM public.eval_datasets d
         JOIN public.knowledge_bases kb
           ON kb.id = d.kb_id AND kb.workspace_id = d.workspace_id
         LEFT JOIN public.eval_cases c
           ON c.dataset_id = d.id AND c.workspace_id = d.workspace_id
         WHERE d.workspace_id = $1::uuid
         GROUP BY d.id, kb.name
         ORDER BY kb.name ASC, d.created_at DESC`,
        [workspaceId]
      ),
      dbPool.query(
        `SELECT
           r.id,
           r.kb_id,
           r.dataset_id,
           d.name AS dataset_name,
           r.name,
           r.mode,
           r.aggregate_metrics,
           r.completed_at,
           r.updated_at,
           r.created_at
         FROM public.eval_runs r
         LEFT JOIN public.eval_datasets d
           ON d.id = r.dataset_id AND d.workspace_id = r.workspace_id
         WHERE r.workspace_id = $1::uuid
           AND r.status = 'completed'
         ORDER BY COALESCE(r.completed_at, r.updated_at, r.created_at) DESC, r.id DESC`,
        [workspaceId]
      ),
      dbPool.query(
        `SELECT COUNT(*)::int AS active_runs
           FROM public.eval_runs
          WHERE workspace_id = $1::uuid
            AND status IN ('queued', 'running')`,
        [workspaceId]
      ),
      dbPool.query(
        `SELECT COUNT(*)::int AS total
           FROM public.eval_runs r
          WHERE ${runWhereSql}`,
        runParams
      ),
      dbPool.query(
        `SELECT
           r.id,
           r.workspace_id,
           r.kb_id,
           kb.name AS kb_name,
           r.dataset_id,
           d.name AS dataset_name,
           r.name,
           r.mode,
           r.status,
           r.index_version,
           r.total_cases,
           r.completed_cases,
           r.aggregate_metrics,
           r.error_message,
           r.started_at,
           r.completed_at,
           r.created_at,
           r.updated_at,
           lc.name AS llm_connection_name,
           p.full_name AS creator_name
         FROM public.eval_runs r
         JOIN public.knowledge_bases kb
           ON kb.id = r.kb_id AND kb.workspace_id = r.workspace_id
         LEFT JOIN public.eval_datasets d
           ON d.id = r.dataset_id AND d.workspace_id = r.workspace_id
         LEFT JOIN public.llm_connections lc
           ON lc.id = r.llm_connection_id AND lc.workspace_id = r.workspace_id
         LEFT JOIN public.profiles p
           ON p.id = r.created_by
         WHERE ${runWhereSql}
         ORDER BY r.created_at DESC, r.id DESC
         LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
        [...runParams, safeLimit, safeOffset]
      ),
    ]);

  const dsCountsByKb = new Map();
  const caseCountsByKb = new Map();
  for (const d of datasetsRes.rows) {
    dsCountsByKb.set(d.kb_id, (dsCountsByKb.get(d.kb_id) || 0) + 1);
    caseCountsByKb.set(d.kb_id, (caseCountsByKb.get(d.kb_id) || 0) + Number(d.case_count || 0));
  }

  const completedByKb = new Map();
  for (const run of completedRunsRes.rows) {
    if (!completedByKb.has(run.kb_id)) {
      completedByKb.set(run.kb_id, []);
    }
    completedByKb.get(run.kb_id).push(run);
  }

  const recallSamples = [];
  const faithfulnessSamples = [];

  const kbScorecards = kbsRes.rows.map((kb) => {
    const kbCompleted = completedByKb.get(kb.id) || [];
    const latestRow = kbCompleted[0] || null;
    const prevSameDatasetRow = latestRow
      ? kbCompleted.slice(1).find((r) => r.dataset_id === latestRow.dataset_id) || null
      : null;

    const latestRun = extractScorecardMetrics(latestRow);
    const prevRun = extractScorecardMetrics(prevSameDatasetRow);

    if (latestRun?.recall_at_k !== null && latestRun?.recall_at_k !== undefined) {
      recallSamples.push(latestRun.recall_at_k);
    }
    if (latestRun?.faithfulness !== null && latestRun?.faithfulness !== undefined) {
      faithfulnessSamples.push(latestRun.faithfulness);
    }

    const deltas = latestRun && prevRun
      ? {
          recall_delta: diffMetric(latestRun.recall_at_k, prevRun.recall_at_k),
          mrr_delta: diffMetric(latestRun.mrr, prevRun.mrr),
          faithfulness_delta: diffMetric(latestRun.faithfulness, prevRun.faithfulness),
          correctness_delta: diffMetric(latestRun.answer_correctness, prevRun.answer_correctness),
          p95_latency_delta:
            latestRun.p95_latency_ms !== null && prevRun.p95_latency_ms !== null
              ? Math.round(latestRun.p95_latency_ms - prevRun.p95_latency_ms)
              : null,
        }
      : {
          recall_delta: null,
          mrr_delta: null,
          faithfulness_delta: null,
          correctness_delta: null,
          p95_latency_delta: null,
        };

    return {
      kb_id: kb.id,
      kb_name: kb.name,
      dataset_count: dsCountsByKb.get(kb.id) || 0,
      case_count: caseCountsByKb.get(kb.id) || 0,
      completed_run_count: kbCompleted.length,
      latest_run: latestRun,
      previous_run_id: prevRun ? prevRun.run_id : null,
      deltas,
    };
  });

  const avgOf = (arr) =>
    arr.length > 0 ? roundMetric(arr.reduce((sum, v) => sum + v, 0) / arr.length) : null;

  return {
    kpis: {
      total_kbs: kbsRes.rows.length,
      evaluated_kbs: kbScorecards.filter((c) => c.latest_run !== null).length,
      active_runs: Number(activeRunsRes.rows[0]?.active_runs || 0),
      avg_faithfulness: avgOf(faithfulnessSamples),
      avg_recall_at_k: avgOf(recallSamples),
    },
    kb_scorecards: kbScorecards,
    runs: filteredRunsRes.rows.map((r) => ({
      id: r.id,
      workspace_id: r.workspace_id,
      kb_id: r.kb_id,
      kb_name: r.kb_name,
      dataset_id: r.dataset_id,
      dataset_name: r.dataset_name || null,
      name: r.name,
      mode: r.mode,
      status: r.status,
      index_version: Number(r.index_version || 1),
      total_cases: Number(r.total_cases || 0),
      completed_cases: Number(r.completed_cases || 0),
      aggregate_metrics: r.aggregate_metrics || {},
      error_message: r.error_message || null,
      llm_connection_name: r.llm_connection_name || null,
      creator_name: r.creator_name || null,
      started_at: r.started_at || null,
      completed_at: r.completed_at || null,
      created_at: r.created_at,
      updated_at: r.updated_at,
    })),
    total_runs: Number(filteredCountRes.rows[0]?.total || 0),
    limit: safeLimit,
    offset: safeOffset,
    datasets: datasetsRes.rows.map((d) => ({
      id: d.id,
      kb_id: d.kb_id,
      kb_name: d.kb_name,
      name: d.name,
      description: d.description || '',
      case_count: Number(d.case_count || 0),
    })),
  };
}
