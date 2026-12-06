/**
 * Eval Studio service: dataset/case validation, CSV/JSONL import/export,
 * non-destructive eval run launch, and side-by-side A/B comparison math.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import {
  mergeAndValidateGenerationConfig,
  mergeAndValidateGuardrailConfig,
  mergeAndValidatePromptConfig,
  mergeAndValidateRetrievalConfig,
  validateSystemPrompt,
  verifyWorkspaceConnection,
} from '../routes/knowledgeBases.js';
import { validateMetadataFilterDsl } from '../utils/metadataFilterDsl.js';
import { cancelIngestionJobs, nudgeIngestionWorker } from '../utils/ragClient.js';
import { escapeCsvCell } from './auditLogger.js';
import { dbPool } from './db.js';

export const MAX_EVAL_CASES_PER_BATCH = 200;
export const MAX_EVAL_CASES_PER_RUN = 200;
export const MAX_EVAL_CASES_PER_DATASET = 2000;
const REGRESSION_SCORE_DELTA_THRESHOLD = 0.1;

const EVAL_MODES = new Set(['retrieval_only', 'full_rag']);

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function parseBooleanFlag(raw, defaultValue = false) {
  if (raw === undefined || raw === null || raw === '') return defaultValue;
  if (typeof raw === 'boolean') return raw;
  const text = String(raw).trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(text)) return true;
  if (['false', '0', 'no', 'n'].includes(text)) return false;
  throw httpError(400, `Invalid boolean flag value '${raw}'.`, 'INVALID_EVAL_CASE');
}

function parseDelimitedStrings(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  if (Array.isArray(raw)) {
    return raw.map((item) => String(item || '').trim()).filter(Boolean);
  }
  return String(raw)
    .split(/[;,|]/)
    .map((item) => item.trim())
    .filter(Boolean);
}

function parseDelimitedInts(raw) {
  if (raw === undefined || raw === null || raw === '') return [];
  const items = Array.isArray(raw)
    ? raw
    : String(raw)
        .split(/[;,|\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
  const out = [];
  for (const item of items) {
    const parsed = Number(item);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > 100000) {
      throw httpError(400, `Invalid expected_pages value '${item}'.`, 'INVALID_EXPECTED_PAGES');
    }
    if (!out.includes(parsed)) out.push(parsed);
  }
  return out;
}

/**
 * Validate and normalize a single evaluation test case payload.
 *
 * @param {Record<string, unknown>} raw
 * @returns {{
 *   question: string,
 *   expected_answer: string | null,
 *   expected_document_ids: string[],
 *   expected_pages: number[],
 *   expect_abstention: boolean,
 *   metadata_filter: Record<string, unknown> | null,
 *   tags: string[]
 * }}
 */
export function validateEvalCaseInput(raw) {
  if (!isPlainObject(raw)) {
    throw httpError(400, 'Evaluation case must be an object.', 'INVALID_EVAL_CASE');
  }
  const question = typeof raw.question === 'string' ? raw.question.trim() : '';
  if (!question || question.length > 4000) {
    throw httpError(
      400,
      'question is required and must be between 1 and 4000 characters.',
      'INVALID_EVAL_QUESTION'
    );
  }

  let expectedAnswer = null;
  if (raw.expected_answer !== undefined && raw.expected_answer !== null) {
    const text = String(raw.expected_answer).trim();
    if (text.length > 16000) {
      throw httpError(400, 'expected_answer cannot exceed 16000 characters.', 'INVALID_EVAL_CASE');
    }
    expectedAnswer = text || null;
  }

  const rawDocIds = parseDelimitedStrings(raw.expected_document_ids);
  if (rawDocIds.length > 50) {
    throw httpError(400, 'expected_document_ids cannot exceed 50 items.', 'INVALID_EXPECTED_DOCUMENT_IDS');
  }
  const expectedDocIds = [];
  for (const docId of rawDocIds) {
    if (!isValidUuid(docId)) {
      throw httpError(
        400,
        `expected_document_ids contains invalid UUID '${docId}'.`,
        'INVALID_EXPECTED_DOCUMENT_IDS'
      );
    }
    if (!expectedDocIds.includes(docId)) expectedDocIds.push(docId);
  }

  const expectedPages = parseDelimitedInts(raw.expected_pages);
  if (expectedPages.length > 100) {
    throw httpError(400, 'expected_pages cannot exceed 100 items.', 'INVALID_EXPECTED_PAGES');
  }

  const expectAbstention = parseBooleanFlag(raw.expect_abstention, false);

  let metadataFilter = null;
  if (raw.metadata_filter !== undefined && raw.metadata_filter !== null && raw.metadata_filter !== '') {
    let parsedFilter = raw.metadata_filter;
    if (typeof parsedFilter === 'string') {
      try {
        parsedFilter = JSON.parse(parsedFilter);
      } catch {
        throw httpError(400, 'metadata_filter must be valid JSON.', 'INVALID_METADATA_FILTER');
      }
    }
    metadataFilter = validateMetadataFilterDsl(parsedFilter);
  }

  const rawTags = parseDelimitedStrings(raw.tags);
  if (rawTags.length > 30) {
    throw httpError(400, 'tags cannot exceed 30 entries.', 'INVALID_EVAL_CASE');
  }
  const tags = [];
  for (const tag of rawTags) {
    if (tag.length > 64) {
      throw httpError(400, 'Each tag must be <= 64 characters.', 'INVALID_EVAL_CASE');
    }
    if (!tags.includes(tag)) tags.push(tag);
  }

  return {
    question,
    expected_answer: expectedAnswer,
    expected_document_ids: expectedDocIds,
    expected_pages: expectedPages,
    expect_abstention: expectAbstention,
    metadata_filter: metadataFilter,
    tags,
  };
}

