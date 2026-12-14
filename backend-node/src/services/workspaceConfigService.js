/**
 * Workspace-wide All-in-One RAG defaults validation, live resolution,
 * and transactional sync across Knowledge Bases.
 */

import { isValidUuid } from '../middleware/workspaceAuth.js';
import { recordWorkspaceAuditEvent } from './auditLogger.js';
import { dbPool } from './db.js';
import {
  DEFAULT_CHUNKING_CONFIG,
  DEFAULT_GENERATION_CONFIG,
  DEFAULT_GUARDRAIL_CONFIG,
  DEFAULT_PROCESSING_CONFIG,
  DEFAULT_PROMPT_CONFIG,
  DEFAULT_RETRIEVAL_CONFIG,
  INHERITANCE_SECTIONS,
  badRequest,
  isPlainObject,
  mergeAndValidateChunkingConfig,
  mergeAndValidateConfigInheritance,
  mergeAndValidateGenerationConfig,
  mergeAndValidateGuardrailConfig,
  mergeAndValidateProcessingConfig,
  mergeAndValidatePromptConfig,
  mergeAndValidateRetrievalConfig,
  validateChunkConfig,
  validateSystemPrompt,
  verifyWorkspaceConnection,
} from './kbConfigValidators.js';
import { ensureBaselineKbSnapshot, recordKbConfigVersionSnapshot } from './kbVersionService.js';

const SECTION_SET = new Set(INHERITANCE_SECTIONS);

function validateRetrievalQueryRewriteConn(workspaceId, retrievalConfig) {
  const connId = retrievalConfig?.query_rewrite?.llm_connection_id;
  if (!connId) return Promise.resolve(null);
  return verifyWorkspaceConnection(
    workspaceId,
    connId,
    'chat',
    'rag_defaults.retrieval.retrieval_config.query_rewrite.llm_connection_id'
  );
}

/**
 * Validate and merge a patch to `workspaces.settings.rag_defaults`.
 */
