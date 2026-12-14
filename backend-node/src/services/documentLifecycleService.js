/**
 * B2B document lifecycle, zero-re-embedding metadata tag propagation, bulk ops, and chunk suppression.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { cancelIngestionJobs, nudgeIngestionWorker, ragFetch } from '../utils/ragClient.js';
import { recordWorkspaceAuditEvent } from './auditLogger.js';
import { dbPool } from './db.js';
import { formatDocumentRow, loadScopedKb, DOCUMENT_PUBLIC_COLUMNS } from './documentService.js';
import { collectStoragePathsFromRows, removeStorageBlobs } from './workspaceCleanup.js';

export const INTERNAL_DOC_META_KEYS = new Set([
  'warnings',
  'segment_count',
  'segments_preview',
  'embedding_model_id',
  'embedding_dim',
  'index_version',
  'chunking_strategy',
  'ocr_engine',
  'ocr_confidence',
  'ocr_page_count',
  'ocr_source',
  'doc_title',
  'keywords',
  'sections',
  'detected_language',
  'fts_language',
  'quality_metrics',
  'segments_storage_path',
  'profile_id',
  'profile_slug',
]);

export const CHUNK_INTERNAL_META_KEYS = [
  'filename',
  'page_number',
  'section_heading',
  'heading_path',
  'sheet_name',
  'slide_number',
  'row_range',
  'ocr_extracted',
  'window_before',
  'window_after',
  'parent_chunk_id',
  'chunk_role',
  'profile_id',
  'profile_slug',
];

const BULK_ACTIONS = new Set(['retry', 'delete', 'archive', 'activate', 'tag']);
const LIFECYCLE_STATUSES = new Set(['active', 'archived']);
const TAG_KEY_RE = /^[a-zA-Z0-9_.\-]{1,64}$/;
const ACL_GROUP_RE = /^[a-zA-Z0-9_.\-:@/]{1,64}$/;
const DATE_ONLY_RE = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isPlainObject(val) {
  return Boolean(val) && typeof val === 'object' && !Array.isArray(val);
}

export function validateDocumentTags(rawTags) {
  if (rawTags === null || rawTags === undefined) return {};
  if (!isPlainObject(rawTags)) {
    throw httpError(400, 'tags must be a JSON object.', 'INVALID_TAGS');
  }
  const entries = Object.entries(rawTags);
  if (entries.length > 30) {
    throw httpError(400, 'At most 30 metadata tag keys are allowed per document.', 'INVALID_TAGS');
  }

  const clean = {};
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey || '').trim();
    if (!TAG_KEY_RE.test(key)) {
      throw httpError(400, `Invalid metadata tag key '${rawKey}'.`, 'INVALID_TAGS');
    }
    if (INTERNAL_DOC_META_KEYS.has(key)) {
      continue;
    }
    if (key === 'allowed_groups') {
      if (rawVal === null) continue;
      if (!Array.isArray(rawVal) || rawVal.length > 64) {
        throw httpError(
          400,
          'allowed_groups must be an array of up to 64 group identifiers.',
          'INVALID_ACL_GROUPS'
        );
      }
      const deduped = [];
      const seen = new Set();
      for (const item of rawVal) {
        if (typeof item !== 'string' || !ACL_GROUP_RE.test(item.trim())) {
          throw httpError(400, 'Invalid ACL group identifier in allowed_groups.', 'INVALID_ACL_GROUPS');
        }
        const trimmed = item.trim();
        if (!seen.has(trimmed)) {
          seen.add(trimmed);
          deduped.push(trimmed);
        }
      }
      clean.allowed_groups = deduped;
      continue;
    }

    if (
      rawVal === null ||
      typeof rawVal === 'boolean' ||
      (typeof rawVal === 'number' && Number.isFinite(rawVal))
    ) {
      clean[key] = rawVal;
    } else if (typeof rawVal === 'string') {
      if (rawVal.length > 512) {
        throw httpError(400, `Tag '${key}' value exceeds 512 characters.`, 'INVALID_TAGS');
      }
      clean[key] = rawVal;
    } else if (Array.isArray(rawVal) && rawVal.length <= 64) {
      clean[key] = rawVal.map((el) => {
        if (
          typeof el === 'string' ||
          typeof el === 'boolean' ||
          (typeof el === 'number' && Number.isFinite(el))
        ) {
          return typeof el === 'string' ? el.slice(0, 128) : el;
        }
        throw httpError(400, `Tag array '${key}' must contain scalar values only.`, 'INVALID_TAGS');
      });
    } else {
      throw httpError(
        400,
        `Tag '${key}' must be a string, finite number, boolean, null, or scalar array.`,
        'INVALID_TAGS'
      );
    }
  }
  return clean;
}

export function validateOptionalDateOnly(rawValue, fieldName) {
  if (rawValue === undefined) return undefined;
  if (rawValue === null || rawValue === '') return null;
  const text = String(rawValue).trim();
  if (!DATE_ONLY_RE.test(text)) {
    throw httpError(400, `${fieldName} must be formatted as YYYY-MM-DD or null.`, 'INVALID_DATE');
  }
  const parsed = new Date(`${text}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw httpError(400, `${fieldName} is not a valid calendar date.`, 'INVALID_DATE');
  }
  return text;
}

export function validateOptionalTimestamp(rawValue, fieldName) {
  if (rawValue === undefined) return undefined;
  if (rawValue === null || rawValue === '') return null;
  const text = String(rawValue).trim();
  const ms = Date.parse(text);
  if (Number.isNaN(ms)) {
    throw httpError(400, `${fieldName} must be a valid ISO-8601 timestamp or null.`, 'INVALID_TIMESTAMP');
  }
  return new Date(ms).toISOString();
}

export function mergeDocMetadataPreservingInternal(existingMeta, nextUserTags) {
  const preserved = {};
  const src = isPlainObject(existingMeta) ? existingMeta : {};
  for (const key of INTERNAL_DOC_META_KEYS) {
    if (key in src) {
      preserved[key] = src[key];
    }
  }
  return { ...nextUserTags, ...preserved };
}

export async function updateDocumentMetadata({
  workspaceId,
  kbId,
  docId,
  patch,
  actor = {},
}) {
  const kb = await loadScopedKb(workspaceId, kbId);
  const cleanDocId = String(docId || '').trim();
  if (!isValidUuid(cleanDocId)) {
    throw httpError(400, 'Invalid document ID.', 'INVALID_DOC_ID');
  }
  if (!isPlainObject(patch)) {
    throw httpError(400, 'Request body must be a JSON object.', 'INVALID_BODY');
  }

  const hasTags = 'tags' in patch;
  const nextTags = hasTags ? validateDocumentTags(patch.tags) : null;
  const nextEffectiveDate = validateOptionalDateOnly(patch.effective_date, 'effective_date');
  const nextExpiresAt = validateOptionalTimestamp(patch.expires_at, 'expires_at');

  let nextLifecycleStatus;
  if ('lifecycle_status' in patch) {
    const ls = String(patch.lifecycle_status || '').trim().toLowerCase();
    if (!LIFECYCLE_STATUSES.has(ls)) {
      throw httpError(
        400,
        "lifecycle_status must be 'active' or 'archived'.",
        'INVALID_LIFECYCLE_STATUS'
      );
    }
    nextLifecycleStatus = ls;
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const lockRes = await client.query(
      `SELECT ${DOCUMENT_PUBLIC_COLUMNS}
         FROM public.kb_documents
        WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
        FOR UPDATE`,
      [cleanDocId, kb.id, workspaceId]
    );
    if (lockRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Document not found.', 'NOT_FOUND');
    }
    const existing = lockRes.rows[0];
    const nextMeta = hasTags
      ? mergeDocMetadataPreservingInternal(existing.metadata, nextTags)
      : existing.metadata;

    const finalEffectiveDate =
      nextEffectiveDate !== undefined ? nextEffectiveDate : existing.effective_date;
    const finalExpiresAt = nextExpiresAt !== undefined ? nextExpiresAt : existing.expires_at;
    const finalLifecycle =
      nextLifecycleStatus !== undefined ? nextLifecycleStatus : existing.lifecycle_status;

    const updateDocRes = await client.query(
      `UPDATE public.kb_documents
          SET metadata = $1::jsonb,
              effective_date = $2::date,
              expires_at = $3::timestamptz,
              lifecycle_status = $4,
              updated_at = NOW()
        WHERE id = $5::uuid AND kb_id = $6::uuid AND workspace_id = $7::uuid
        RETURNING ${DOCUMENT_PUBLIC_COLUMNS}`,
      [
        JSON.stringify(nextMeta || {}),
        finalEffectiveDate,
        finalExpiresAt,
        finalLifecycle,
        cleanDocId,
        kb.id,
        workspaceId,
      ]
    );

    if (hasTags) {
      await client.query(
        `UPDATE public.document_chunks
            SET metadata = COALESCE(
              (
                SELECT jsonb_object_agg(kv.key, kv.value)
                  FROM jsonb_each(COALESCE(public.document_chunks.metadata, '{}'::jsonb)) kv
                 WHERE kv.key = ANY($1::text[])
              ),
              '{}'::jsonb
            ) || $2::jsonb
          WHERE document_id = $3::uuid
            AND kb_id = $4::uuid
            AND workspace_id = $5::uuid`,
        [CHUNK_INTERNAL_META_KEYS, JSON.stringify(nextTags || {}), cleanDocId, kb.id, workspaceId]
      );
    }

    await client.query(
      `DELETE FROM public.semantic_cache_entries
        WHERE workspace_id = $1::uuid AND kb_id = $2::uuid`,
      [workspaceId, kb.id]
    );

    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'document.metadata_updated',
      resourceType: 'document',
      resourceId: cleanDocId,
      summary: `Updated metadata/lifecycle for ${existing.filename}`,
      diffMetadata: {
        filename: existing.filename,
        lifecycle_status: finalLifecycle,
        effective_date: finalEffectiveDate,
        expires_at: finalExpiresAt,
        tags_updated: hasTags,
      },
      client,
    });

    await client.query('COMMIT');
    return {
      document: formatDocumentRow(updateDocRes.rows[0], { includeInternalFileUrl: true }),
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function bulkDocumentAction({
  workspaceId,
  kbId,
  documentIds,
  action,
  tags,
  actor = {},
}) {
  const cleanAction = String(action || '').trim().toLowerCase();
  if (!BULK_ACTIONS.has(cleanAction)) {
    throw httpError(
      400,
      'action must be one of: retry, delete, archive, activate, tag.',
      'INVALID_BULK_ACTION'
    );
  }
  if (!Array.isArray(documentIds) || documentIds.length === 0) {
    throw httpError(400, 'document_ids must be a non-empty array.', 'INVALID_DOCUMENT_IDS');
  }
  if (documentIds.length > 100) {
    throw httpError(400, 'At most 100 documents may be modified per bulk call.', 'TOO_MANY_DOCUMENTS');
  }

  const dedupedIds = [];
  const seen = new Set();
  for (const raw of documentIds) {
    const id = String(raw || '').trim();
    if (!isValidUuid(id)) {
      throw httpError(400, `Invalid document UUID '${raw}'.`, 'INVALID_DOC_ID');
    }
    if (!seen.has(id)) {
      seen.add(id);
      dedupedIds.push(id);
    }
  }

  const parsedTags = cleanAction === 'tag' ? validateDocumentTags(tags) : null;
  const kb = await loadScopedKb(workspaceId, kbId);

  if (cleanAction === 'delete') {
    if (kb.status === 'reindexing') {
      throw httpError(
        409,
        'Cannot delete documents while the Knowledge Base is re-indexing.',
        'KB_REINDEXING'
      );
    }
    const { rows } = await dbPool.query(
      `SELECT id, storage_path, segments_storage_path
         FROM public.kb_documents
        WHERE workspace_id = $1::uuid AND kb_id = $2::uuid AND id = ANY($3::uuid[])`,
      [workspaceId, kb.id, dedupedIds]
    );
    if (rows.length === 0) {
      return { action: 'delete', affected_count: 0, document_ids: [] };
    }
    const blobPaths = collectStoragePathsFromRows(rows);
    if (blobPaths.length > 0) {
      await removeStorageBlobs(blobPaths);
    }

    const foundIds = rows.map((r) => r.id);
    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(
        `DELETE FROM public.kb_documents
          WHERE workspace_id = $1::uuid AND kb_id = $2::uuid AND id = ANY($3::uuid[])`,
        [workspaceId, kb.id, foundIds]
      );
      await client.query(
        `DELETE FROM public.semantic_cache_entries
          WHERE workspace_id = $1::uuid AND kb_id = $2::uuid`,
        [workspaceId, kb.id]
      );
      await recordWorkspaceAuditEvent({
        workspaceId,
        ...actor,
        action: 'document.bulk_action',
        resourceType: 'document',
        resourceId: kb.id,
        summary: `Bulk deleted ${foundIds.length} document(s) from ${kb.name}`,
        diffMetadata: { action: 'delete', kb_id: kb.id, document_ids: foundIds },
        client,
      });
      await client.query('COMMIT');
      await cancelIngestionJobs({
        workspaceId,
        kbId: kb.id,
        documentIds: foundIds,
      });
      return { action: 'delete', affected_count: foundIds.length, document_ids: foundIds };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  const client = await dbPool.connect();
  let nudgedRetry = false;
  try {
    await client.query('BEGIN');
    let affectedIds = [];

    if (cleanAction === 'retry') {
      const retryRes = await client.query(
        `UPDATE public.kb_documents
            SET status = 'queued',
                progress = 0,
                error_message = NULL,
                updated_at = NOW()
          WHERE workspace_id = $1::uuid
            AND kb_id = $2::uuid
            AND id = ANY($3::uuid[])
            AND status = 'error'
          RETURNING id`,
        [workspaceId, kb.id, dedupedIds]
      );
      affectedIds = retryRes.rows.map((r) => r.id);
      if (affectedIds.length > 0) {
        await client.query(
          `INSERT INTO public.ingestion_jobs (
             workspace_id, kb_id, document_id, job_type, payload, status
           )
           SELECT $1::uuid,
                  $2::uuid,
                  d.id,
                  'ingest_document',
                  jsonb_build_object('document_id', d.id, 'filename', d.filename),
                  'queued'
             FROM public.kb_documents d
            WHERE d.id = ANY($3::uuid[])`,
          [workspaceId, kb.id, affectedIds]
        );
        nudgedRetry = true;
      }
    } else if (cleanAction === 'archive' || cleanAction === 'activate') {
      const nextStatus = cleanAction === 'archive' ? 'archived' : 'active';
      const upd = await client.query(
        `UPDATE public.kb_documents
            SET lifecycle_status = $1,
                updated_at = NOW()
          WHERE workspace_id = $2::uuid AND kb_id = $3::uuid AND id = ANY($4::uuid[])
          RETURNING id`,
        [nextStatus, workspaceId, kb.id, dedupedIds]
      );
      affectedIds = upd.rows.map((r) => r.id);
    } else if (cleanAction === 'tag') {
      const docRows = await client.query(
        `SELECT id
           FROM public.kb_documents
          WHERE workspace_id = $1::uuid AND kb_id = $2::uuid AND id = ANY($3::uuid[])
          FOR UPDATE`,
        [workspaceId, kb.id, dedupedIds]
      );
      affectedIds = docRows.rows.map((r) => r.id);
      if (affectedIds.length > 0) {
        await client.query(
          `UPDATE public.kb_documents
              SET metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb,
                  updated_at = NOW()
            WHERE workspace_id = $2::uuid AND kb_id = $3::uuid AND id = ANY($4::uuid[])`,
          [JSON.stringify(parsedTags || {}), workspaceId, kb.id, affectedIds]
        );
        await client.query(
          `UPDATE public.document_chunks
              SET metadata = COALESCE(metadata, '{}'::jsonb) || $1::jsonb
            WHERE workspace_id = $2::uuid AND kb_id = $3::uuid AND document_id = ANY($4::uuid[])`,
          [JSON.stringify(parsedTags || {}), workspaceId, kb.id, affectedIds]
        );
      }
    }

    await client.query(
      `DELETE FROM public.semantic_cache_entries
        WHERE workspace_id = $1::uuid AND kb_id = $2::uuid`,
      [workspaceId, kb.id]
    );

    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'document.bulk_action',
      resourceType: 'document',
      resourceId: kb.id,
      summary: `Bulk action '${cleanAction}' applied to ${affectedIds.length} document(s)`,
      diffMetadata: {
        action: cleanAction,
        kb_id: kb.id,
        affected_count: affectedIds.length,
        document_ids: affectedIds,
      },
      client,
    });

    await client.query('COMMIT');
    if (nudgedRetry) {
      nudgeIngestionWorker(actor?.requestId);
    }
    return {
      action: cleanAction,
      affected_count: affectedIds.length,
      document_ids: affectedIds,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function patchDocumentChunk({
  workspaceId,
  kbId,
  docId,
  chunkId,
  isDisabled,
  overrideNote,
  content,
  actor = {},
}) {
  const kb = await loadScopedKb(workspaceId, kbId);
  const cleanDocId = String(docId || '').trim();
  const cleanChunkId = String(chunkId || '').trim();
  if (!isValidUuid(cleanDocId)) {
    throw httpError(400, 'Invalid document ID.', 'INVALID_DOC_ID');
  }
  if (!cleanChunkId) {
    throw httpError(400, 'Invalid chunk ID.', 'INVALID_CHUNK_ID');
  }

  let validatedNote;
  if (overrideNote !== undefined) {
    if (overrideNote === null || String(overrideNote).trim() === '') {
      validatedNote = null;
    } else {
      const text = String(overrideNote).trim();
      if (text.length > 500) {
        throw httpError(400, 'override_note cannot exceed 500 characters.', 'INVALID_OVERRIDE_NOTE');
      }
      validatedNote = text;
    }
  }

  let nextContent;
  if (content !== undefined) {
    const trimmed = String(content || '').trim();
    if (!trimmed) {
      throw httpError(400, 'Chunk content cannot be empty.', 'EMPTY_CHUNK_CONTENT');
    }
    if (trimmed.length > 65536) {
      throw httpError(400, 'Chunk content exceeds 65536 characters.', 'INVALID_CHUNK_CONTENT');
    }
    nextContent = trimmed;
  }

  if (isDisabled !== undefined && typeof isDisabled !== 'boolean') {
    throw httpError(400, 'is_disabled must be a boolean.', 'INVALID_CHUNK_PATCH');
  }
  if (isDisabled === undefined && overrideNote === undefined && nextContent === undefined) {
    throw httpError(
      400,
      'Provide at least one updatable chunk field (is_disabled, override_note, or content).',
      'EMPTY_PATCH'
    );
  }

  const existingRes = await dbPool.query(
    `SELECT chunk_id, is_disabled, override_note, content
       FROM public.document_chunks
      WHERE workspace_id = $1::uuid
        AND kb_id = $2::uuid
        AND document_id = $3::uuid
        AND chunk_id = $4::text
      LIMIT 1`,
    [workspaceId, kb.id, cleanDocId, cleanChunkId]
  );
  if (existingRes.rows.length === 0) {
    throw httpError(404, 'Chunk not found in this document.', 'CHUNK_NOT_FOUND');
  }
  const existing = existingRes.rows[0];

  if (nextContent !== undefined && nextContent !== existing.content) {
    const reembedRes = await ragFetch('/ingest/reembed-chunk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        workspace_id: workspaceId,
        kb_id: kb.id,
        document_id: cleanDocId,
        chunk_id: cleanChunkId,
        content: nextContent,
      }),
      timeoutMs: 30000,
      requestId: actor?.requestId,
    });
    if (!reembedRes.ok) {
      let msg = 'Failed to re-embed updated chunk.';
      try {
        const body = await reembedRes.json();
        msg = body?.detail?.error || body?.detail || msg;
      } catch {
        // Keep fallback message
      }
      throw httpError(reembedRes.status >= 400 ? reembedRes.status : 502, msg, 'REEMBED_FAILED');
    }
  }

  const nextDisabled = isDisabled !== undefined ? isDisabled : existing.is_disabled;
  const nextNote = validatedNote !== undefined ? validatedNote : existing.override_note;

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const updatedRes = await client.query(
      `UPDATE public.document_chunks
          SET is_disabled = $1::boolean,
              override_note = $2::text
        WHERE workspace_id = $3::uuid
          AND kb_id = $4::uuid
          AND document_id = $5::uuid
          AND chunk_id = $6::text
        RETURNING chunk_id, workspace_id, kb_id, document_id, index_version, chunk_index,
                  chunk_role, parent_chunk_id, content, embed_content, content_hash,
                  token_count, metadata, is_disabled, override_note,
                  embedding_model_id, embedding_dim, created_at`,
      [nextDisabled, nextNote, workspaceId, kb.id, cleanDocId, cleanChunkId]
    );

    await client.query(
      `DELETE FROM public.semantic_cache_entries
        WHERE workspace_id = $1::uuid AND kb_id = $2::uuid`,
      [workspaceId, kb.id]
    );

    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'chunk.updated',
      resourceType: 'chunk',
      resourceId: cleanChunkId,
      summary: `Updated chunk ${cleanChunkId} (disabled=${nextDisabled})`,
      diffMetadata: {
        document_id: cleanDocId,
        kb_id: kb.id,
        is_disabled: nextDisabled,
        override_note: nextNote,
        content_reembedded: nextContent !== undefined && nextContent !== existing.content,
      },
      client,
    });
    await client.query('COMMIT');
    return { chunk: updatedRes.rows[0] };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