/**
 * RFC-4180 compliant CSV parser supporting quoted commas, newlines, and escaped double quotes.
 *
 * @param {string} rawText
 * @returns {string[][]}
 */
function parseCsvMatrix(rawText) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;

  const text = String(rawText || '').replace(/^\uFEFF/, '');
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell);
      cell = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      row.push(cell);
      if (row.some((c) => c.trim() !== '')) rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }
  if (inQuotes) {
    throw httpError(400, 'CSV input contains an unterminated quoted field.', 'INVALID_CSV');
  }
  row.push(cell);
  if (row.some((c) => c.trim() !== '')) rows.push(row);
  return rows;
}

/**
 * Parse a bulk CSV or JSONL import payload into validated case objects.
 *
 * @param {{ format: string, content: string }} payload
 */
export function parseEvalImportPayload({ format, content }) {
  const fmt = String(format || '').trim().toLowerCase();
  if (fmt !== 'csv' && fmt !== 'jsonl') {
    throw httpError(400, "Import format must be 'csv' or 'jsonl'.", 'INVALID_IMPORT_FORMAT');
  }
  const text = typeof content === 'string' ? content : '';
  if (!text.trim()) {
    throw httpError(400, 'Import content cannot be empty.', 'EMPTY_IMPORT_CONTENT');
  }

  if (fmt === 'jsonl') {
    const lines = text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter(Boolean);
    if (lines.length > MAX_EVAL_CASES_PER_BATCH) {
      throw httpError(
        400,
        `Bulk import exceeds maximum of ${MAX_EVAL_CASES_PER_BATCH} cases per batch.`,
        'TOO_MANY_EVAL_CASES'
      );
    }
    return lines.map((line, idx) => {
      let parsed;
      try {
        parsed = JSON.parse(line);
      } catch {
        throw httpError(400, `Malformed JSON on line ${idx + 1}.`, 'INVALID_JSONL');
      }
      return validateEvalCaseInput(parsed);
    });
  }

  const matrix = parseCsvMatrix(text);
  if (matrix.length < 2) {
    throw httpError(400, 'CSV import must include a header row and at least one case row.', 'INVALID_CSV');
  }
  const headers = matrix[0].map((h) => h.trim().toLowerCase());
  if (!headers.includes('question')) {
    throw httpError(400, "CSV header must include a 'question' column.", 'INVALID_CSV');
  }
  const dataRows = matrix.slice(1);
  if (dataRows.length > MAX_EVAL_CASES_PER_BATCH) {
    throw httpError(
      400,
      `Bulk import exceeds maximum of ${MAX_EVAL_CASES_PER_BATCH} cases per batch.`,
      'TOO_MANY_EVAL_CASES'
    );
  }
  return dataRows.map((cols) => {
    const obj = {};
    for (let i = 0; i < headers.length; i += 1) {
      const key = headers[i];
      if (!key) continue;
      const val = cols[i] !== undefined ? cols[i].trim() : '';
      if (val !== '') obj[key] = val;
    }
    return validateEvalCaseInput(obj);
  });
}

/**
 * Serialize dataset cases to CSV with formula-injection protection.
 *
 * @param {Array<Record<string, unknown>>} cases
 * @returns {string}
 */
export function formatEvalCasesCsv(cases) {
  const headers = [
    'id',
    'question',
    'expected_answer',
    'expected_document_ids',
    'expected_pages',
    'expect_abstention',
    'metadata_filter',
    'tags',
  ];
  const lines = [headers.join(',')];
  for (const row of cases) {
    const cells = [
      row.id || '',
      row.question || '',
      row.expected_answer || '',
      Array.isArray(row.expected_document_ids) ? row.expected_document_ids.join(';') : '',
      Array.isArray(row.expected_pages) ? row.expected_pages.join(',') : '',
      row.expect_abstention ? 'true' : 'false',
      row.metadata_filter ? JSON.stringify(row.metadata_filter) : '',
      Array.isArray(row.tags) ? row.tags.join(',') : '',
    ];
    lines.push(cells.map(escapeCsvCell).join(','));
  }
  return lines.join('\n');
}

/**
 * Serialize dataset cases to JSONL.
 *
 * @param {Array<Record<string, unknown>>} cases
 * @returns {string}
 */
export function formatEvalCasesJsonl(cases) {
  return cases
    .map((row) =>
      JSON.stringify({
        question: row.question,
        expected_answer: row.expected_answer || null,
        expected_document_ids: row.expected_document_ids || [],
        expected_pages: row.expected_pages || [],
        expect_abstention: Boolean(row.expect_abstention),
        metadata_filter: row.metadata_filter || null,
        tags: row.tags || [],
      })
    )
    .join('\n');
}

function roundDelta(valB, valA) {
  if (valA === null || valA === undefined || valB === null || valB === undefined) {
    return null;
  }
  const numA = Number(valA);
  const numB = Number(valB);
  if (!Number.isFinite(numA) || !Number.isFinite(numB)) return null;
  return Number((numB - numA).toFixed(4));
}

