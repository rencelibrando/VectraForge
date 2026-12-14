/**
 * Sub-KB Content Profiles service for handling heterogeneous document corpora
 * (e.g. Statutes, Jurisprudence, User Docs) inside a single Knowledge Base.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { recordWorkspaceAuditEvent } from './auditLogger.js';
import { dbPool } from './db.js';
import {
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_GUARDRAIL_CONFIG,
  DEFAULT_PROCESSING_CONFIG,
  DEFAULT_RETRIEVAL_CONFIG,
  assertFiniteNumber,
  badRequest,
  isPlainObject,
  mergeAndValidateChunkingConfig,
  mergeAndValidateGuardrailConfig,
  mergeAndValidateProcessingConfig,
  mergeAndValidateRetrievalConfig,
  validateChunkConfig,
  verifyWorkspaceConnection,
} from './kbConfigValidators.js';

const PROFILE_SLUG_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const META_KEY_RE = /^[a-zA-Z0-9_.\-]{1,64}$/;

function notFound(message, code = 'PROFILE_NOT_FOUND') {
  const err = new Error(message);
  err.status = 404;
  err.code = code;
  return err;
}

async function assertKbExists(workspaceId, kbId, client = dbPool) {
  if (!isValidUuid(kbId)) {
    throw badRequest('Invalid knowledge base ID.', 'INVALID_KB_ID');
  }
  const { rows } = await client.query(
    `SELECT id, workspace_id, name, chunk_size, chunk_overlap, chunking_strategy
       FROM public.knowledge_bases
      WHERE id = $1::uuid AND workspace_id = $2::uuid
      LIMIT 1`,
    [kbId, workspaceId]
  );
  if (rows.length === 0) {
    throw notFound('Knowledge Base not found.', 'KB_NOT_FOUND');
  }
  return rows[0];
}

function validateMetadataMatch(rawMatch) {
  if (rawMatch === undefined || rawMatch === null) return {};
  if (!isPlainObject(rawMatch)) {
    throw badRequest('metadata_match must be a JSON object.', 'INVALID_PROFILE_MATCH');
  }
  const entries = Object.entries(rawMatch);
  if (entries.length > 16) {
    throw badRequest('metadata_match cannot exceed 16 fields.', 'INVALID_PROFILE_MATCH');
  }
  const clean = {};
  for (const [rawKey, rawVal] of entries) {
    const key = String(rawKey || '').trim();
    if (!META_KEY_RE.test(key)) {
      throw badRequest(`Invalid metadata_match key '${rawKey}'.`, 'INVALID_PROFILE_MATCH');
    }
    if (
      typeof rawVal === 'string' ||
      typeof rawVal === 'boolean' ||
      (typeof rawVal === 'number' && Number.isFinite(rawVal))
    ) {
      clean[key] = typeof rawVal === 'string' ? rawVal.trim().slice(0, 256) : rawVal;
    } else if (Array.isArray(rawVal) && rawVal.length > 0 && rawVal.length <= 32) {
      clean[key] = rawVal.map((item) => {
        if (
          typeof item === 'string' ||
          typeof item === 'boolean' ||
          (typeof item === 'number' && Number.isFinite(item))
        ) {
          return typeof item === 'string' ? item.trim().slice(0, 256) : item;
        }
        throw badRequest(
          `metadata_match['${key}'] array items must be scalar values.`,
          'INVALID_PROFILE_MATCH'
        );
      });
    } else {
      throw badRequest(
        `metadata_match['${key}'] must be a string, number, boolean, or non-empty scalar array.`,
        'INVALID_PROFILE_MATCH'
      );
    }
  }
  return clean;
}

function validateProfileSlug(rawSlug, fallbackName = '') {
  const source =
    typeof rawSlug === 'string' && rawSlug.trim()
      ? rawSlug.trim().toLowerCase()
      : String(fallbackName || '')
          .trim()
          .toLowerCase()
          .replace(/[^a-z0-9_-]+/g, '_')
          .replace(/^[_-]+|[_-]+$/g, '')
          .slice(0, 64);
  if (!PROFILE_SLUG_RE.test(source)) {
    throw badRequest(
      'Profile slug must be 1-64 lowercase alphanumeric, underscore, or hyphen characters.',
      'INVALID_PROFILE_SLUG'
    );
  }
  return source;
}

async function validateProfilePayload(workspaceId, kbRow, payload, existing = null) {
  if (!isPlainObject(payload)) {
    throw badRequest('Profile payload must be a JSON object.', 'INVALID_PROFILE');
  }

  const out = {};

  if (!existing || 'name' in payload) {
    const name = typeof payload.name === 'string' ? payload.name.trim() : '';
    if (name.length < 1 || name.length > 120) {
      throw badRequest('Profile name must be between 1 and 120 characters.', 'INVALID_PROFILE_NAME');
    }
    out.name = name;
  }

  if (!existing || 'slug' in payload) {
    out.slug = validateProfileSlug(payload.slug, out.name || existing?.name || '');
  }

  if ('description' in payload) {
    if (typeof payload.description !== 'string') {
      throw badRequest('Profile description must be a string.');
    }
    out.description = payload.description.trim().slice(0, 600);
  }

  if ('priority' in payload) {
    out.priority = assertFiniteNumber(payload.priority, 'priority', {
      min: 1,
      max: 1000,
      integer: true,
    });
  }

  if ('is_default' in payload) {
    out.is_default = Boolean(payload.is_default);
  }
  if ('is_enabled' in payload) {
    out.is_enabled = Boolean(payload.is_enabled);
  }
  if ('metadata_match' in payload) {
    out.metadata_match = validateMetadataMatch(payload.metadata_match);
  }

  const nextChunkSize =
    'chunk_size' in payload
      ? payload.chunk_size === null
        ? null
        : assertFiniteNumber(payload.chunk_size, 'chunk_size', { min: 100, max: 4000, integer: true })
      : existing?.chunk_size ?? null;
  const nextChunkOverlap =
    'chunk_overlap' in payload
      ? payload.chunk_overlap === null
        ? null
        : assertFiniteNumber(payload.chunk_overlap, 'chunk_overlap', {
            min: 0,
            max: 2000,
            integer: true,
          })
      : existing?.chunk_overlap ?? null;
  const nextStrategy =
    'chunking_strategy' in payload
      ? payload.chunking_strategy === null || payload.chunking_strategy === ''
        ? null
        : String(payload.chunking_strategy).trim().toLowerCase()
      : existing?.chunking_strategy ?? null;

  if (nextStrategy !== null || nextChunkSize !== null || nextChunkOverlap !== null) {
    const check = validateChunkConfig(
      nextChunkSize ?? kbRow.chunk_size ?? 512,
      nextChunkOverlap ?? kbRow.chunk_overlap ?? 64,
      nextStrategy ?? kbRow.chunking_strategy ?? 'recursive'
    );
    if ('chunking_strategy' in payload) out.chunking_strategy = nextStrategy ? check.chunking_strategy : null;
    if ('chunk_size' in payload) out.chunk_size = nextChunkSize !== null ? check.chunk_size : null;
    if ('chunk_overlap' in payload) out.chunk_overlap = nextChunkOverlap !== null ? check.chunk_overlap : null;
  } else {
    if ('chunking_strategy' in payload) out.chunking_strategy = null;
    if ('chunk_size' in payload) out.chunk_size = null;
    if ('chunk_overlap' in payload) out.chunk_overlap = null;
  }

  if ('chunking_config' in payload) {
    if (payload.chunking_config === null) {
      out.chunking_config = null;
    } else {
      const merged = mergeAndValidateChunkingConfig(
        existing?.chunking_config || DEFAULT_CHUNKING_CONFIG,
        payload.chunking_config
      );
      if (merged.proposition_llm_connection_id) {
        await verifyWorkspaceConnection(
          workspaceId,
          merged.proposition_llm_connection_id,
          'chat',
          'chunking_config.proposition_llm_connection_id'
        );
      }
      if (merged.contextual_enrichment?.llm_connection_id) {
        await verifyWorkspaceConnection(
          workspaceId,
          merged.contextual_enrichment.llm_connection_id,
          'chat',
          'chunking_config.contextual_enrichment.llm_connection_id'
        );
      }
      out.chunking_config = merged;
    }
  }

  if ('processing_config' in payload) {
    out.processing_config =
      payload.processing_config === null
        ? null
        : mergeAndValidateProcessingConfig(
            existing?.processing_config || DEFAULT_PROCESSING_CONFIG,
            payload.processing_config
          );
  }

  if ('retrieval_config' in payload) {
    if (payload.retrieval_config === null) {
      out.retrieval_config = null;
    } else {
      const merged = mergeAndValidateRetrievalConfig(
        existing?.retrieval_config || DEFAULT_RETRIEVAL_CONFIG,
        payload.retrieval_config
      );
      if (merged.query_rewrite?.llm_connection_id) {
        await verifyWorkspaceConnection(
          workspaceId,
          merged.query_rewrite.llm_connection_id,
          'chat',
          'retrieval_config.query_rewrite.llm_connection_id'
        );
      }
      out.retrieval_config = merged;
    }
  }

  if ('guardrail_config' in payload) {
    out.guardrail_config =
      payload.guardrail_config === null
        ? null
        : mergeAndValidateGuardrailConfig(
            existing?.guardrail_config || DEFAULT_GUARDRAIL_CONFIG,
            payload.guardrail_config
          );
  }

  return out;
}

export async function listKbProfiles(workspaceId, kbId) {
  await assertKbExists(workspaceId, kbId);
  const { rows } = await dbPool.query(
    `SELECT
       p.*,
       COALESCE(stats.document_count, 0)::int AS document_count,
       COALESCE(stats.chunk_count, 0)::int AS chunk_count
     FROM public.kb_profiles p
     LEFT JOIN LATERAL (
       SELECT
         COUNT(*)::int AS document_count,
         COALESCE(SUM(d.chunk_count) FILTER (WHERE d.status = 'ready'), 0)::int AS chunk_count
       FROM public.kb_documents d
       WHERE d.profile_id = p.id
         AND d.kb_id = p.kb_id
         AND d.workspace_id = p.workspace_id
     ) stats ON TRUE
     WHERE p.workspace_id = $1::uuid
       AND p.kb_id = $2::uuid
     ORDER BY p.priority ASC, p.created_at ASC`,
    [workspaceId, kbId]
  );
  return { profiles: rows };
}

export async function createKbProfile({ workspaceId, kbId, payload, actor = {} }) {
  const kb = await assertKbExists(workspaceId, kbId);
  const clean = await validateProfilePayload(workspaceId, kb, payload, null);

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    if (clean.is_default) {
      await client.query(
        `UPDATE public.kb_profiles
            SET is_default = FALSE
          WHERE workspace_id = $1::uuid AND kb_id = $2::uuid AND is_default = TRUE`,
        [workspaceId, kb.id]
      );
    }

    const { rows } = await client.query(
      `INSERT INTO public.kb_profiles (
         workspace_id, kb_id, slug, name, description, priority,
         is_default, is_enabled, metadata_match,
         chunking_strategy, chunk_size, chunk_overlap,
         chunking_config, processing_config, retrieval_config, guardrail_config
       )
       VALUES (
         $1::uuid, $2::uuid, $3, $4, $5, $6,
         $7, $8, $9::jsonb,
         $10, $11, $12,
         $13::jsonb, $14::jsonb, $15::jsonb, $16::jsonb
       )
       RETURNING *`,
      [
        workspaceId,
        kb.id,
        clean.slug,
        clean.name,
        clean.description || '',
        clean.priority ?? 100,
        Boolean(clean.is_default),
        clean.is_enabled !== false,
        JSON.stringify(clean.metadata_match || {}),
        clean.chunking_strategy ?? null,
        clean.chunk_size ?? null,
        clean.chunk_overlap ?? null,
        clean.chunking_config ? JSON.stringify(clean.chunking_config) : null,
        clean.processing_config ? JSON.stringify(clean.processing_config) : null,
        clean.retrieval_config ? JSON.stringify(clean.retrieval_config) : null,
        clean.guardrail_config ? JSON.stringify(clean.guardrail_config) : null,
      ]
    );

    const profile = rows[0];
    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'kb_profile.created',
      resourceType: 'kb_profile',
      resourceId: profile.id,
      summary: `Created content profile "${profile.name}" (${profile.slug}) on KB ${kb.name}`,
      diffMetadata: { kb_id: kb.id, slug: profile.slug },
      client,
    });
    await client.query('COMMIT');
    return { profile: { ...profile, document_count: 0, chunk_count: 0 } };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505') {
      const conflict = new Error(`A content profile with slug '${clean.slug}' already exists in this KB.`);
      conflict.status = 409;
      conflict.code = 'PROFILE_SLUG_CONFLICT';
      throw conflict;
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function updateKbProfile({ workspaceId, kbId, profileId, payload, actor = {} }) {
  if (!isValidUuid(profileId)) {
    throw badRequest('Invalid profile ID.', 'INVALID_PROFILE_ID');
  }
  const kb = await assertKbExists(workspaceId, kbId);

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      `SELECT * FROM public.kb_profiles
        WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
        FOR UPDATE`,
      [profileId, kb.id, workspaceId]
    );
    if (existingRes.rows.length === 0) {
      throw notFound('Content profile not found.');
    }
    const existing = existingRes.rows[0];
    const clean = await validateProfilePayload(workspaceId, kb, payload, existing);

    if (clean.is_default === true && !existing.is_default) {
      await client.query(
        `UPDATE public.kb_profiles
            SET is_default = FALSE
          WHERE workspace_id = $1::uuid AND kb_id = $2::uuid AND id <> $3::uuid AND is_default = TRUE`,
        [workspaceId, kb.id, profileId]
      );
    }

    const updates = [];
    const values = [];
    let idx = 1;
    const jsonFields = new Set([
      'metadata_match',
      'chunking_config',
      'processing_config',
      'retrieval_config',
      'guardrail_config',
    ]);
    for (const [key, val] of Object.entries(clean)) {
      if (jsonFields.has(key)) {
        updates.push(`${key} = $${idx++}::jsonb`);
        values.push(val === null ? null : JSON.stringify(val));
      } else {
        updates.push(`${key} = $${idx++}`);
        values.push(val);
      }
    }

    if (updates.length === 0) {
      throw badRequest('No valid profile fields provided to update.', 'EMPTY_UPDATE');
    }

    values.push(profileId, kb.id, workspaceId);
    const { rows } = await client.query(
      `UPDATE public.kb_profiles
          SET ${updates.join(', ')}, updated_at = NOW()
        WHERE id = $${idx++}::uuid AND kb_id = $${idx++}::uuid AND workspace_id = $${idx}::uuid
        RETURNING *`,
      values
    );

    const updated = rows[0];
    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'kb_profile.updated',
      resourceType: 'kb_profile',
      resourceId: profileId,
      summary: `Updated content profile "${updated.name}" (${updated.slug}) on KB ${kb.name}`,
      diffMetadata: { kb_id: kb.id, updated_fields: Object.keys(clean) },
      client,
    });
    await client.query('COMMIT');
    return { profile: updated };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505') {
      const conflict = new Error('A content profile with that slug already exists in this KB.');
      conflict.status = 409;
      conflict.code = 'PROFILE_SLUG_CONFLICT';
      throw conflict;
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteKbProfile({ workspaceId, kbId, profileId, actor = {} }) {
  if (!isValidUuid(profileId)) {
    throw badRequest('Invalid profile ID.', 'INVALID_PROFILE_ID');
  }
  const kb = await assertKbExists(workspaceId, kbId);
  const { rows } = await dbPool.query(
    `DELETE FROM public.kb_profiles
      WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
      RETURNING id, name, slug`,
    [profileId, kb.id, workspaceId]
  );
  if (rows.length === 0) {
    throw notFound('Content profile not found.');
  }
  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'kb_profile.deleted',
    resourceType: 'kb_profile',
    resourceId: rows[0].id,
    summary: `Deleted content profile "${rows[0].name}" (${rows[0].slug}) from KB ${kb.name}`,
    diffMetadata: { kb_id: kb.id, slug: rows[0].slug },
  });
  return { deleted: true, id: rows[0].id };
}

function metadataMatchesRule(docMetadata, ruleMap) {
  if (!isPlainObject(ruleMap) || Object.keys(ruleMap).length === 0) return false;
  const meta = isPlainObject(docMetadata) ? docMetadata : {};
  for (const [key, expected] of Object.entries(ruleMap)) {
    if (!(key in meta)) return false;
    const actual = meta[key];
    if (Array.isArray(expected)) {
      if (!expected.some((cand) => String(cand) === String(actual))) return false;
    } else if (String(actual) !== String(expected)) {
      return false;
    }
  }
  return true;
}

/**
 * Pure profile matcher for uploads (used directly in unit tests and DB upload flow).
 */
