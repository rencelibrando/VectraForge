/**
 * Reusable Pipeline Blueprints service and KB configuration rollback orchestration.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import {
  mergeAndValidateChunkingConfig,
  mergeAndValidateGuardrailConfig,
  mergeAndValidateProcessingConfig,
  mergeAndValidatePromptConfig,
  mergeAndValidateRetrievalConfig,
  mergeAndValidateGenerationConfig,
  validateChunkConfig,
  validateSystemPrompt,
  verifyWorkspaceConnection,
} from '../routes/knowledgeBases.js';
import { recordWorkspaceAuditEvent } from './auditLogger.js';
import { dbPool } from './db.js';
import {
  ensureBaselineKbSnapshot,
  extractKbConfigSnapshot,
  recordKbConfigVersionSnapshot,
} from './kbVersionService.js';

const VALID_CATEGORIES = new Set([
  'general',
  'support',
  'legal',
  'engineering',
  'compliance',
  'hr',
]);

function httpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

async function verifyConfigLlmConnections(workspaceId, config) {
  if (!config || typeof config !== 'object') return;
  const chunking = config.chunking_config;
  if (chunking && typeof chunking === 'object') {
    if (chunking.proposition_llm_connection_id) {
      await verifyWorkspaceConnection(
        workspaceId,
        chunking.proposition_llm_connection_id,
        'chat',
        'chunking_config.proposition_llm_connection_id'
      );
    }
    if (chunking.contextual_enrichment?.llm_connection_id) {
      await verifyWorkspaceConnection(
        workspaceId,
        chunking.contextual_enrichment.llm_connection_id,
        'chat',
        'chunking_config.contextual_enrichment.llm_connection_id'
      );
    }
  }
  const retrieval = config.retrieval_config;
  if (retrieval && typeof retrieval === 'object' && retrieval.query_rewrite?.llm_connection_id) {
    await verifyWorkspaceConnection(
      workspaceId,
      retrieval.query_rewrite.llm_connection_id,
      'chat',
      'retrieval_config.query_rewrite.llm_connection_id'
    );
  }
}

function validateBlueprintConfig(rawConfig = {}, baseConfig = {}) {
  if (!rawConfig || typeof rawConfig !== 'object' || Array.isArray(rawConfig)) {
    throw httpError(400, 'Blueprint config must be a JSON object.', 'INVALID_BLUEPRINT_CONFIG');
  }
  const base = baseConfig && typeof baseConfig === 'object' ? baseConfig : {};
  const clean = { ...base };
  if (typeof rawConfig.system_prompt === 'string') {
    const trimmed = rawConfig.system_prompt.trim();
    if (trimmed.length > 0) {
      clean.system_prompt = validateSystemPrompt(trimmed);
    }
  }

  if (
    rawConfig.chunk_size !== undefined ||
    rawConfig.chunk_overlap !== undefined ||
    rawConfig.chunking_strategy !== undefined
  ) {
    const chunkCheck = validateChunkConfig(
      rawConfig.chunk_size ?? base.chunk_size ?? 512,
      rawConfig.chunk_overlap ?? base.chunk_overlap ?? 64,
      rawConfig.chunking_strategy ?? base.chunking_strategy ?? 'recursive'
    );
    clean.chunk_size = chunkCheck.chunk_size;
    clean.chunk_overlap = chunkCheck.chunk_overlap;
    clean.chunking_strategy = chunkCheck.chunking_strategy;
  }

  if (rawConfig.chunking_config !== undefined) {
    clean.chunking_config = mergeAndValidateChunkingConfig(base.chunking_config || {}, rawConfig.chunking_config);
  }
  if (rawConfig.processing_config !== undefined) {
    clean.processing_config = mergeAndValidateProcessingConfig(base.processing_config || {}, rawConfig.processing_config);
  }
  if (rawConfig.retrieval_config !== undefined) {
    clean.retrieval_config = mergeAndValidateRetrievalConfig(base.retrieval_config || {}, rawConfig.retrieval_config);
  }
  if (rawConfig.prompt_config !== undefined) {
    clean.prompt_config = mergeAndValidatePromptConfig(base.prompt_config || {}, rawConfig.prompt_config);
  }
  if (rawConfig.generation_config !== undefined) {
    clean.generation_config = mergeAndValidateGenerationConfig(base.generation_config || {}, rawConfig.generation_config);
  }
  if (rawConfig.guardrail_config !== undefined) {
    clean.guardrail_config = mergeAndValidateGuardrailConfig(base.guardrail_config || {}, rawConfig.guardrail_config);
  }
  return clean;
}

export async function listWorkspaceBlueprints(workspaceId) {
  const { rows } = await dbPool.query(
    `SELECT
       bp.id,
       bp.workspace_id,
       bp.name,
       bp.description,
       bp.category,
       bp.config,
       bp.source_kb_id,
       kb.name AS source_kb_name,
       bp.created_by,
       p.full_name AS creator_name,
       bp.created_at,
       bp.updated_at
     FROM public.pipeline_blueprints bp
     LEFT JOIN public.knowledge_bases kb
       ON kb.id = bp.source_kb_id AND kb.workspace_id = bp.workspace_id
     LEFT JOIN public.profiles p
       ON p.id = bp.created_by
     WHERE bp.workspace_id = $1::uuid
     ORDER BY bp.updated_at DESC, bp.name ASC`,
    [workspaceId]
  );
  return rows;
}

export async function createWorkspaceBlueprint({
  workspaceId,
  userId,
  name,
  description = '',
  category = 'general',
  sourceKbId = null,
  config = null,
  actor = {},
}) {
  const cleanName = String(name || '').trim();
  if (cleanName.length < 2 || cleanName.length > 120) {
    throw httpError(400, 'Blueprint name must be between 2 and 120 characters.', 'INVALID_BLUEPRINT_NAME');
  }
  const cleanDesc = String(description || '').trim().slice(0, 600);
  const cleanCategory = String(category || 'general').trim().toLowerCase();
  if (!VALID_CATEGORIES.has(cleanCategory)) {
    throw httpError(400, `Unsupported blueprint category '${cleanCategory}'.`, 'INVALID_BLUEPRINT_CATEGORY');
  }

  let resolvedConfig = {};
  let validSourceKbId = null;

  if (sourceKbId) {
    if (!isValidUuid(sourceKbId)) {
      throw httpError(400, 'source_kb_id must be a valid UUID.', 'INVALID_KB_ID');
    }
    const kbRes = await dbPool.query(
      'SELECT * FROM public.knowledge_bases WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
      [sourceKbId, workspaceId]
    );
    if (kbRes.rows.length === 0) {
      throw httpError(404, 'Source Knowledge Base not found in this workspace.', 'KB_NOT_FOUND');
    }
    validSourceKbId = kbRes.rows[0].id;
    resolvedConfig = extractKbConfigSnapshot(kbRes.rows[0]);
  }

  if (config && typeof config === 'object' && Object.keys(config).length > 0) {
    resolvedConfig = validateBlueprintConfig(config, resolvedConfig);
    await verifyConfigLlmConnections(workspaceId, resolvedConfig);
  } else if (!validSourceKbId) {
    resolvedConfig = validateBlueprintConfig({});
  }

  try {
    const { rows } = await dbPool.query(
      `INSERT INTO public.pipeline_blueprints (
         workspace_id, name, description, category, config, source_kb_id, created_by
       )
       VALUES ($1::uuid, $2, $3, $4, $5::jsonb, $6::uuid, $7::uuid)
       RETURNING *`,
      [
        workspaceId,
        cleanName,
        cleanDesc,
        cleanCategory,
        JSON.stringify(resolvedConfig),
        validSourceKbId,
        userId || null,
      ]
    );

    const blueprint = rows[0];
    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'blueprint.created',
      resourceType: 'pipeline_blueprint',
      resourceId: blueprint.id,
      summary: `Created pipeline blueprint "${blueprint.name}"`,
      diffMetadata: { category: cleanCategory, source_kb_id: validSourceKbId },
    });
    return blueprint;
  } catch (err) {
    if (err?.code === '23505') {
      throw httpError(409, `A blueprint named "${cleanName}" already exists in this workspace.`, 'BLUEPRINT_NAME_CONFLICT');
    }
    throw err;
  }
}

export async function updateWorkspaceBlueprint({ workspaceId, blueprintId, patch = {}, actor = {} }) {
  if (!isValidUuid(blueprintId)) {
    throw httpError(400, 'Invalid blueprint ID.', 'INVALID_BLUEPRINT_ID');
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const existingRes = await client.query(
      'SELECT * FROM public.pipeline_blueprints WHERE id = $1::uuid AND workspace_id = $2::uuid FOR UPDATE',
      [blueprintId, workspaceId]
    );
    if (existingRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Blueprint not found.', 'BLUEPRINT_NOT_FOUND');
    }
    const existing = existingRes.rows[0];
    const updates = [];
    const params = [];
    let idx = 1;

    if (patch.name !== undefined) {
      const cleanName = String(patch.name || '').trim();
      if (cleanName.length < 2 || cleanName.length > 120) {
        throw httpError(400, 'Blueprint name must be between 2 and 120 characters.', 'INVALID_BLUEPRINT_NAME');
      }
      updates.push(`name = $${idx++}`);
      params.push(cleanName);
    }
    if (patch.description !== undefined) {
      updates.push(`description = $${idx++}`);
      params.push(String(patch.description || '').trim().slice(0, 600));
    }
    if (patch.category !== undefined) {
      const cleanCat = String(patch.category || '').trim().toLowerCase();
      if (!VALID_CATEGORIES.has(cleanCat)) {
        throw httpError(400, `Unsupported blueprint category '${cleanCat}'.`, 'INVALID_BLUEPRINT_CATEGORY');
      }
      updates.push(`category = $${idx++}`);
      params.push(cleanCat);
    }
    if (patch.config !== undefined) {
      const validated = validateBlueprintConfig(patch.config, existing.config || {});
      await verifyConfigLlmConnections(workspaceId, validated);
      updates.push(`config = $${idx++}::jsonb`);
      params.push(JSON.stringify(validated));
    }

    if (updates.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(400, 'No valid fields provided to update blueprint.', 'EMPTY_UPDATE');
    }

    params.push(blueprintId, workspaceId);
    const { rows } = await client.query(
      `UPDATE public.pipeline_blueprints
          SET ${updates.join(', ')}, updated_at = NOW()
        WHERE id = $${idx++}::uuid AND workspace_id = $${idx}::uuid
        RETURNING *`,
      params
    );
    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'blueprint.updated',
      resourceType: 'pipeline_blueprint',
      resourceId: blueprintId,
      summary: `Updated pipeline blueprint "${rows[0].name}"`,
      diffMetadata: { updated_fields: Object.keys(patch) },
      client,
    });
    await client.query('COMMIT');
    return rows[0];
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    if (err?.code === '23505') {
      throw httpError(409, 'A blueprint with that name already exists.', 'BLUEPRINT_NAME_CONFLICT');
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function deleteWorkspaceBlueprint({ workspaceId, blueprintId, actor = {} }) {
  if (!isValidUuid(blueprintId)) {
    throw httpError(400, 'Invalid blueprint ID.', 'INVALID_BLUEPRINT_ID');
  }
  const { rows } = await dbPool.query(
    'DELETE FROM public.pipeline_blueprints WHERE id = $1::uuid AND workspace_id = $2::uuid RETURNING id, name',
    [blueprintId, workspaceId]
  );
  if (rows.length === 0) {
    throw httpError(404, 'Blueprint not found.', 'BLUEPRINT_NOT_FOUND');
  }
  await recordWorkspaceAuditEvent({
    workspaceId,
    ...actor,
    action: 'blueprint.deleted',
    resourceType: 'pipeline_blueprint',
    resourceId: rows[0].id,
    summary: `Deleted pipeline blueprint "${rows[0].name}"`,
  });
  return { deleted: true, id: rows[0].id };
}

function buildKbUpdateFromConfig(existingKb, config, { applyChunking = false, replaceMode = false } = {}) {
  const updates = [];
  const values = [];
  let idx = 1;
  const baseOrEmpty = (field) => (replaceMode ? {} : existingKb[field]);

  if (typeof config.system_prompt === 'string' && config.system_prompt.trim().length > 0) {
    const safePrompt = validateSystemPrompt(config.system_prompt);
    updates.push(`system_prompt = $${idx++}`);
    values.push(safePrompt);
  }
  if (config.retrieval_config !== undefined) {
    const merged = mergeAndValidateRetrievalConfig(baseOrEmpty('retrieval_config'), config.retrieval_config);
    updates.push(`retrieval_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }
  if (config.prompt_config !== undefined) {
    const merged = mergeAndValidatePromptConfig(baseOrEmpty('prompt_config'), config.prompt_config);
    updates.push(`prompt_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }
  if (config.generation_config !== undefined) {
    const merged = mergeAndValidateGenerationConfig(baseOrEmpty('generation_config'), config.generation_config);
    updates.push(`generation_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }
  if (config.guardrail_config !== undefined) {
    const merged = mergeAndValidateGuardrailConfig(baseOrEmpty('guardrail_config'), config.guardrail_config);
    updates.push(`guardrail_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }
  if (config.processing_config !== undefined) {
    const merged = mergeAndValidateProcessingConfig(baseOrEmpty('processing_config'), config.processing_config);
    updates.push(`processing_config = $${idx++}::jsonb`);
    values.push(JSON.stringify(merged));
  }
  if (applyChunking) {
    if (
      config.chunk_size !== undefined ||
      config.chunk_overlap !== undefined ||
      config.chunking_strategy !== undefined
    ) {
      const check = validateChunkConfig(
        config.chunk_size ?? existingKb.chunk_size,
        config.chunk_overlap ?? existingKb.chunk_overlap,
        config.chunking_strategy ?? existingKb.chunking_strategy
      );
      updates.push(`chunk_size = $${idx++}`, `chunk_overlap = $${idx++}`, `chunking_strategy = $${idx++}`);
      values.push(check.chunk_size, check.chunk_overlap, check.chunking_strategy);
    }
    if (config.chunking_config !== undefined) {
      const merged = mergeAndValidateChunkingConfig(baseOrEmpty('chunking_config'), config.chunking_config);
      updates.push(`chunking_config = $${idx++}::jsonb`);
      values.push(JSON.stringify(merged));
    }
  }
  return { updates, values, nextIdx: idx };
}

export async function applyBlueprintToKbs({
  workspaceId,
  userId,
  blueprintId,
  kbIds,
  applyChunking = false,
  actor = {},
}) {
  if (!isValidUuid(blueprintId)) {
    throw httpError(400, 'Invalid blueprint ID.', 'INVALID_BLUEPRINT_ID');
  }
  if (!Array.isArray(kbIds) || kbIds.length === 0 || kbIds.length > 25) {
    throw httpError(400, 'Provide between 1 and 25 target kb_ids.', 'INVALID_KB_IDS');
  }
  const cleanKbIds = Array.from(new Set(kbIds.map((id) => String(id || '').trim())));
  if (cleanKbIds.some((id) => !isValidUuid(id))) {
    throw httpError(400, 'All kb_ids must be valid UUIDs.', 'INVALID_KB_ID');
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const bpRes = await client.query(
      'SELECT * FROM public.pipeline_blueprints WHERE id = $1::uuid AND workspace_id = $2::uuid LIMIT 1',
      [blueprintId, workspaceId]
    );
    if (bpRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Blueprint not found.', 'BLUEPRINT_NOT_FOUND');
    }
    const blueprint = bpRes.rows[0];
    const bpConfig = blueprint.config || {};
    await verifyConfigLlmConnections(workspaceId, bpConfig);

    const kbRes = await client.query(
      `SELECT * FROM public.knowledge_bases
        WHERE workspace_id = $1::uuid AND id = ANY($2::uuid[])
        ORDER BY id ASC
        FOR UPDATE`,
      [workspaceId, cleanKbIds]
    );
    if (kbRes.rows.length !== cleanKbIds.length) {
      await client.query('ROLLBACK');
      throw httpError(404, 'One or more target Knowledge Bases were not found in this workspace.', 'KB_NOT_FOUND');
    }

    const modifiesIngestionFields =
      Boolean(applyChunking) || bpConfig.processing_config !== undefined;
    if (modifiesIngestionFields) {
      const reindexingKb = kbRes.rows.find((k) => k.status === 'reindexing');
      if (reindexingKb) {
        await client.query('ROLLBACK');
        throw httpError(
          409,
          `Cannot apply chunking or processing settings to "${reindexingKb.name}" while it is re-indexing.`,
          'KB_REINDEXING'
        );
      }
    }

    const applied = [];
    for (const kb of kbRes.rows) {
      const { updates, values, nextIdx } = buildKbUpdateFromConfig(kb, bpConfig, {
        applyChunking: Boolean(applyChunking),
        replaceMode: false,
      });
      if (updates.length === 0) {
        applied.push({ kb_id: kb.id, kb_name: kb.name, version_number: null, unchanged: true });
        continue;
      }

      await ensureBaselineKbSnapshot({
        workspaceId,
        kbId: kb.id,
        kbRow: kb,
        userId,
        client,
      });

      const updRes = await client.query(
        `UPDATE public.knowledge_bases
            SET ${updates.join(', ')}, updated_at = NOW()
          WHERE id = $${nextIdx}::uuid AND workspace_id = $${nextIdx + 1}::uuid
          RETURNING *`,
        [...values, kb.id, workspaceId]
      );
      const updatedKb = updRes.rows[0];
      await client.query(
        'DELETE FROM public.semantic_cache_entries WHERE workspace_id = $1::uuid AND kb_id = $2::uuid',
        [workspaceId, kb.id]
      );

      const version = await recordKbConfigVersionSnapshot({
        workspaceId,
        kbId: kb.id,
        kbRow: updatedKb,
        changeSummary: `Applied blueprint "${blueprint.name}"`,
        blueprintId: blueprint.id,
        userId,
        client,
      });

      applied.push({
        kb_id: kb.id,
        kb_name: kb.name,
        version_number: version?.version_number ?? null,
      });
    }

    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'blueprint.applied',
      resourceType: 'pipeline_blueprint',
      resourceId: blueprint.id,
      summary: `Applied blueprint "${blueprint.name}" to ${applied.length} Knowledge Base(s)`,
      diffMetadata: {
        blueprint_id: blueprint.id,
        kb_ids: cleanKbIds,
        apply_chunking: Boolean(applyChunking),
      },
      client,
    });

    await client.query('COMMIT');
    return {
      blueprint_id: blueprint.id,
      applied_count: applied.length,
      applied,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

export async function rollbackKbToVersion({ workspaceId, kbId, versionId, userId, actor = {} }) {
  if (!isValidUuid(kbId) || !isValidUuid(versionId)) {
    throw httpError(400, 'kbId and versionId must be valid UUIDs.', 'INVALID_VERSION_ID');
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const kbRes = await client.query(
      'SELECT * FROM public.knowledge_bases WHERE id = $1::uuid AND workspace_id = $2::uuid FOR UPDATE',
      [kbId, workspaceId]
    );
    if (kbRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Knowledge Base not found.', 'KB_NOT_FOUND');
    }
    const kb = kbRes.rows[0];
    if (kb.status === 'reindexing') {
      await client.query('ROLLBACK');
      throw httpError(
        409,
        'Cannot roll back Knowledge Base configuration while a re-index is in progress.',
        'KB_REINDEXING'
      );
    }

    const verRes = await client.query(
      `SELECT * FROM public.kb_config_versions
        WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
        LIMIT 1`,
      [versionId, kbId, workspaceId]
    );
    if (verRes.rows.length === 0) {
      await client.query('ROLLBACK');
      throw httpError(404, 'Configuration version not found.', 'VERSION_NOT_FOUND');
    }
    const targetVer = verRes.rows[0];
    const snapshot = targetVer.config_snapshot || {};
    await verifyConfigLlmConnections(workspaceId, snapshot);

    const { updates, values, nextIdx } = buildKbUpdateFromConfig(kb, snapshot, {
      applyChunking: true,
      replaceMode: true,
    });
    let updatedKb = kb;
    if (updates.length > 0) {
      const updRes = await client.query(
        `UPDATE public.knowledge_bases
            SET ${updates.join(', ')}, updated_at = NOW()
          WHERE id = $${nextIdx}::uuid AND workspace_id = $${nextIdx + 1}::uuid
          RETURNING *`,
        [...values, kbId, workspaceId]
      );
      updatedKb = updRes.rows[0];
      await client.query(
        'DELETE FROM public.semantic_cache_entries WHERE workspace_id = $1::uuid AND kb_id = $2::uuid',
        [workspaceId, kbId]
      );
    }

    const newVersion = await recordKbConfigVersionSnapshot({
      workspaceId,
      kbId,
      kbRow: updatedKb,
      changeSummary: `Rolled back to v${targetVer.version_number}`,
      userId,
      client,
    });

    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'kb.config_rolled_back',
      resourceType: 'knowledge_base',
      resourceId: kbId,
      summary: `Rolled back Knowledge Base "${kb.name}" to config v${targetVer.version_number}`,
      diffMetadata: {
        restored_version_id: targetVer.id,
        restored_version_number: targetVer.version_number,
        new_version_number: newVersion?.version_number ?? null,
      },
      client,
    });

    await client.query('COMMIT');
    return {
      knowledge_base: updatedKb,
      version: newVersion,
      restored_from_version: targetVer.version_number,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}