function classifyCaseDiff(rowA, rowB) {
  if (!rowA && !rowB) return { classification: 'unchanged', reasons: [] };
  if (!rowA) return { classification: 'improved', reasons: ['Evaluated in Run B only'] };
  if (!rowB) return { classification: 'regressed', reasons: ['Missing from Run B'] };

  const reasons = [];
  let regressed = false;
  let improved = false;

  if (!rowA.error_message && rowB.error_message) {
    regressed = true;
    reasons.push('Run B errored');
  } else if (rowA.error_message && !rowB.error_message) {
    improved = true;
    reasons.push('Resolved execution error');
  }

  if (rowA.abstention_correct === true && rowB.abstention_correct === false) {
    regressed = true;
    reasons.push('Abstention regression');
  } else if (rowA.abstention_correct === false && rowB.abstention_correct === true) {
    improved = true;
    reasons.push('Abstention fixed');
  }

  if (rowA.citation_hit === true && rowB.citation_hit === false) {
    regressed = true;
    reasons.push('Lost citation hit');
  } else if (rowA.citation_hit === false && rowB.citation_hit === true) {
    improved = true;
    reasons.push('Gained citation hit');
  }

  const numericMetrics = [
    ['recall_at_k', 'Recall@K'],
    ['mrr', 'MRR'],
    ['ndcg', 'NDCG'],
    ['faithfulness_score', 'Faithfulness'],
    ['answer_relevancy_score', 'Relevancy'],
    ['answer_correctness_score', 'Correctness'],
  ];
  for (const [key, label] of numericMetrics) {
    const delta = roundDelta(rowB[key], rowA[key]);
    if (delta === null) continue;
    if (delta <= -REGRESSION_SCORE_DELTA_THRESHOLD) {
      regressed = true;
      reasons.push(`${label} ${delta.toFixed(2)}`);
    } else if (delta >= REGRESSION_SCORE_DELTA_THRESHOLD) {
      improved = true;
      reasons.push(`${label} +${delta.toFixed(2)}`);
    }
  }

  const classification = regressed ? 'regressed' : improved ? 'improved' : 'unchanged';
  return { classification, reasons };
}

/**
 * Compute aggregate metric deltas and per-case diff classification between Run A and Run B.
 */
export function computeEvalComparison({ runA, runB, casesMetaById, resultsA, resultsB }) {
  const aggA = runA.aggregate_metrics || {};
  const aggB = runB.aggregate_metrics || {};
  const tokensA = Number(aggA.total_input_tokens || 0) + Number(aggA.total_output_tokens || 0);
  const tokensB = Number(aggB.total_input_tokens || 0) + Number(aggB.total_output_tokens || 0);

  const deltas = {
    recall_at_k: roundDelta(aggB.recall_at_k, aggA.recall_at_k),
    mrr: roundDelta(aggB.mrr, aggA.mrr),
    ndcg: roundDelta(aggB.ndcg, aggA.ndcg),
    citation_hit_rate: roundDelta(aggB.citation_hit_rate, aggA.citation_hit_rate),
    abstention_accuracy: roundDelta(aggB.abstention_accuracy, aggA.abstention_accuracy),
    faithfulness: roundDelta(aggB.faithfulness, aggA.faithfulness),
    answer_relevancy: roundDelta(aggB.answer_relevancy, aggA.answer_relevancy),
    answer_correctness: roundDelta(aggB.answer_correctness, aggA.answer_correctness),
    p50_latency_ms: Number(aggB.p50_latency_ms || 0) - Number(aggA.p50_latency_ms || 0),
    p95_latency_ms: Number(aggB.p95_latency_ms || 0) - Number(aggA.p95_latency_ms || 0),
    total_tokens: tokensB - tokensA,
  };

  const mapA = new Map((resultsA || []).map((r) => [String(r.case_id), r]));
  const mapB = new Map((resultsB || []).map((r) => [String(r.case_id), r]));
  const orderedIds = [];
  for (const r of resultsA || []) {
    const id = String(r.case_id);
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }
  for (const r of resultsB || []) {
    const id = String(r.case_id);
    if (!orderedIds.includes(id)) orderedIds.push(id);
  }

  let improvedCount = 0;
  let regressedCount = 0;
  let unchangedCount = 0;

  const cases = orderedIds.map((caseId) => {
    const rowA = mapA.get(caseId) || null;
    const rowB = mapB.get(caseId) || null;
    const meta = casesMetaById?.get(caseId) || null;
    const { classification, reasons } = classifyCaseDiff(rowA, rowB);
    if (classification === 'improved') improvedCount += 1;
    else if (classification === 'regressed') regressedCount += 1;
    else unchangedCount += 1;

    return {
      case_id: caseId,
      question: meta?.question || rowA?.question || rowB?.question || '',
      expect_abstention: Boolean(meta?.expect_abstention),
      classification,
      reasons,
      run_a: rowA,
      run_b: rowB,
    };
  });

  return {
    run_a: runA,
    run_b: runB,
    deltas,
    summary: {
      total_compared: cases.length,
      improved_count: improvedCount,
      regressed_count: regressedCount,
      unchanged_count: unchangedCount,
    },
    cases,
  };
}

export async function ensureKbInWorkspace(workspaceId, kbId) {
  if (!isValidUuid(kbId)) {
    throw httpError(400, 'Invalid knowledge base ID.', 'INVALID_KB_ID');
  }
  const { rows } = await dbPool.query(
    `SELECT * FROM public.knowledge_bases
      WHERE id = $1::uuid AND workspace_id = $2::uuid
      LIMIT 1`,
    [kbId, workspaceId]
  );
  if (rows.length === 0) {
    throw httpError(404, 'Knowledge Base not found.', 'KB_NOT_FOUND');
  }
  return rows[0];
}