export function selectProfileForUpload(profiles, { explicitProfile = null, metadata = {} } = {}) {
  const list = Array.isArray(profiles) ? profiles : [];
  if (explicitProfile !== null && explicitProfile !== undefined && String(explicitProfile).trim() !== '') {
    const ref = String(explicitProfile).trim();
    const matched = list.find(
      (p) => String(p.id) === ref || String(p.slug).toLowerCase() === ref.toLowerCase()
    );
    if (!matched) {
      throw badRequest(`Content profile '${ref}' was not found in this Knowledge Base.`, 'PROFILE_NOT_FOUND');
    }
    if (matched.is_enabled === false) {
      throw badRequest(`Content profile '${matched.slug}' is disabled.`, 'PROFILE_DISABLED');
    }
    return matched;
  }

  const enabled = list
    .filter((p) => p.is_enabled !== false)
    .sort((a, b) => Number(a.priority ?? 100) - Number(b.priority ?? 100));

  for (const profile of enabled) {
    if (metadataMatchesRule(metadata, profile.metadata_match)) {
      return profile;
    }
  }
  return enabled.find((p) => Boolean(p.is_default)) || null;
}

/**
 * Load enabled profiles for a KB and resolve the matching profile for an upload.
 */
export async function resolveProfileForUpload({
  workspaceId,
  kbId,
  explicitProfile = null,
  metadata = {},
}) {
  const { rows } = await dbPool.query(
    `SELECT id, slug, name, priority, is_default, is_enabled, metadata_match
       FROM public.kb_profiles
      WHERE workspace_id = $1::uuid
        AND kb_id = $2::uuid
      ORDER BY priority ASC, created_at ASC`,
    [workspaceId, kbId]
  );
  return selectProfileForUpload(rows, { explicitProfile, metadata });
}