export async function validateWorkspaceRagDefaultsPatch(currentDefaults, rawPatch, workspaceId) {
  if (rawPatch === null) return {};
  if (!isPlainObject(rawPatch)) {
    throw badRequest('rag_defaults must be a JSON object.', 'INVALID_SETTINGS');
  }

  const base = isPlainObject(currentDefaults) ? { ...currentDefaults } : {};
  for (const key of Object.keys(rawPatch)) {
    if (!SECTION_SET.has(key)) {
      throw badRequest(
        `Unknown rag_defaults section '${key}'. Allowed: ${INHERITANCE_SECTIONS.join(', ')}.`,
        'INVALID_SETTINGS'
      );
    }
  }

  const next = { ...base };

  if ('llm' in rawPatch) {
    const raw = rawPatch.llm;
    if (raw === null) {
      delete next.llm;
    } else if (!isPlainObject(raw)) {
      throw badRequest('rag_defaults.llm must be a JSON object or null.', 'INVALID_SETTINGS');
    } else {
      const prevLlm = isPlainObject(base.llm) ? base.llm : {};
      const llmNext = { ...prevLlm };
      if ('default_llm_connection_id' in raw) {
        const conn = await verifyWorkspaceConnection(
          workspaceId,
          raw.default_llm_connection_id,
          'chat',
          'rag_defaults.llm.default_llm_connection_id'
        );
        llmNext.default_llm_connection_id = conn ? conn.id : null;
      }
      if ('fallback_llm_connection_id' in raw) {
        const conn = await verifyWorkspaceConnection(
          workspaceId,
          raw.fallback_llm_connection_id,
          'chat',
          'rag_defaults.llm.fallback_llm_connection_id'
        );
        llmNext.fallback_llm_connection_id = conn ? conn.id : null;
      }
      next.llm = llmNext;
    }
  }

  if ('prompt' in rawPatch) {
    const raw = rawPatch.prompt;
    if (raw === null) {
      delete next.prompt;
    } else if (!isPlainObject(raw)) {
      throw badRequest('rag_defaults.prompt must be a JSON object or null.', 'INVALID_SETTINGS');
    } else {
      const prevPrompt = isPlainObject(base.prompt) ? base.prompt : {};
      const promptNext = { ...prevPrompt };
      if ('system_prompt' in raw) {
        if (raw.system_prompt === null || String(raw.system_prompt).trim() === '') {
          delete promptNext.system_prompt;
        } else {
          promptNext.system_prompt = validateSystemPrompt(raw.system_prompt);
        }
      }
      if ('prompt_config' in raw) {
        promptNext.prompt_config = mergeAndValidatePromptConfig(
          prevPrompt.prompt_config || DEFAULT_PROMPT_CONFIG,
          raw.prompt_config
        );
      }
      next.prompt = promptNext;
    }
  }

  if ('retrieval' in rawPatch) {
    const raw = rawPatch.retrieval;
    if (raw === null) {
      delete next.retrieval;
    } else if (!isPlainObject(raw)) {
      throw badRequest('rag_defaults.retrieval must be a JSON object or null.', 'INVALID_SETTINGS');
    } else {
      const prevRet = isPlainObject(base.retrieval) ? base.retrieval : {};
      const merged = mergeAndValidateRetrievalConfig(
        prevRet.retrieval_config || DEFAULT_RETRIEVAL_CONFIG,
        raw.retrieval_config ?? raw
      );
      await validateRetrievalQueryRewriteConn(workspaceId, merged);
      next.retrieval = { retrieval_config: merged };
    }
  }

  if ('generation' in rawPatch) {
    const raw = rawPatch.generation;
    if (raw === null) {
      delete next.generation;
    } else if (!isPlainObject(raw)) {
      throw badRequest('rag_defaults.generation must be a JSON object or null.', 'INVALID_SETTINGS');
    } else {
      const prevGen = isPlainObject(base.generation) ? base.generation : {};
      const merged = mergeAndValidateGenerationConfig(
        prevGen.generation_config || DEFAULT_GENERATION_CONFIG,
        raw.generation_config ?? raw
      );
      next.generation = { generation_config: merged };
    }
  }

  if ('guardrails' in rawPatch) {
    const raw = rawPatch.guardrails;
    if (raw === null) {
      delete next.guardrails;
    } else if (!isPlainObject(raw)) {
      throw badRequest('rag_defaults.guardrails must be a JSON object or null.', 'INVALID_SETTINGS');
    } else {
      const prevGuard = isPlainObject(base.guardrails) ? base.guardrails : {};
      const merged = mergeAndValidateGuardrailConfig(
        prevGuard.guardrail_config || DEFAULT_GUARDRAIL_CONFIG,
        raw.guardrail_config ?? raw
      );
      next.guardrails = { guardrail_config: merged };
    }
  }

  if ('processing' in rawPatch) {
    const raw = rawPatch.processing;
    if (raw === null) {
      delete next.processing;
    } else if (!isPlainObject(raw)) {
      throw badRequest('rag_defaults.processing must be a JSON object or null.', 'INVALID_SETTINGS');
    } else {
      const prevProc = isPlainObject(base.processing) ? base.processing : {};
      const procNext = { ...prevProc };
      if (
        raw.chunk_size !== undefined ||
        raw.chunk_overlap !== undefined ||
        raw.chunking_strategy !== undefined
      ) {
        const check = validateChunkConfig(
          raw.chunk_size ?? prevProc.chunk_size ?? 512,
          raw.chunk_overlap ?? prevProc.chunk_overlap ?? 64,
          raw.chunking_strategy ?? prevProc.chunking_strategy ?? 'recursive'
        );
        procNext.chunk_size = check.chunk_size;
        procNext.chunk_overlap = check.chunk_overlap;
        procNext.chunking_strategy = check.chunking_strategy;
      }
      if ('chunking_config' in raw) {
        const mergedChunkCfg = mergeAndValidateChunkingConfig(
          prevProc.chunking_config || DEFAULT_CHUNKING_CONFIG,
          raw.chunking_config
        );
        if (mergedChunkCfg.proposition_llm_connection_id) {
          await verifyWorkspaceConnection(
            workspaceId,
            mergedChunkCfg.proposition_llm_connection_id,
            'chat',
            'rag_defaults.processing.chunking_config.proposition_llm_connection_id'
          );
        }
        if (mergedChunkCfg.contextual_enrichment?.llm_connection_id) {
          await verifyWorkspaceConnection(
            workspaceId,
            mergedChunkCfg.contextual_enrichment.llm_connection_id,
            'chat',
            'rag_defaults.processing.chunking_config.contextual_enrichment.llm_connection_id'
          );
        }
        procNext.chunking_config = mergedChunkCfg;
      }
      if ('processing_config' in raw) {
        procNext.processing_config = mergeAndValidateProcessingConfig(
          prevProc.processing_config || DEFAULT_PROCESSING_CONFIG,
          raw.processing_config
        );
      }
      next.processing = procNext;
    }
  }

  return next;
}