export async function listEvalDatasets(workspaceId, kbId) {
  await ensureKbInWorkspace(workspaceId, kbId);
  const { rows } = await dbPool.query(
    `SELECT d.*,
            COALESCE(c.cnt, 0)::int AS case_count,
            lr.status AS latest_run_status,
            lr.created_at AS latest_run_at
       FROM public.eval_datasets d
       LEFT JOIN (
         SELECT dataset_id, COUNT(*)::int AS cnt
           FROM public.eval_cases
          WHERE workspace_id = $1::uuid
          GROUP BY dataset_id
       ) c ON c.dataset_id = d.id
       LEFT JOIN LATERAL (
         SELECT r.status, r.created_at
           FROM public.eval_runs r
          WHERE r.dataset_id = d.id AND r.workspace_id = $1::uuid
          ORDER BY r.created_at DESC
          LIMIT 1
       ) lr ON TRUE
      WHERE d.workspace_id = $1::uuid AND d.kb_id = $2::uuid
      ORDER BY d.created_at DESC`,
    [workspaceId, kbId]
  );
  return rows;
}

export async function createEvalDataset({ workspaceId, kbId, userId, name, description }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  const cleanName = typeof name === 'string' ? name.trim() : '';
  if (!cleanName || cleanName.length > 120) {
    throw httpError(
      400,
      'Dataset name is required and must be 1 to 120 characters.',
      'INVALID_DATASET_NAME'
    );
  }
  const cleanDesc = typeof description === 'string' ? description.trim().slice(0, 1000) : '';
  const { rows } = await dbPool.query(
    `INSERT INTO public.eval_datasets (workspace_id, kb_id, name, description, created_by)
     VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid)
     RETURNING *, 0::int AS case_count`,
    [workspaceId, kbId, cleanName, cleanDesc, userId]
  );
  return rows[0];
}

export async function getEvalDatasetWithCases({ workspaceId, kbId, datasetId, limit = 200, offset = 0 }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(datasetId)) {
    throw httpError(400, 'Invalid dataset ID.', 'INVALID_DATASET_ID');
  }
  const dsRes = await dbPool.query(
    `SELECT * FROM public.eval_datasets
      WHERE id = $1::uuid AND workspace_id = $2::uuid AND kb_id = $3::uuid
      LIMIT 1`,
    [datasetId, workspaceId, kbId]
  );
  if (dsRes.rows.length === 0) {
    throw httpError(404, 'Evaluation dataset not found.', 'EVAL_DATASET_NOT_FOUND');
  }
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 200));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const [countRes, casesRes] = await Promise.all([
    dbPool.query(
      `SELECT COUNT(*)::int AS total
         FROM public.eval_cases
        WHERE workspace_id = $1::uuid AND dataset_id = $2::uuid`,
      [workspaceId, datasetId]
    ),
    dbPool.query(
      `SELECT *
         FROM public.eval_cases
        WHERE workspace_id = $1::uuid AND dataset_id = $2::uuid
        ORDER BY created_at ASC
        LIMIT $3 OFFSET $4`,
      [workspaceId, datasetId, safeLimit, safeOffset]
    ),
  ]);
  const totalCases = Number(countRes.rows[0]?.total || 0);
  return {
    dataset: { ...dsRes.rows[0], case_count: totalCases },
    total_cases: totalCases,
    cases: casesRes.rows,
  };
}

export async function updateEvalDataset({ workspaceId, kbId, datasetId, name, description }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(datasetId)) {
    throw httpError(400, 'Invalid dataset ID.', 'INVALID_DATASET_ID');
  }
  const updates = [];
  const params = [];
  if (name !== undefined) {
    const cleanName = typeof name === 'string' ? name.trim() : '';
    if (!cleanName || cleanName.length > 120) {
      throw httpError(400, 'Dataset name must be 1 to 120 characters.', 'INVALID_DATASET_NAME');
    }
    params.push(cleanName);
    updates.push(`name = $${params.length}`);
  }
  if (description !== undefined) {
    params.push(typeof description === 'string' ? description.trim().slice(0, 1000) : '');
    updates.push(`description = $${params.length}`);
  }
  if (updates.length === 0) {
    throw httpError(400, 'No valid dataset update fields provided.', 'NO_UPDATES');
  }
  params.push(datasetId, workspaceId, kbId);
  const { rows } = await dbPool.query(
    `UPDATE public.eval_datasets
        SET ${updates.join(', ')}, updated_at = NOW()
      WHERE id = $${params.length - 2}::uuid
        AND workspace_id = $${params.length - 1}::uuid
        AND kb_id = $${params.length}::uuid
      RETURNING *`,
    params
  );
  if (rows.length === 0) {
    throw httpError(404, 'Evaluation dataset not found.', 'EVAL_DATASET_NOT_FOUND');
  }
  return rows[0];
}

export async function deleteEvalDataset({ workspaceId, kbId, datasetId }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(datasetId)) {
    throw httpError(400, 'Invalid dataset ID.', 'INVALID_DATASET_ID');
  }
  const { rows } = await dbPool.query(
    `DELETE FROM public.eval_datasets
      WHERE id = $1::uuid AND workspace_id = $2::uuid AND kb_id = $3::uuid
      RETURNING id, name`,
    [datasetId, workspaceId, kbId]
  );
  if (rows.length === 0) {
    throw httpError(404, 'Evaluation dataset not found.', 'EVAL_DATASET_NOT_FOUND');
  }
  return rows[0];
}

