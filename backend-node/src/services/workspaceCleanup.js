import { createClient } from '@supabase/supabase-js';
import { dbPool } from './db.js';

const DOCUMENTS_BUCKET = 'documents';
const STORAGE_REMOVE_BATCH_SIZE = 100;

let cachedStorageAdmin = null;
let cachedStorageAdminKey = '';

export function getSupabaseStorageAdmin() {
  const url = process.env.SUPABASE_URL || 'http://localhost:54421';
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY || 'dummy';
  const cacheKey = `${url}|${serviceKey}`;
  if (cachedStorageAdmin && cachedStorageAdminKey === cacheKey) {
    return cachedStorageAdmin;
  }
  cachedStorageAdmin = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  cachedStorageAdminKey = cacheKey;
  return cachedStorageAdmin;
}

/**
 * Removes a list of paths from the private `documents` bucket in safe batches.
 *
 * @param {string[]} rawPaths
 * @returns {Promise<{ deletedPaths: number, errors: string[] }>}
 */
export async function removeStorageBlobs(rawPaths) {
  const paths = [...new Set((rawPaths || []).map((p) => String(p || '').trim()).filter(Boolean))];
  if (paths.length === 0) {
    return { deletedPaths: 0, errors: [] };
  }

  const supabaseAdmin = getSupabaseStorageAdmin();
  let deletedPaths = 0;
  const errors = [];

  for (let i = 0; i < paths.length; i += STORAGE_REMOVE_BATCH_SIZE) {
    const batch = paths.slice(i, i + STORAGE_REMOVE_BATCH_SIZE);
    try {
      const { error } = await supabaseAdmin.storage
        .from(DOCUMENTS_BUCKET)
        .remove(batch);
      if (error) {
        errors.push(error.message || 'Storage remove failed');
      } else {
        deletedPaths += batch.length;
      }
    } catch (err) {
      errors.push(err?.message || 'Storage remove exception');
    }
  }

  return { deletedPaths, errors };
}

/**
 * Collects unique non-empty source and segment Storage paths from `kb_documents` rows.
 *
 * @param {Array<{ storage_path?: string | null, segments_storage_path?: string | null }>} rows
 * @returns {string[]}
 */
export function collectStoragePathsFromRows(rows) {
  const seen = new Set();
  const out = [];
  for (const row of rows || []) {
    for (const candidate of [row?.storage_path, row?.segments_storage_path]) {
      const clean = String(candidate || '').trim();
      if (clean && !seen.has(clean)) {
        seen.add(clean);
        out.push(clean);
      }
    }
  }
  return out;
}

/**
 * Purges all private Supabase Storage blobs referenced by `public.kb_documents`
 * inside one or more workspaces. Must be called BEFORE deleting workspace rows
 * so DB cascades do not orphan private object storage files.
 *
 * @param {string[]} workspaceIds
 * @returns {Promise<{ deletedPaths: number, errors: string[] }>}
 */
export async function purgeWorkspaceStorageBlobs(workspaceIds) {
  const uniqueIds = [...new Set((workspaceIds || []).filter(Boolean))];
  if (uniqueIds.length === 0) {
    return { deletedPaths: 0, errors: [] };
  }

  const { rows } = await dbPool.query(
    `SELECT storage_path, segments_storage_path
       FROM public.kb_documents
      WHERE workspace_id = ANY($1::uuid[])
        AND (
          (storage_path IS NOT NULL AND length(trim(storage_path)) > 0)
          OR (segments_storage_path IS NOT NULL AND length(trim(segments_storage_path)) > 0)
        )`,
    [uniqueIds]
  );

  return removeStorageBlobs(collectStoragePathsFromRows(rows));
}

/**
 * Purges all private Supabase Storage blobs referenced by `public.kb_documents`
 * for a single Knowledge Base before deleting the KB row.
 *
 * @param {string} workspaceId
 * @param {string} kbId
 * @returns {Promise<{ deletedPaths: number, errors: string[] }>}
 */
export async function purgeKnowledgeBaseStorageBlobs(workspaceId, kbId) {
  if (!workspaceId || !kbId) {
    return { deletedPaths: 0, errors: [] };
  }

  const { rows } = await dbPool.query(
    `SELECT storage_path, segments_storage_path
       FROM public.kb_documents
      WHERE workspace_id = $1::uuid
        AND kb_id = $2::uuid
        AND (
          (storage_path IS NOT NULL AND length(trim(storage_path)) > 0)
          OR (segments_storage_path IS NOT NULL AND length(trim(segments_storage_path)) > 0)
        )`,
    [workspaceId, kbId]
  );

  return removeStorageBlobs(collectStoragePathsFromRows(rows));
}