/**
 * Resolve effective KB settings by combining `workspaces.settings.rag_defaults`
 * for every section where `config_inheritance[section] === 'inherit'`.
 */
export function resolveEffectiveKbConfig(kbRow, workspaceSettings = {}) {
  const inheritance = mergeAndValidateConfigInheritance(kbRow?.config_inheritance);
  const ragDefaults = isPlainObject(workspaceSettings?.rag_defaults)
    ? workspaceSettings.rag_defaults
    : {};

  const effective = {
    default_llm_connection_id: kbRow?.default_llm_connection_id ?? null,
    fallback_llm_connection_id: kbRow?.fallback_llm_connection_id ?? null,
    system_prompt: kbRow?.system_prompt ?? '',
    prompt_config: kbRow?.prompt_config ?? {},
    retrieval_config: kbRow?.retrieval_config ?? {},
    generation_config: kbRow?.generation_config ?? {},
    guardrail_config: kbRow?.guardrail_config ?? {},
    chunking_strategy: kbRow?.chunking_strategy ?? 'recursive',
    chunk_size: Number(kbRow?.chunk_size ?? 512),
    chunk_overlap: Number(kbRow?.chunk_overlap ?? 64),
    chunking_config: kbRow?.chunking_config ?? {},
    processing_config: kbRow?.processing_config ?? {},
  };

  if (inheritance.llm === 'inherit' && isPlainObject(ragDefaults.llm)) {
    if ('default_llm_connection_id' in ragDefaults.llm) {
      effective.default_llm_connection_id = ragDefaults.llm.default_llm_connection_id;
    }
    if ('fallback_llm_connection_id' in ragDefaults.llm) {
      effective.fallback_llm_connection_id = ragDefaults.llm.fallback_llm_connection_id;
    }
  }

  if (inheritance.prompt === 'inherit' && isPlainObject(ragDefaults.prompt)) {
    if (ragDefaults.prompt.system_prompt) {
      effective.system_prompt = ragDefaults.prompt.system_prompt;
    }
    if (isPlainObject(ragDefaults.prompt.prompt_config)) {
      effective.prompt_config = {
        ...effective.prompt_config,
        ...ragDefaults.prompt.prompt_config,
      };
    }
  }

  if (
    inheritance.retrieval === 'inherit' &&
    isPlainObject(ragDefaults.retrieval?.retrieval_config)
  ) {
    effective.retrieval_config = {
      ...effective.retrieval_config,
      ...ragDefaults.retrieval.retrieval_config,
    };
  }

  if (
    inheritance.generation === 'inherit' &&
    isPlainObject(ragDefaults.generation?.generation_config)
  ) {
    effective.generation_config = {
      ...effective.generation_config,
      ...ragDefaults.generation.generation_config,
    };
  }

  if (
    inheritance.guardrails === 'inherit' &&
    isPlainObject(ragDefaults.guardrails?.guardrail_config)
  ) {
    effective.guardrail_config = {
      ...effective.guardrail_config,
      ...ragDefaults.guardrails.guardrail_config,
    };
  }

  if (inheritance.processing === 'inherit' && isPlainObject(ragDefaults.processing)) {
    const p = ragDefaults.processing;
    if (p.chunking_strategy) effective.chunking_strategy = p.chunking_strategy;
    if (p.chunk_size) effective.chunk_size = Number(p.chunk_size);
    if (p.chunk_overlap !== undefined) effective.chunk_overlap = Number(p.chunk_overlap);
    if (isPlainObject(p.chunking_config)) effective.chunking_config = p.chunking_config;
    if (isPlainObject(p.processing_config)) effective.processing_config = p.processing_config;
  }

  return effective;
}

/**
 * Sync Workspace All-in-One Defaults across all or selected Knowledge Bases.
 */