export async function insertEvalCases({ workspaceId, kbId, datasetId, rawBody }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(datasetId)) {
    throw httpError(400, 'Invalid dataset ID.', 'INVALID_DATASET_ID');
  }
  const dsRes = await dbPool.query(
    `SELECT id FROM public.eval_datasets
      WHERE id = $1::uuid AND workspace_id = $2::uuid AND kb_id = $3::uuid
      LIMIT 1`,
    [datasetId, workspaceId, kbId]
  );
  if (dsRes.rows.length === 0) {
    throw httpError(404, 'Evaluation dataset not found.', 'EVAL_DATASET_NOT_FOUND');
  }

  let validatedCases;
  if (typeof rawBody?.format === 'string' && rawBody?.content !== undefined) {
    validatedCases = parseEvalImportPayload({ format: rawBody.format, content: rawBody.content });
  } else if (Array.isArray(rawBody?.cases)) {
    if (rawBody.cases.length === 0) {
      throw httpError(400, 'cases array cannot be empty.', 'EMPTY_EVAL_CASES');
    }
    if (rawBody.cases.length > MAX_EVAL_CASES_PER_BATCH) {
      throw httpError(
        400,
        `Cannot add more than ${MAX_EVAL_CASES_PER_BATCH} cases per request.`,
        'TOO_MANY_EVAL_CASES'
      );
    }
    validatedCases = rawBody.cases.map((item) => validateEvalCaseInput(item));
  } else {
    validatedCases = [validateEvalCaseInput(rawBody)];
  }

  const countRes = await dbPool.query(
    'SELECT COUNT(*)::int AS total FROM public.eval_cases WHERE dataset_id = $1::uuid',
    [datasetId]
  );
  const existingCount = Number(countRes.rows[0]?.total || 0);
  if (existingCount + validatedCases.length > MAX_EVAL_CASES_PER_DATASET) {
    throw httpError(
      400,
      `Dataset cannot exceed ${MAX_EVAL_CASES_PER_DATASET} total cases.`,
      'DATASET_CASE_LIMIT_EXCEEDED'
    );
  }

  const client = await dbPool.connect();
  const inserted = [];
  try {
    await client.query('BEGIN');
    for (const item of validatedCases) {
      const { rows } = await client.query(
        `INSERT INTO public.eval_cases (
           workspace_id, dataset_id, question, expected_answer,
           expected_document_ids, expected_pages, expect_abstention,
           metadata_filter, tags
         )
         VALUES ($1::uuid, $2::uuid, $3, $4, $5::uuid[], $6::int[], $7, $8::jsonb, $9::text[])
         RETURNING *`,
        [
          workspaceId,
          datasetId,
          item.question,
          item.expected_answer,
          item.expected_document_ids,
          item.expected_pages,
          item.expect_abstention,
          item.metadata_filter ? JSON.stringify(item.metadata_filter) : null,
          item.tags,
        ]
      );
      inserted.push(rows[0]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return inserted;
}

export async function updateEvalCase({ workspaceId, kbId, datasetId, caseId, patch }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(datasetId) || !isValidUuid(caseId)) {
    throw httpError(400, 'Invalid dataset or case ID.', 'INVALID_CASE_ID');
  }
  const existingRes = await dbPool.query(
    `SELECT c.*
       FROM public.eval_cases c
       JOIN public.eval_datasets d ON d.id = c.dataset_id AND d.workspace_id = c.workspace_id
      WHERE c.id = $1::uuid AND c.dataset_id = $2::uuid
        AND c.workspace_id = $3::uuid AND d.kb_id = $4::uuid
      LIMIT 1`,
    [caseId, datasetId, workspaceId, kbId]
  );
  if (existingRes.rows.length === 0) {
    throw httpError(404, 'Evaluation case not found.', 'EVAL_CASE_NOT_FOUND');
  }
  const existing = existingRes.rows[0];
  const merged = validateEvalCaseInput({
    question: patch?.question !== undefined ? patch.question : existing.question,
    expected_answer:
      patch?.expected_answer !== undefined ? patch.expected_answer : existing.expected_answer,
    expected_document_ids:
      patch?.expected_document_ids !== undefined
        ? patch.expected_document_ids
        : existing.expected_document_ids,
    expected_pages:
      patch?.expected_pages !== undefined ? patch.expected_pages : existing.expected_pages,
    expect_abstention:
      patch?.expect_abstention !== undefined
        ? patch.expect_abstention
        : existing.expect_abstention,
    metadata_filter:
      patch?.metadata_filter !== undefined ? patch.metadata_filter : existing.metadata_filter,
    tags: patch?.tags !== undefined ? patch.tags : existing.tags,
  });

  const { rows } = await dbPool.query(
    `UPDATE public.eval_cases
        SET question = $1,
            expected_answer = $2,
            expected_document_ids = $3::uuid[],
            expected_pages = $4::int[],
            expect_abstention = $5,
            metadata_filter = $6::jsonb,
            tags = $7::text[],
            updated_at = NOW()
      WHERE id = $8::uuid AND workspace_id = $9::uuid AND dataset_id = $10::uuid
      RETURNING *`,
    [
      merged.question,
      merged.expected_answer,
      merged.expected_document_ids,
      merged.expected_pages,
      merged.expect_abstention,
      merged.metadata_filter ? JSON.stringify(merged.metadata_filter) : null,
      merged.tags,
      caseId,
      workspaceId,
      datasetId,
    ]
  );
  return rows[0];
}

export async function deleteEvalCase({ workspaceId, kbId, datasetId, caseId }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(datasetId) || !isValidUuid(caseId)) {
    throw httpError(400, 'Invalid dataset or case ID.', 'INVALID_CASE_ID');
  }
  const { rows } = await dbPool.query(
    `DELETE FROM public.eval_cases c
      USING public.eval_datasets d
      WHERE c.id = $1::uuid
        AND c.dataset_id = d.id
        AND c.workspace_id = $2::uuid
        AND d.id = $3::uuid
        AND d.kb_id = $4::uuid
      RETURNING c.id`,
    [caseId, workspaceId, datasetId, kbId]
  );
  if (rows.length === 0) {
    throw httpError(404, 'Evaluation case not found.', 'EVAL_CASE_NOT_FOUND');
  }
  return rows[0];
}

