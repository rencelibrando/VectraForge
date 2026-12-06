/**
 * Cross-KB Content & Freshness Hub service and workspace metadata taxonomy / ACL registry.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { recordWorkspaceAuditEvent } from './auditLogger.js';
import { dbPool } from './db.js';
import { bulkDocumentAction, INTERNAL_DOC_META_KEYS } from './documentLifecycleService.js';

const VALID_TRIAGE_MODES = new Set([
  'all',
  'active',
  'expiring_soon',
  'expired',
  'error',
  'ocr_warnings',
  'archived',
]);
const VALID_TAXONOMY_TYPES = new Set(['tag_key', 'acl_group']);
const TAG_KEY_RE = /^[a-zA-Z0-9_.\-]{1,64}$/;
const ACL_GROUP_RE = /^[a-zA-Z0-9_.\-:@/]{1,64}$/;

function escapeIlike(raw) {
  return String(raw || '').replace(/[\\%_]/g, (m) => `\\${m}`);
}

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function clampInt(raw, fallback, min, max) {
  const parsed = Number.parseInt(String(raw ?? fallback), 10);
  if (!Number.isInteger(parsed)) return fallback;
  return Math.max(min, Math.min(max, parsed));
}

function extractUserTags(metadata) {
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    return { tags: {}, allowed_groups: [], warnings: [] };
  }
  const tags = {};
  for (const [k, v] of Object.entries(metadata)) {
    if (k === 'allowed_groups' || INTERNAL_DOC_META_KEYS.has(k)) continue;
    tags[k] = v;
  }
  const allowedGroups = Array.isArray(metadata.allowed_groups)
    ? metadata.allowed_groups.map((g) => String(g))
    : [];
  const warnings = Array.isArray(metadata.warnings)
    ? metadata.warnings.map((w) => String(w))
    : [];
  return { tags, allowed_groups: allowedGroups, warnings };
}

function deriveFreshnessStatus(row, expiringDays) {
  if (row.lifecycle_status === 'archived') return 'archived';
  if (!row.expires_at) return 'active';
  const expMs = new Date(row.expires_at).getTime();
  if (Number.isNaN(expMs)) return 'active';
  const now = Date.now();
  if (expMs <= now) return 'expired';
  if (expMs <= now + expiringDays * 86_400_000) return 'expiring_soon';
  return 'active';
}

export async function getWorkspaceDocumentsOverview({
  workspaceId,
  triage = 'all',
  kbId = '',
  tagKey = '',
  aclGroup = '',
  search = '',
  expiringDays = 14,
  limit = 25,
  offset = 0,
}) {
  const safeExpiringDays = clampInt(expiringDays, 14, 1, 365);
  const safeLimit = clampInt(limit, 25, 1, 100);
  const safeOffset = clampInt(offset, 0, 0, 100_000);

  const cleanTriage = String(triage || 'all').trim().toLowerCase();
  if (!VALID_TRIAGE_MODES.has(cleanTriage)) {
    throw httpError(400, `Unsupported triage mode '${cleanTriage}'.`, 'INVALID_TRIAGE_MODE');
  }

  const conditions = ['d.workspace_id = $1::uuid'];
  const params = [workspaceId];

  const cleanKbId = String(kbId || '').trim();
  if (cleanKbId && cleanKbId !== 'all') {
    if (!isValidUuid(cleanKbId)) {
      throw httpError(400, 'kb_id must be a valid UUID.', 'INVALID_KB_ID');
    }
    params.push(cleanKbId);
    conditions.push(`d.kb_id = $${params.length}::uuid`);
  }

  if (cleanTriage === 'expiring_soon') {
    params.push(safeExpiringDays);
    conditions.push(
      `d.lifecycle_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at > NOW() AND d.expires_at <= NOW() + make_interval(days => $${params.length}::int)`
    );
  } else if (cleanTriage === 'expired') {
    conditions.push(`d.lifecycle_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at <= NOW()`);
  } else if (cleanTriage === 'error') {
    conditions.push(`d.status = 'error'`);
  } else if (cleanTriage === 'ocr_warnings') {
    conditions.push(`jsonb_typeof(d.metadata->'warnings') = 'array' AND jsonb_array_length(d.metadata->'warnings') > 0`);
  } else if (cleanTriage === 'archived') {
    conditions.push(`d.lifecycle_status = 'archived'`);
  } else if (cleanTriage === 'active') {
    conditions.push(`d.lifecycle_status = 'active' AND (d.expires_at IS NULL OR d.expires_at > NOW())`);
  }

  const cleanTagKey = String(tagKey || '').trim();
  if (cleanTagKey && cleanTagKey !== 'all') {
    if (
      !TAG_KEY_RE.test(cleanTagKey) ||
      cleanTagKey === 'allowed_groups' ||
      INTERNAL_DOC_META_KEYS.has(cleanTagKey)
    ) {
      throw httpError(400, `Invalid or reserved tag_key filter '${cleanTagKey}'.`, 'INVALID_TAG_KEY');
    }
    params.push(cleanTagKey);
    conditions.push(`d.metadata ? $${params.length}`);
  }

  const cleanAcl = String(aclGroup || '').trim();
  if (cleanAcl && cleanAcl !== 'all') {
    params.push(JSON.stringify([cleanAcl]));
    conditions.push(`(d.metadata->'allowed_groups') @> $${params.length}::jsonb`);
  }

  const cleanSearch = String(search || '').trim();
  if (cleanSearch) {
    params.push(`%${escapeIlike(cleanSearch)}%`);
    const p = `$${params.length}`;
    conditions.push(
      `(d.filename ILIKE ${p} ESCAPE '\\' OR COALESCE(kb.name, '') ILIKE ${p} ESCAPE '\\' OR COALESCE(d.error_message, '') ILIKE ${p} ESCAPE '\\')`
    );
  }

  const whereSql = conditions.join(' AND ');
  const limitIdx = params.length + 1;
  const offsetIdx = params.length + 2;

  const [kpiRes, countRes, listRes] = await Promise.all([
    dbPool.query(
      `SELECT
         COUNT(*)::int AS total_documents,
         COUNT(*) FILTER (WHERE status = 'ready')::int AS ready_count,
         COUNT(*) FILTER (
           WHERE lifecycle_status = 'active'
             AND expires_at IS NOT NULL
             AND expires_at > NOW()
             AND expires_at <= NOW() + make_interval(days => $2::int)
         )::int AS expiring_soon_count,
         COUNT(*) FILTER (
           WHERE lifecycle_status = 'active'
             AND expires_at IS NOT NULL
             AND expires_at <= NOW()
         )::int AS expired_count,
         COUNT(*) FILTER (WHERE status = 'error')::int AS error_count,
         COUNT(*) FILTER (
           WHERE jsonb_typeof(metadata->'warnings') = 'array'
             AND jsonb_array_length(metadata->'warnings') > 0
         )::int AS ocr_warnings_count,
         COUNT(*) FILTER (WHERE lifecycle_status = 'archived')::int AS archived_count
       FROM public.kb_documents
       WHERE workspace_id = $1::uuid`,
      [workspaceId, safeExpiringDays]
    ),
    dbPool.query(
      `SELECT COUNT(*)::int AS total
         FROM public.kb_documents d
         JOIN public.knowledge_bases kb
           ON kb.id = d.kb_id AND kb.workspace_id = d.workspace_id
        WHERE ${whereSql}`,
      params
    ),
    dbPool.query(
      `SELECT
         d.id,
         d.workspace_id,
         d.kb_id,
         kb.name AS kb_name,
         d.filename,
         d.mime_type,
         d.file_size_bytes,
         d.status,
         d.progress,
         d.chunk_count,
         d.token_count,
         d.error_message,
         d.lifecycle_status,
         d.effective_date,
         d.expires_at,
         d.detected_language,
         d.metadata,
         d.created_at,
         d.updated_at,
         p.full_name AS uploader_name
       FROM public.kb_documents d
       JOIN public.knowledge_bases kb
         ON kb.id = d.kb_id AND kb.workspace_id = d.workspace_id
       LEFT JOIN public.profiles p
         ON p.id = d.uploaded_by
       WHERE ${whereSql}
       ORDER BY
         CASE WHEN d.status = 'error' THEN 0
              WHEN d.lifecycle_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at <= NOW() THEN 1
              WHEN d.lifecycle_status = 'active' AND d.expires_at IS NOT NULL THEN 2
              ELSE 3 END ASC,
         d.expires_at ASC NULLS LAST,
         d.updated_at DESC
       LIMIT $${limitIdx} OFFSET $${offsetIdx}`,
      [...params, safeLimit, safeOffset]
    ),
  ]);

  const k = kpiRes.rows[0] || {};
  return {
    kpis: {
      total_documents: Number(k.total_documents || 0),
      ready_count: Number(k.ready_count || 0),
      expiring_soon_count: Number(k.expiring_soon_count || 0),
      expired_count: Number(k.expired_count || 0),
      error_count: Number(k.error_count || 0),
      ocr_warnings_count: Number(k.ocr_warnings_count || 0),
      archived_count: Number(k.archived_count || 0),
    },
    documents: listRes.rows.map((row) => {
      const { tags, allowed_groups, warnings } = extractUserTags(row.metadata);
      return {
        id: row.id,
        workspace_id: row.workspace_id,
        kb_id: row.kb_id,
        kb_name: row.kb_name,
        filename: row.filename,
        mime_type: row.mime_type || null,
        file_size_bytes: Number(row.file_size_bytes || 0),
        status: row.status,
        progress: Number(row.progress || 0),
        chunk_count: Number(row.chunk_count || 0),
        token_count: Number(row.token_count || 0),
        error_message: row.error_message || null,
        lifecycle_status: row.lifecycle_status || 'active',
        freshness_status: deriveFreshnessStatus(row, safeExpiringDays),
        effective_date: row.effective_date || null,
        expires_at: row.expires_at || null,
        detected_language: row.detected_language || null,
        tags,
        allowed_groups,
        warnings,
        uploader_name: row.uploader_name || null,
        created_at: row.created_at,
        updated_at: row.updated_at,
      };
    }),
    total: Number(countRes.rows[0]?.total || 0),
    limit: safeLimit,
    offset: safeOffset,
    expiring_days: safeExpiringDays,
  };
}

export async function runWorkspaceBulkDocumentAction({
  workspaceId,
  action,
  items,
  tags,
  actor = {},
}) {
  if (!Array.isArray(items) || items.length === 0) {
    throw httpError(400, 'items must be a non-empty array of { kb_id, document_id }.', 'INVALID_ITEMS');
  }
  if (items.length > 100) {
    throw httpError(400, 'At most 100 documents may be modified per workspace bulk call.', 'TOO_MANY_DOCUMENTS');
  }

  const byKb = new Map();
  for (const entry of items) {
    const kbId = String(entry?.kb_id || '').trim();
    const docId = String(entry?.document_id || '').trim();
    if (!isValidUuid(kbId) || !isValidUuid(docId)) {
      throw httpError(400, 'Each bulk item requires valid kb_id and document_id UUIDs.', 'INVALID_ITEMS');
    }
    if (!byKb.has(kbId)) byKb.set(kbId, new Set());
    byKb.get(kbId).add(docId);
  }

  const kbIds = Array.from(byKb.keys());
  const kbCheck = await dbPool.query(
    `SELECT id, name, status
       FROM public.knowledge_bases
      WHERE workspace_id = $1::uuid AND id = ANY($2::uuid[])`,
    [workspaceId, kbIds]
  );
  if (kbCheck.rows.length !== kbIds.length) {
    throw httpError(404, 'One or more target Knowledge Bases were not found in this workspace.', 'KB_NOT_FOUND');
  }
  if (String(action || '').trim().toLowerCase() === 'delete') {
    const busyKb = kbCheck.rows.find((row) => row.status === 'reindexing');
    if (busyKb) {
      throw httpError(
        409,
        `Cannot delete documents from "${busyKb.name}" while it is re-indexing.`,
        'KB_REINDEXING'
      );
    }
  }

  let totalProcessed = 0;
  const perKb = [];
  for (const [kbId, docSet] of byKb.entries()) {
    const res = await bulkDocumentAction({
      workspaceId,
      kbId,
      action,
      documentIds: Array.from(docSet),
      tags,
      actor,
    });
    totalProcessed += Number(res.affected_count || 0);
    perKb.push({ kb_id: kbId, affected_count: Number(res.affected_count || 0) });
  }

  return {
    action,
    processed: totalProcessed,
    per_kb: perKb,
  };
}

export async function listWorkspaceTaxonomy(workspaceId) {
  const { rows } = await dbPool.query(
    `SELECT id, workspace_id, entry_type, key, label, description, allowed_values, created_by, created_at, updated_at
       FROM public.workspace_metadata_taxonomy
      WHERE workspace_id = $1::uuid
      ORDER BY entry_type ASC, key ASC`,
    [workspaceId]
  );
  return rows;
}

export async function upsertWorkspaceTaxonomyEntry({
  workspaceId,
  userId,
  entryType,
  key,
  label,
  description = '',
  allowedValues = [],
  actor = {},
}) {
  const cleanType = String(entryType || '').trim().toLowerCase();
  if (!VALID_TAXONOMY_TYPES.has(cleanType)) {
    throw httpError(400, 'entry_type must be tag_key or acl_group.', 'INVALID_TAXONOMY_TYPE');
  }
  const cleanKey = String(key || '').trim();
  const keyRe = cleanType === 'tag_key' ? TAG_KEY_RE : ACL_GROUP_RE;
  if (!keyRe.test(cleanKey)) {
    throw httpError(
      400,
      cleanType === 'tag_key'
        ? 'Tag key must be 1-64 characters of alphanumeric, _, ., or -.'
        : 'ACL group key must be 1-64 characters of alphanumeric, _, ., -, :, @, or /.',
      'INVALID_TAXONOMY_KEY'
    );
  }
  if (cleanType === 'tag_key' && (cleanKey === 'allowed_groups' || INTERNAL_DOC_META_KEYS.has(cleanKey))) {
    throw httpError(400, `Tag key '${cleanKey}' is reserved for internal system metadata.`, 'RESERVED_TAXONOMY_KEY');
  }
  const cleanLabel = String(label || cleanKey).trim().slice(0, 120);
  if (!cleanLabel) {
    throw httpError(400, 'label is required.', 'INVALID_TAXONOMY_LABEL');
  }
  const cleanDesc = String(description || '').trim().slice(0, 400);

  let cleanAllowed = [];
  if (cleanType === 'tag_key' && Array.isArray(allowedValues)) {
    const seen = new Set();
    for (const raw of allowedValues.slice(0, 50)) {
      const val = String(raw || '').trim().slice(0, 64);
      if (val && !seen.has(val)) {
        seen.add(val);
        cleanAllowed.push(val);
      }
    }
  }

  const { rows } = await dbPool.query(
    `INSERT INTO public.workspace_metadata_taxonomy (
       workspace_id, entry_type, key, label, description, allowed_values, created_by
     )
     VALUES ($1::uuid, $2, $3, $4, $5, $6::text[], $7::uuid)
     ON CONFLICT (workspace_id, entry_type, key)
     DO UPDATE SET
       label = EXCLUDED.label,
       description = EXCLUDED.description,
       allowed_values = EXCLUDED.allowed_values,
       updated_at = NOW()
     RETURNING id, workspace_id, entry_type, key, label, description, allowed_values, created_by, created_at, updated_at`,
    [workspaceId, cleanType, cleanKey, cleanLabel, cleanDesc, cleanAllowed, userId || null]
  );

  const entry = rows[0];
  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'taxonomy.upserted',
    resourceType: 'metadata_taxonomy',
    resourceId: entry.id,
    summary: `Saved ${cleanType} '${cleanKey}' in workspace taxonomy`,
    diffMetadata: { entry_type: cleanType, key: cleanKey, allowed_values: cleanAllowed },
  });

  return entry;
}

export async function deleteWorkspaceTaxonomyEntry({ workspaceId, entryId, actor = {} }) {
  if (!isValidUuid(entryId)) {
    throw httpError(400, 'Invalid taxonomy entry ID.', 'INVALID_TAXONOMY_ID');
  }
  const { rows } = await dbPool.query(
    `DELETE FROM public.workspace_metadata_taxonomy
      WHERE id = $1::uuid AND workspace_id = $2::uuid
      RETURNING id, entry_type, key`,
    [entryId, workspaceId]
  );
  if (rows.length === 0) {
    throw httpError(404, 'Taxonomy entry not found.', 'TAXONOMY_NOT_FOUND');
  }

  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'taxonomy.deleted',
    resourceType: 'metadata_taxonomy',
    resourceId: rows[0].id,
    summary: `Removed ${rows[0].entry_type} '${rows[0].key}' from workspace taxonomy`,
    diffMetadata: { entry_type: rows[0].entry_type, key: rows[0].key },
  });

  return { deleted: true, id: rows[0].id };
}