export async function syncWorkspaceDefaultsToKbs({
  workspaceId,
  userId = null,
  sections = null,
  kbIds = null,
  mode = 'set_inherit',
  actor = {},
}) {
  const cleanMode = mode === 'copy_values' ? 'copy_values' : 'set_inherit';
  let targetKbIds = null;
  if (Array.isArray(kbIds) && kbIds.length > 0) {
    targetKbIds = Array.from(new Set(kbIds.map((id) => String(id || '').trim())));
    if (targetKbIds.some((id) => !isValidUuid(id))) {
      throw badRequest('All kb_ids must be valid UUIDs.', 'INVALID_KB_ID');
    }
  }

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    const wsRes = await client.query(
      'SELECT settings FROM public.workspaces WHERE id = $1::uuid FOR UPDATE',
      [workspaceId]
    );
    if (wsRes.rows.length === 0) {
      const err = new Error('Workspace not found.');
      err.status = 404;
      err.code = 'WORKSPACE_NOT_FOUND';
      throw err;
    }
    const wsSettings = wsRes.rows[0].settings || {};
    const ragDefaults = isPlainObject(wsSettings.rag_defaults) ? wsSettings.rag_defaults : {};

    const requestedSections = Array.isArray(sections) && sections.length > 0
      ? sections.map((s) => String(s || '').trim().toLowerCase())
      : INHERITANCE_SECTIONS.filter((sec) => isPlainObject(ragDefaults[sec]));

    for (const sec of requestedSections) {
      if (!SECTION_SET.has(sec)) {
        throw badRequest(
          `Unknown sync section '${sec}'. Allowed: ${INHERITANCE_SECTIONS.join(', ')}.`,
          'INVALID_SYNC_SECTION'
        );
      }
    }
    if (requestedSections.length === 0) {
      throw badRequest(
        'Configure at least one Workspace All-in-One section before syncing.',
        'EMPTY_WORKSPACE_DEFAULTS'
      );
    }

    const kbRes = await client.query(
      `SELECT * FROM public.knowledge_bases
        WHERE workspace_id = $1::uuid
          AND ($2::uuid[] IS NULL OR id = ANY($2::uuid[]))
        ORDER BY created_at ASC
        FOR UPDATE`,
      [workspaceId, targetKbIds]
    );
    if (targetKbIds && kbRes.rows.length !== targetKbIds.length) {
      const err = new Error('One or more target Knowledge Bases were not found in this workspace.');
      err.status = 404;
      err.code = 'KB_NOT_FOUND';
      throw err;
    }

    if (cleanMode === 'copy_values' && requestedSections.includes('processing')) {
      const reindexing = kbRes.rows.find((k) => k.status === 'reindexing');
      if (reindexing) {
        const err = new Error(
          `Cannot copy processing settings into "${reindexing.name}" while it is re-indexing.`
        );
        err.status = 409;
        err.code = 'KB_REINDEXING';
        throw err;
      }
    }

    const updatedKbs = [];
    for (const kb of kbRes.rows) {
      const updates = [];
      const values = [];
      let idx = 1;

      const nextInheritance = mergeAndValidateConfigInheritance(kb.config_inheritance);
      let inheritanceChanged = false;
      for (const sec of requestedSections) {
        const desired = cleanMode === 'set_inherit' ? 'inherit' : 'override';
        if (nextInheritance[sec] !== desired) {
          nextInheritance[sec] = desired;
          inheritanceChanged = true;
        }
      }
      if (inheritanceChanged || cleanMode === 'set_inherit') {
        updates.push(`config_inheritance = $${idx++}::jsonb`);
        values.push(JSON.stringify(nextInheritance));
      }

      if (cleanMode === 'copy_values') {
        if (requestedSections.includes('llm') && isPlainObject(ragDefaults.llm)) {
          if ('default_llm_connection_id' in ragDefaults.llm) {
            updates.push(`default_llm_connection_id = $${idx++}::uuid`);
            values.push(ragDefaults.llm.default_llm_connection_id || null);
          }
          if ('fallback_llm_connection_id' in ragDefaults.llm) {
            updates.push(`fallback_llm_connection_id = $${idx++}::uuid`);
            values.push(ragDefaults.llm.fallback_llm_connection_id || null);
          }
        }
        if (requestedSections.includes('prompt') && isPlainObject(ragDefaults.prompt)) {
          if (ragDefaults.prompt.system_prompt) {
            updates.push(`system_prompt = $${idx++}`);
            values.push(validateSystemPrompt(ragDefaults.prompt.system_prompt));
          }
          if (isPlainObject(ragDefaults.prompt.prompt_config)) {
            const merged = mergeAndValidatePromptConfig(
              kb.prompt_config,
              ragDefaults.prompt.prompt_config
            );
            updates.push(`prompt_config = $${idx++}::jsonb`);
            values.push(JSON.stringify(merged));
          }
        }
        if (
          requestedSections.includes('retrieval') &&
          isPlainObject(ragDefaults.retrieval?.retrieval_config)
        ) {
          const merged = mergeAndValidateRetrievalConfig(
            kb.retrieval_config,
            ragDefaults.retrieval.retrieval_config
          );
          updates.push(`retrieval_config = $${idx++}::jsonb`);
          values.push(JSON.stringify(merged));
        }
        if (
          requestedSections.includes('generation') &&
          isPlainObject(ragDefaults.generation?.generation_config)
        ) {
          const merged = mergeAndValidateGenerationConfig(
            kb.generation_config,
            ragDefaults.generation.generation_config
          );
          updates.push(`generation_config = $${idx++}::jsonb`);
          values.push(JSON.stringify(merged));
        }
        if (
          requestedSections.includes('guardrails') &&
          isPlainObject(ragDefaults.guardrails?.guardrail_config)
        ) {
          const merged = mergeAndValidateGuardrailConfig(
            kb.guardrail_config,
            ragDefaults.guardrails.guardrail_config
          );
          updates.push(`guardrail_config = $${idx++}::jsonb`);
          values.push(JSON.stringify(merged));
        }
        if (requestedSections.includes('processing') && isPlainObject(ragDefaults.processing)) {
          const proc = ragDefaults.processing;
          if (
            proc.chunk_size !== undefined ||
            proc.chunk_overlap !== undefined ||
            proc.chunking_strategy !== undefined
          ) {
            const check = validateChunkConfig(
              proc.chunk_size ?? kb.chunk_size,
              proc.chunk_overlap ?? kb.chunk_overlap,
              proc.chunking_strategy ?? kb.chunking_strategy
            );
            updates.push(
              `chunk_size = $${idx++}`,
              `chunk_overlap = $${idx++}`,
              `chunking_strategy = $${idx++}`
            );
            values.push(check.chunk_size, check.chunk_overlap, check.chunking_strategy);
          }
          if (isPlainObject(proc.chunking_config)) {
            const merged = mergeAndValidateChunkingConfig(kb.chunking_config, proc.chunking_config);
            updates.push(`chunking_config = $${idx++}::jsonb`);
            values.push(JSON.stringify(merged));
          }
          if (isPlainObject(proc.processing_config)) {
            const merged = mergeAndValidateProcessingConfig(
              kb.processing_config,
              proc.processing_config
            );
            updates.push(`processing_config = $${idx++}::jsonb`);
            values.push(JSON.stringify(merged));
          }
        }
      }

      if (updates.length === 0) continue;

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
          WHERE id = $${idx++}::uuid AND workspace_id = $${idx}::uuid
          RETURNING *`,
        [...values, kb.id, workspaceId]
      );
      if (updRes.rows[0]) {
        const versionRow = await recordKbConfigVersionSnapshot({
          workspaceId,
          kbId: kb.id,
          kbRow: updRes.rows[0],
          changeSummary: `Synced workspace ${requestedSections.join(', ')} (${cleanMode})`,
          userId,
          client,
        });
        updatedKbs.push({
          kb_id: kb.id,
          kb_name: kb.name,
          version_number: versionRow?.version_number || null,
          config_inheritance: updRes.rows[0].config_inheritance,
        });
      }
    }

    await recordWorkspaceAuditEvent({
      workspaceId,
      ...actor,
      action: 'workspace.rag_defaults_synced',
      resourceType: 'workspace',
      resourceId: workspaceId,
      summary: `Synced workspace RAG defaults (${requestedSections.join(', ')}) to ${updatedKbs.length} Knowledge Base(s)`,
      diffMetadata: {
        mode: cleanMode,
        sections: requestedSections,
        kb_ids: updatedKbs.map((k) => k.kb_id),
      },
      client,
    });

    await client.query('COMMIT');
    return {
      mode: cleanMode,
      sections: requestedSections,
      updated_count: updatedKbs.length,
      knowledge_bases: updatedKbs,
    };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Resolve catalog embedding_model_id for a workspace custom/cloud embedding connection.
 */
async function resolveCatalogModelIdForConnection(client, { provider, modelId }) {
  if (provider === 'custom_openai' || provider === 'custom_http') {
    return 'custom/openai-compatible';
  }
  const { rows } = await client.query(
    `SELECT id
       FROM public.embedding_models
      WHERE provider = $1
        AND model_name = $2
        AND is_enabled = TRUE
      LIMIT 1`,
    [provider, modelId]
  );
  if (rows[0]?.id) {
    return rows[0].id;
  }
  return null;
}

/**
 * Synchronize workspaces.settings (and rag_defaults.llm) whenever an llm_connections row
 * is marked default, unmarked, or deleted. Must run inside the caller transaction.
 */
export async function syncWorkspaceDefaultConnectionSetting(
  client,
  { workspaceId, purpose, connectionId, isDefault, provider = null, modelId = null }
) {
  if (!workspaceId || !connectionId) return null;

  const { rows } = await client.query(
    `SELECT settings
       FROM public.workspaces
      WHERE id = $1::uuid
      FOR UPDATE`,
    [workspaceId]
  );
  if (rows.length === 0) return null;

  const current = isPlainObject(rows[0].settings) ? { ...rows[0].settings } : {};
  const ragDefaults = isPlainObject(current.rag_defaults) ? { ...current.rag_defaults } : {};
  let changed = false;

  if (purpose === 'chat') {
    const llmDefaults = isPlainObject(ragDefaults.llm) ? { ...ragDefaults.llm } : {};
    if (isDefault) {
      if (current.default_llm_connection_id !== connectionId) {
        current.default_llm_connection_id = connectionId;
        changed = true;
      }
      if (llmDefaults.default_llm_connection_id !== connectionId) {
        llmDefaults.default_llm_connection_id = connectionId;
        ragDefaults.llm = llmDefaults;
        current.rag_defaults = ragDefaults;
        changed = true;
      }
    } else {
      if (current.default_llm_connection_id === connectionId) {
        current.default_llm_connection_id = null;
        changed = true;
      }
      if (llmDefaults.default_llm_connection_id === connectionId) {
        llmDefaults.default_llm_connection_id = null;
        ragDefaults.llm = llmDefaults;
        current.rag_defaults = ragDefaults;
        changed = true;
      }
    }
  } else if (purpose === 'embedding') {
    if (isDefault) {
      if (current.default_embedding_connection_id !== connectionId) {
        current.default_embedding_connection_id = connectionId;
        changed = true;
      }
      const catalogId = await resolveCatalogModelIdForConnection(client, { provider, modelId });
      if (catalogId && current.default_embedding_model_id !== catalogId) {
        current.default_embedding_model_id = catalogId;
        changed = true;
      } else if (!catalogId && !current.default_embedding_model_id) {
        current.default_embedding_model_id = 'custom/openai-compatible';
        changed = true;
      }
    } else if (current.default_embedding_connection_id === connectionId) {
      current.default_embedding_connection_id = null;
      changed = true;
    }
  } else if (purpose === 'rerank') {
    if (isDefault) {
      if (current.default_rerank_connection_id !== connectionId) {
        current.default_rerank_connection_id = connectionId;
        changed = true;
      }
    } else if (current.default_rerank_connection_id === connectionId) {
      current.default_rerank_connection_id = null;
      changed = true;
    }
  }

  if (!changed) return current;

  await client.query(
    `UPDATE public.workspaces
        SET settings = $2::jsonb,
            updated_at = NOW()
      WHERE id = $1::uuid`,
    [workspaceId, JSON.stringify(current)]
  );
  return current;
}

/**
 * Synchronize public.llm_connections.is_default flags when workspace settings select
 * or clear a default connection ID for a purpose ('chat' or 'embedding').
 */
export async function syncConnectionDefaultFlagFromWorkspace(
  client,
  { workspaceId, purpose, connectionId }
) {
  if (!workspaceId || !purpose) return;
  if (connectionId) {
    await client.query(
      `UPDATE public.llm_connections
          SET is_default = (id = $3::uuid),
              updated_at = CASE WHEN is_default IS DISTINCT FROM (id = $3::uuid) THEN NOW() ELSE updated_at END
        WHERE workspace_id = $1::uuid
          AND purpose = $2`,
      [workspaceId, purpose, connectionId]
    );
  } else {
    await client.query(
      `UPDATE public.llm_connections
          SET is_default = FALSE,
              updated_at = NOW()
        WHERE workspace_id = $1::uuid
          AND purpose = $2
          AND is_default = TRUE`,
      [workspaceId, purpose]
    );
  }
}