export async function listAllEvalCasesForExport({ workspaceId, kbId, datasetId }) {
  const data = await getEvalDatasetWithCases({
    workspaceId,
    kbId,
    datasetId,
    limit: MAX_EVAL_CASES_PER_DATASET,
    offset: 0,
  });
  return data;
}

export async function listEvalRuns(workspaceId, kbId) {
  await ensureKbInWorkspace(workspaceId, kbId);
  const { rows } = await dbPool.query(
    `SELECT r.*,
            d.name AS dataset_name,
            lc.name AS llm_connection_name,
            jlc.name AS judge_llm_connection_name
       FROM public.eval_runs r
       LEFT JOIN public.eval_datasets d ON d.id = r.dataset_id
       LEFT JOIN public.llm_connections lc ON lc.id = r.llm_connection_id
       LEFT JOIN public.llm_connections jlc ON jlc.id = r.judge_llm_connection_id
      WHERE r.workspace_id = $1::uuid AND r.kb_id = $2::uuid
      ORDER BY r.created_at DESC
      LIMIT 100`,
    [workspaceId, kbId]
  );
  return rows;
}

export async function launchEvalRun({ workspaceId, kbId, userId, body, requestId }) {
  const kbRow = await ensureKbInWorkspace(workspaceId, kbId);
  const datasetId = String(body?.dataset_id || '').trim();
  if (!isValidUuid(datasetId)) {
    throw httpError(400, 'dataset_id must be a valid UUID.', 'INVALID_DATASET_ID');
  }

  const dsRes = await dbPool.query(
    `SELECT d.id, d.name, COUNT(c.id)::int AS case_count
       FROM public.eval_datasets d
       LEFT JOIN public.eval_cases c ON c.dataset_id = d.id
      WHERE d.id = $1::uuid AND d.workspace_id = $2::uuid AND d.kb_id = $3::uuid
      GROUP BY d.id`,
    [datasetId, workspaceId, kbId]
  );
  if (dsRes.rows.length === 0) {
    throw httpError(404, 'Evaluation dataset not found.', 'EVAL_DATASET_NOT_FOUND');
  }
  const caseCount = Number(dsRes.rows[0].case_count || 0);
  if (caseCount === 0) {
    throw httpError(400, 'Cannot launch an evaluation run on an empty dataset.', 'EMPTY_EVAL_DATASET');
  }
  if (caseCount > MAX_EVAL_CASES_PER_RUN) {
    throw httpError(
      400,
      `Dataset has ${caseCount} cases, exceeding the ${MAX_EVAL_CASES_PER_RUN}-case run limit.`,
      'TOO_MANY_EVAL_CASES'
    );
  }

  const mode = String(body?.mode || 'full_rag').trim().toLowerCase();
  if (!EVAL_MODES.has(mode)) {
    throw httpError(400, "mode must be 'retrieval_only' or 'full_rag'.", 'INVALID_EVAL_MODE');
  }

  const rawName = typeof body?.name === 'string' ? body.name.trim() : '';
  const runName = rawName || `${dsRes.rows[0].name} (${mode})`;
  if (runName.length > 160) {
    throw httpError(400, 'Run name must be 160 characters or fewer.', 'INVALID_RUN_NAME');
  }

  let baselineRunId = null;
  if (body?.baseline_run_id) {
    const candidateBase = String(body.baseline_run_id).trim();
    if (!isValidUuid(candidateBase)) {
      throw httpError(400, 'baseline_run_id must be a valid UUID.', 'INVALID_RUN_ID');
    }
    const baseRes = await dbPool.query(
      `SELECT id FROM public.eval_runs
        WHERE id = $1::uuid AND workspace_id = $2::uuid AND kb_id = $3::uuid
        LIMIT 1`,
      [candidateBase, workspaceId, kbId]
    );
    if (baseRes.rows.length === 0) {
      throw httpError(404, 'baseline_run_id not found in this KB.', 'BASELINE_RUN_NOT_FOUND');
    }
    baselineRunId = candidateBase;
  }

  const rawOverrides = isPlainObject(body?.config_overrides) ? body.config_overrides : {};
  const llmConnectionId =
    body?.llm_connection_id !== undefined
      ? body.llm_connection_id
      : rawOverrides.llm_connection_id !== undefined
        ? rawOverrides.llm_connection_id
        : kbRow.default_llm_connection_id || null;
  const judgeLlmConnectionId =
    body?.judge_llm_connection_id !== undefined
      ? body.judge_llm_connection_id
      : rawOverrides.judge_llm_connection_id !== undefined
        ? rawOverrides.judge_llm_connection_id
        : null;

  await verifyWorkspaceConnection(workspaceId, llmConnectionId, 'chat', 'llm_connection_id');
  await verifyWorkspaceConnection(
    workspaceId,
    judgeLlmConnectionId,
    'chat',
    'judge_llm_connection_id'
  );

  const effectiveSystemPrompt =
    rawOverrides.system_prompt !== undefined
      ? validateSystemPrompt(rawOverrides.system_prompt)
      : kbRow.system_prompt;
  const effectiveRetrievalConfig = mergeAndValidateRetrievalConfig(
    kbRow.retrieval_config,
    rawOverrides.retrieval_config
  );
  const effectivePromptConfig = mergeAndValidatePromptConfig(
    kbRow.prompt_config,
    rawOverrides.prompt_config
  );
  const effectiveGenerationConfig = mergeAndValidateGenerationConfig(
    kbRow.generation_config,
    rawOverrides.generation_config
  );
  const effectiveGuardrailConfig = mergeAndValidateGuardrailConfig(
    kbRow.guardrail_config,
    rawOverrides.guardrail_config
  );

  const validatedOverrides = {
    ...(llmConnectionId ? { llm_connection_id: llmConnectionId } : {}),
    ...(judgeLlmConnectionId ? { judge_llm_connection_id: judgeLlmConnectionId } : {}),
    ...(rawOverrides.system_prompt !== undefined ? { system_prompt: effectiveSystemPrompt } : {}),
    ...(isPlainObject(rawOverrides.retrieval_config)
      ? { retrieval_config: effectiveRetrievalConfig }
      : {}),
    ...(isPlainObject(rawOverrides.prompt_config) ? { prompt_config: effectivePromptConfig } : {}),
    ...(isPlainObject(rawOverrides.generation_config)
      ? { generation_config: effectiveGenerationConfig }
      : {}),
    ...(isPlainObject(rawOverrides.guardrail_config)
      ? { guardrail_config: effectiveGuardrailConfig }
      : {}),
  };

  const configSnapshot = {
    embedding_model_id: kbRow.embedding_model_id,
    embedding_dim: kbRow.embedding_dim,
    index_version: Number(kbRow.active_index_version),
    effective_retrieval_config: effectiveRetrievalConfig,
    effective_prompt_config: effectivePromptConfig,
    effective_generation_config: effectiveGenerationConfig,
    effective_guardrail_config: effectiveGuardrailConfig,
    config_overrides: validatedOverrides,
  };

  const client = await dbPool.connect();
  let createdRun;
  let jobId;
  try {
    await client.query('BEGIN');
    const runRes = await client.query(
      `INSERT INTO public.eval_runs (
         workspace_id, kb_id, dataset_id, baseline_run_id, name, mode, status,
         index_version, llm_connection_id, judge_llm_connection_id,
         config_snapshot, total_cases, created_by
       )
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6, 'queued', $7, $8::uuid, $9::uuid, $10::jsonb, $11, $12::uuid)
       RETURNING *`,
      [
        workspaceId,
        kbId,
        datasetId,
        baselineRunId,
        runName,
        mode,
        Number(kbRow.active_index_version),
        llmConnectionId || null,
        judgeLlmConnectionId || null,
        JSON.stringify(configSnapshot),
        caseCount,
        userId,
      ]
    );
    createdRun = runRes.rows[0];
    const jobRes = await client.query(
      `INSERT INTO public.ingestion_jobs (workspace_id, kb_id, job_type, payload, status)
       VALUES ($1::uuid, $2::uuid, 'run_eval', $3::jsonb, 'queued')
       RETURNING id`,
      [workspaceId, kbId, JSON.stringify({ eval_run_id: createdRun.id })]
    );
    jobId = jobRes.rows[0].id;
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }

  nudgeIngestionWorker(requestId);
  return { run: createdRun, job_id: jobId };
}

