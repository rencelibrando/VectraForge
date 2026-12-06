/**
 * Append-only Knowledge Base configuration version snapshots and structural diff helpers.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { dbPool } from './db.js';

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function extractKbConfigSnapshot(kbRow) {
  if (!kbRow || typeof kbRow !== 'object') return {};
  return {
    system_prompt: kbRow.system_prompt ?? '',
    chunking_strategy: kbRow.chunking_strategy ?? 'recursive',
    chunk_size: Number(kbRow.chunk_size ?? 512),
    chunk_overlap: Number(kbRow.chunk_overlap ?? 64),
    chunking_config: kbRow.chunking_config ?? {},
    processing_config: kbRow.processing_config ?? {},
    retrieval_config: kbRow.retrieval_config ?? {},
    prompt_config: kbRow.prompt_config ?? {},
    generation_config: kbRow.generation_config ?? {},
    guardrail_config: kbRow.guardrail_config ?? {},
  };
}

function isPlainObj(v) {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export function diffConfigSnapshots(fromObj, toObj, prefix = '') {
  const changes = [];
  const a = isPlainObj(fromObj) ? fromObj : {};
  const b = isPlainObj(toObj) ? toObj : {};
  const keys = Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).sort();

  for (const key of keys) {
    const path = prefix ? `${prefix}.${key}` : key;
    const hasA = Object.prototype.hasOwnProperty.call(a, key);
    const hasB = Object.prototype.hasOwnProperty.call(b, key);
    const valA = a[key];
    const valB = b[key];

    if (!hasA && hasB) {
      changes.push({ path, before: null, after: valB, kind: 'added' });
    } else if (hasA && !hasB) {
      changes.push({ path, before: valA, after: null, kind: 'removed' });
    } else if (isPlainObj(valA) && isPlainObj(valB)) {
      changes.push(...diffConfigSnapshots(valA, valB, path));
    } else if (JSON.stringify(valA) !== JSON.stringify(valB)) {
      changes.push({ path, before: valA, after: valB, kind: 'changed' });
    }
  }
  return changes;
}

export async function ensureBaselineKbSnapshot({
  workspaceId,
  kbId,
  kbRow,
  userId = null,
  client,
}) {
  if (!client || !isValidUuid(workspaceId) || !isValidUuid(kbId) || !kbRow) return null;
  const countRes = await client.query(
    'SELECT COUNT(*)::int AS cnt FROM public.kb_config_versions WHERE workspace_id = $1::uuid AND kb_id = $2::uuid',
    [workspaceId, kbId]
  );
  if (Number(countRes.rows[0]?.cnt || 0) > 0) {
    return null;
  }
  return recordKbConfigVersionSnapshot({
    workspaceId,
    kbId,
    kbRow,
    changeSummary: 'Initial Knowledge Base configuration',
    userId,
    client,
  });
}

export async function recordKbConfigVersionSnapshot({
  workspaceId,
  kbId,
  kbRow,
  changeSummary = 'Updated Knowledge Base configuration',
  blueprintId = null,
  userId = null,
  client = null,
}) {
  if (!isValidUuid(workspaceId) || !isValidUuid(kbId)) return null;
  const snapshot = extractKbConfigSnapshot(kbRow);
  const safeSummary = String(changeSummary || '').trim().slice(0, 240);
  const safeBlueprintId = isValidUuid(blueprintId) ? blueprintId : null;
  const safeUserId = isValidUuid(userId) ? userId : null;

  const execute = async (runner) => {
    const { rows } = await runner.query(
      `INSERT INTO public.kb_config_versions (
         workspace_id, kb_id, version_number, change_summary, blueprint_id, config_snapshot, created_by
       )
       SELECT
         $1::uuid,
         $2::uuid,
         COALESCE(MAX(version_number), 0) + 1,
         $3,
         $4::uuid,
         $5::jsonb,
         $6::uuid
       FROM public.kb_config_versions
       WHERE kb_id = $2::uuid AND workspace_id = $1::uuid
       RETURNING id, workspace_id, kb_id, version_number, change_summary, blueprint_id, config_snapshot, created_by, created_at`,
      [workspaceId, kbId, safeSummary, safeBlueprintId, JSON.stringify(snapshot), safeUserId]
    );
    return rows[0] || null;
  };

  if (client) {
    return execute(client);
  }

  const ownedClient = await dbPool.connect();
  try {
    await ownedClient.query('BEGIN');
    await ownedClient.query(
      'SELECT id FROM public.knowledge_bases WHERE id = $1::uuid AND workspace_id = $2::uuid FOR UPDATE',
      [kbId, workspaceId]
    );
    const created = await execute(ownedClient);
    await ownedClient.query('COMMIT');
    return created;
  } catch (err) {
    await ownedClient.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    ownedClient.release();
  }
}

export async function listKbConfigVersions({ workspaceId, kbId, limit = 50 }) {
  if (!isValidUuid(kbId)) {
    throw httpError(400, 'Invalid Knowledge Base ID.', 'INVALID_KB_ID');
  }
  const kbCheck = await dbPool.query(
    'SELECT id, name FROM public.knowledge_bases WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
    [kbId, workspaceId]
  );
  if (kbCheck.rows.length === 0) {
    throw httpError(404, 'Knowledge Base not found.', 'KB_NOT_FOUND');
  }

  const parsedLimit = Number.parseInt(String(limit ?? 50), 10);
  const safeLimit = Number.isInteger(parsedLimit) ? Math.max(1, Math.min(100, parsedLimit)) : 50;

  const { rows } = await dbPool.query(
    `SELECT
       v.id,
       v.workspace_id,
       v.kb_id,
       v.version_number,
       v.change_summary,
       v.blueprint_id,
       bp.name AS blueprint_name,
       v.config_snapshot,
       v.created_by,
       p.full_name AS creator_name,
       v.created_at
     FROM public.kb_config_versions v
     LEFT JOIN public.pipeline_blueprints bp
       ON bp.id = v.blueprint_id AND bp.workspace_id = v.workspace_id
     LEFT JOIN public.profiles p
       ON p.id = v.created_by
     WHERE v.workspace_id = $1::uuid AND v.kb_id = $2::uuid
     ORDER BY v.version_number DESC
     LIMIT $3`,
    [workspaceId, kbId, safeLimit]
  );

  return {
    kb_id: kbId,
    kb_name: kbCheck.rows[0].name,
    versions: rows,
  };
}

export async function diffKbConfigVersions({ workspaceId, kbId, fromVersionId, toVersionId }) {
  if (!isValidUuid(kbId) || !isValidUuid(fromVersionId) || !isValidUuid(toVersionId)) {
    throw httpError(400, 'kbId, from, and to must be valid UUIDs.', 'INVALID_VERSION_ID');
  }

  const { rows } = await dbPool.query(
    `SELECT id, version_number, change_summary, config_snapshot, created_at
       FROM public.kb_config_versions
      WHERE workspace_id = $1::uuid
        AND kb_id = $2::uuid
        AND id = ANY($3::uuid[])`,
    [workspaceId, kbId, [fromVersionId, toVersionId]]
  );
  const byId = new Map(rows.map((r) => [String(r.id), r]));
  const fromVer = byId.get(fromVersionId);
  const toVer = byId.get(toVersionId);
  if (!fromVer || !toVer) {
    throw httpError(404, 'One or both configuration versions were not found.', 'VERSION_NOT_FOUND');
  }

  const changes = diffConfigSnapshots(fromVer.config_snapshot, toVer.config_snapshot);
  return {
    from_version: fromVer,
    to_version: toVer,
    changes,
  };
}