export async function getEvalRunDetail({
  workspaceId,
  kbId,
  runId,
  limit = 50,
  offset = 0,
  filter = 'all',
}) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(runId)) {
    throw httpError(400, 'Invalid evaluation run ID.', 'INVALID_RUN_ID');
  }
  const runRes = await dbPool.query(
    `SELECT r.*,
            d.name AS dataset_name,
            lc.name AS llm_connection_name,
            jlc.name AS judge_llm_connection_name
       FROM public.eval_runs r
       LEFT JOIN public.eval_datasets d ON d.id = r.dataset_id
       LEFT JOIN public.llm_connections lc ON lc.id = r.llm_connection_id
       LEFT JOIN public.llm_connections jlc ON jlc.id = r.judge_llm_connection_id
      WHERE r.id = $1::uuid AND r.workspace_id = $2::uuid AND r.kb_id = $3::uuid
      LIMIT 1`,
    [runId, workspaceId, kbId]
  );
  if (runRes.rows.length === 0) {
    throw httpError(404, 'Evaluation run not found.', 'EVAL_RUN_NOT_FOUND');
  }

  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const filterMode = String(filter || 'all').trim().toLowerCase();

  let extraWhere = '';
  if (filterMode === 'failures') {
    extraWhere =
      'AND (error_message IS NOT NULL OR abstention_correct = FALSE OR citation_hit = FALSE OR (recall_at_k IS NOT NULL AND recall_at_k < 0.5) OR (faithfulness_score IS NOT NULL AND faithfulness_score < 0.7))';
  } else if (filterMode === 'abstained') {
    extraWhere = 'AND abstained = TRUE';
  }

  const [countRes, resultsRes] = await Promise.all([
    dbPool.query(
      `SELECT COUNT(*)::int AS total
         FROM public.eval_results
        WHERE workspace_id = $1::uuid AND run_id = $2::uuid ${extraWhere}`,
      [workspaceId, runId]
    ),
    dbPool.query(
      `SELECT *
         FROM public.eval_results
        WHERE workspace_id = $1::uuid AND run_id = $2::uuid ${extraWhere}
        ORDER BY created_at ASC
        LIMIT $3 OFFSET $4`,
      [workspaceId, runId, safeLimit, safeOffset]
    ),
  ]);

  return {
    run: runRes.rows[0],
    total_results: Number(countRes.rows[0]?.total || 0),
    limit: safeLimit,
    offset: safeOffset,
    results: resultsRes.rows,
  };
}

export async function cancelEvalRun({ workspaceId, kbId, runId }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(runId)) {
    throw httpError(400, 'Invalid evaluation run ID.', 'INVALID_RUN_ID');
  }
  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `SELECT * FROM public.eval_runs
        WHERE id = $1::uuid AND workspace_id = $2::uuid AND kb_id = $3::uuid
        LIMIT 1`,
      [runId, workspaceId, kbId]
    );
    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Evaluation run not found.', 'EVAL_RUN_NOT_FOUND');
    }
    const existing = existingRes.rows[0];
    if (!['queued', 'running'].includes(existing.status)) {
      await client.query('COMMIT');
      return existing;
    }

    const updatedRes = await client.query(
      `UPDATE public.eval_runs
          SET status = 'cancelled',
              completed_at = COALESCE(completed_at, NOW()),
              updated_at = NOW()
        WHERE id = $1::uuid AND workspace_id = $2::uuid
        RETURNING *`,
      [runId, workspaceId]
    );
    const cancelledJobsRes = await client.query(
      `UPDATE public.ingestion_jobs
          SET status = 'cancelled',
              locked_until = NULL,
              last_error = 'Cancelled by user.',
              updated_at = NOW()
        WHERE workspace_id = $1::uuid
          AND kb_id = $2::uuid
          AND job_type = 'run_eval'
          AND status IN ('queued', 'running')
          AND payload->>'eval_run_id' = $3
        RETURNING id`,
      [workspaceId, kbId, runId]
    );
    await client.query('COMMIT');
    const cancelledJobIds = cancelledJobsRes.rows.map((r) => r.id);
    if (cancelledJobIds.length > 0) {
      await cancelIngestionJobs({ workspaceId, kbId, jobIds: cancelledJobIds });
    }
    return updatedRes.rows[0];
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export async function compareEvalRuns({ workspaceId, kbId, runAId, runBId }) {
  await ensureKbInWorkspace(workspaceId, kbId);
  if (!isValidUuid(runAId) || !isValidUuid(runBId)) {
    throw httpError(400, 'Both runA and runB must be valid UUIDs.', 'INVALID_RUN_ID');
  }

  const runsRes = await dbPool.query(
    `SELECT r.*,
            d.name AS dataset_name,
            lc.name AS llm_connection_name,
            jlc.name AS judge_llm_connection_name
       FROM public.eval_runs r
       LEFT JOIN public.eval_datasets d ON d.id = r.dataset_id
       LEFT JOIN public.llm_connections lc ON lc.id = r.llm_connection_id
       LEFT JOIN public.llm_connections jlc ON jlc.id = r.judge_llm_connection_id
      WHERE r.workspace_id = $1::uuid
        AND r.kb_id = $2::uuid
        AND r.id = ANY($3::uuid[])`,
    [workspaceId, kbId, [runAId, runBId]]
  );
  const byId = new Map(runsRes.rows.map((r) => [String(r.id), r]));
  const runA = byId.get(runAId);
  const runB = byId.get(runBId);
  if (!runA || !runB) {
    throw httpError(404, 'One or both evaluation runs were not found in this KB.', 'EVAL_RUN_NOT_FOUND');
  }

  const datasetIds = Array.from(new Set([runA.dataset_id, runB.dataset_id]));
  const [casesRes, resultsARes, resultsBRes] = await Promise.all([
    dbPool.query(
      `SELECT id, question, expect_abstention
         FROM public.eval_cases
        WHERE workspace_id = $1::uuid AND dataset_id = ANY($2::uuid[])`,
      [workspaceId, datasetIds]
    ),
    dbPool.query(
      `SELECT * FROM public.eval_results
        WHERE workspace_id = $1::uuid AND run_id = $2::uuid
        ORDER BY created_at ASC`,
      [workspaceId, runAId]
    ),
    dbPool.query(
      `SELECT * FROM public.eval_results
        WHERE workspace_id = $1::uuid AND run_id = $2::uuid
        ORDER BY created_at ASC`,
      [workspaceId, runBId]
    ),
  ]);

  const casesMetaById = new Map(casesRes.rows.map((c) => [String(c.id), c]));
  return computeEvalComparison({
    runA,
    runB,
    casesMetaById,
    resultsA: resultsARes.rows,
    resultsB: resultsBRes.rows,
  });
}
