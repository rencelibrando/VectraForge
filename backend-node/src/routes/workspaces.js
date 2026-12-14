import express from 'express';
import crypto from 'crypto';
import { requireAuth } from '../middleware/auth.js';
import { invalidateApiKeyCache } from '../middleware/apiKeyAuth.js';
import {
  WORKSPACE_ROLES,
  invalidateWorkspaceRoleCache,
  isValidUuid,
  requireWorkspaceRole,
} from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { PresenceService } from '../services/presence.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { validateSystemPrompt } from '../services/kbConfigValidators.js';
import {
  syncConnectionDefaultFlagFromWorkspace,
  syncWorkspaceDefaultsToKbs,
  validateWorkspaceRagDefaultsPatch,
} from '../services/workspaceConfigService.js';
import { purgeWorkspaceStorageBlobs } from '../services/workspaceCleanup.js';
import { cancelIngestionJobs } from '../utils/ragClient.js';

const router = express.Router();

const SLUG_REGEX = /^[a-z0-9](?:[a-z0-9-]{1,61}[a-z0-9])?$/;
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const GUARDRAIL_PRESETS = new Set([
  'balanced',
  'strict_enterprise',
  'support_friendly',
  'compliance',
]);

function slugifyName(name) {
  const base = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const suffix = crypto.randomBytes(3).toString('hex');
  return `${base || 'workspace'}-${suffix}`;
}

function normalizeSlug(rawSlug) {
  return String(rawSlug || '')
    .trim()
    .toLowerCase();
}

function isLastOwnerError(err) {
  return Boolean(
    err &&
      typeof err.message === 'string' &&
      err.message.toLowerCase().includes('at least one owner')
  );
}

/**
 * Validates and builds a clean workspace `settings` patch object.
 */
async function sanitizeWorkspaceSettingsPatch(rawSettings, workspaceId) {
  if (rawSettings === undefined) {
    return null;
  }
  if (!rawSettings || typeof rawSettings !== 'object' || Array.isArray(rawSettings)) {
    const err = new Error('Workspace settings must be a JSON object.');
    err.status = 400;
    err.code = 'INVALID_SETTINGS';
    throw err;
  }

  const patch = {};

  if ('company_name' in rawSettings) {
    const val = rawSettings.company_name;
    if (val !== null && typeof val !== 'string') {
      const err = new Error('company_name must be a string.');
      err.status = 400;
      err.code = 'INVALID_SETTINGS';
      throw err;
    }
    patch.company_name = typeof val === 'string' ? val.trim().slice(0, 120) : '';
  }

  if ('default_system_prompt' in rawSettings) {
    const val = rawSettings.default_system_prompt;
    if (val !== null && typeof val !== 'string') {
      const err = new Error('default_system_prompt must be a string or null.');
      err.status = 400;
      err.code = 'INVALID_SETTINGS';
      throw err;
    }
    patch.default_system_prompt =
      typeof val === 'string' && val.trim() ? validateSystemPrompt(val) : null;
  }

  if ('default_guardrail_preset' in rawSettings) {
    const val = rawSettings.default_guardrail_preset;
    if (val !== null && val !== '') {
      if (typeof val !== 'string' || !GUARDRAIL_PRESETS.has(val)) {
        const err = new Error(
          `default_guardrail_preset must be one of: ${[...GUARDRAIL_PRESETS].join(', ')}.`
        );
        err.status = 400;
        err.code = 'INVALID_SETTINGS';
        throw err;
      }
      patch.default_guardrail_preset = val;
    } else {
      patch.default_guardrail_preset = null;
    }
  }

  if ('default_embedding_model_id' in rawSettings) {
    const val = rawSettings.default_embedding_model_id;
    if (val === null || val === '') {
      patch.default_embedding_model_id = null;
      if (!('default_embedding_connection_id' in rawSettings)) {
        patch.default_embedding_connection_id = null;
      }
    } else if (typeof val === 'string') {
      const { rows } = await dbPool.query(
        `SELECT id, deployment_type
           FROM public.embedding_models
          WHERE id = $1 AND is_enabled = TRUE
          LIMIT 1`,
        [val.trim()]
      );
      if (rows.length === 0) {
        const err = new Error(`Unknown or disabled embedding model: ${val}`);
        err.status = 400;
        err.code = 'INVALID_EMBEDDING_MODEL';
        throw err;
      }
      patch.default_embedding_model_id = rows[0].id;
      if (rows[0].deployment_type !== 'custom_api' && !('default_embedding_connection_id' in rawSettings)) {
        patch.default_embedding_connection_id = null;
      }
    } else {
      const err = new Error('default_embedding_model_id must be a string or null.');
      err.status = 400;
      err.code = 'INVALID_SETTINGS';
      throw err;
    }
  }

  if ('default_embedding_connection_id' in rawSettings) {
    const val = rawSettings.default_embedding_connection_id;
    if (val === null || val === '') {
      patch.default_embedding_connection_id = null;
    } else if (isValidUuid(val)) {
      if (workspaceId) {
        const { rows } = await dbPool.query(
          `SELECT id
             FROM public.llm_connections
            WHERE id = $1::uuid AND workspace_id = $2::uuid AND purpose = 'embedding'
            LIMIT 1`,
          [val.trim(), workspaceId]
        );
        if (rows.length === 0) {
          const err = new Error(
            'default_embedding_connection_id does not belong to this workspace.'
          );
          err.status = 400;
          err.code = 'INVALID_LLM_CONNECTION';
          throw err;
        }
      }
      patch.default_embedding_connection_id = val.trim();
    } else {
      const err = new Error('default_embedding_connection_id must be a valid UUID or null.');
      err.status = 400;
      err.code = 'INVALID_SETTINGS';
      throw err;
    }
  }

  if ('default_llm_connection_id' in rawSettings) {
    const val = rawSettings.default_llm_connection_id;
    if (val === null || val === '') {
      patch.default_llm_connection_id = null;
    } else if (isValidUuid(val)) {
      if (workspaceId) {
        const { rows } = await dbPool.query(
          `SELECT id
             FROM public.llm_connections
            WHERE id = $1::uuid AND workspace_id = $2::uuid AND purpose = 'chat'
            LIMIT 1`,
          [val.trim(), workspaceId]
        );
        if (rows.length === 0) {
          const err = new Error(
            'default_llm_connection_id does not belong to this workspace.'
          );
          err.status = 400;
          err.code = 'INVALID_LLM_CONNECTION';
          throw err;
        }
      }
      patch.default_llm_connection_id = val.trim();
    } else {
      const err = new Error('default_llm_connection_id must be a valid UUID or null.');
      err.status = 400;
      err.code = 'INVALID_SETTINGS';
      throw err;
    }
  }

  const hasRagDefaults = 'rag_defaults' in rawSettings;
  const syncLegacyLlm = 'default_llm_connection_id' in patch;
  const syncLegacyPrompt = 'default_system_prompt' in patch;

  if (hasRagDefaults || syncLegacyLlm || syncLegacyPrompt) {
    let currentDefaults = {};
    if (workspaceId) {
      const { rows } = await dbPool.query(
        'SELECT settings FROM public.workspaces WHERE id = $1::uuid LIMIT 1',
        [workspaceId]
      );
      currentDefaults =
        rows[0]?.settings?.rag_defaults && typeof rows[0].settings.rag_defaults === 'object'
          ? { ...rows[0].settings.rag_defaults }
          : {};
    }

    const mergedDefaults = hasRagDefaults
      ? await validateWorkspaceRagDefaultsPatch(
          currentDefaults,
          rawSettings.rag_defaults,
          workspaceId
        )
      : currentDefaults;

    const rawRag = hasRagDefaults && rawSettings.rag_defaults && typeof rawSettings.rag_defaults === 'object'
      ? rawSettings.rag_defaults
      : {};

    if (
      syncLegacyLlm &&
      !(rawRag.llm && typeof rawRag.llm === 'object' && 'default_llm_connection_id' in rawRag.llm)
    ) {
      mergedDefaults.llm = {
        ...(mergedDefaults.llm || {}),
        default_llm_connection_id: patch.default_llm_connection_id,
      };
    }

    if (
      syncLegacyPrompt &&
      !(rawRag.prompt && typeof rawRag.prompt === 'object' && 'system_prompt' in rawRag.prompt)
    ) {
      const nextPrompt = { ...(mergedDefaults.prompt || {}) };
      if (patch.default_system_prompt) {
        nextPrompt.system_prompt = patch.default_system_prompt;
      } else {
        delete nextPrompt.system_prompt;
      }
      mergedDefaults.prompt = nextPrompt;
    }

    patch.rag_defaults = mergedDefaults;

    // Keep legacy flat workspace defaults synchronized when updated via rag_defaults
    if (
      rawRag.llm &&
      typeof rawRag.llm === 'object' &&
      'default_llm_connection_id' in rawRag.llm
    ) {
      patch.default_llm_connection_id = mergedDefaults.llm?.default_llm_connection_id ?? null;
    }
    if (
      rawRag.prompt &&
      typeof rawRag.prompt === 'object' &&
      'system_prompt' in rawRag.prompt
    ) {
      patch.default_system_prompt = mergedDefaults.prompt?.system_prompt ?? null;
    }
    if (
      mergedDefaults.prompt?.prompt_config &&
      typeof mergedDefaults.prompt.prompt_config.company_name === 'string' &&
      mergedDefaults.prompt.prompt_config.company_name
    ) {
      patch.company_name = mergedDefaults.prompt.prompt_config.company_name;
    }
  }

  return patch;
}

/**
 * Ensures an authenticated user has at least one workspace (defensive fallback
 * for users created before migration 001's signup trigger).
 */
async function ensureDefaultWorkspaceForUser(user) {
  const displayName =
    (user.user_metadata?.full_name && String(user.user_metadata.full_name).trim()) ||
    (user.email ? user.email.split('@')[0] : 'My');
  const companyName =
    user.user_metadata?.company_name && String(user.user_metadata.company_name).trim()
      ? String(user.user_metadata.company_name).trim()
      : null;

  const wsName = `${companyName || displayName}'s Workspace`;
  const wsSlug = `ws-${user.id.replace(/-/g, '').slice(0, 12)}-${crypto.randomBytes(2).toString('hex')}`;
  const settings = companyName ? { company_name: companyName } : {};

  const client = await dbPool.connect();
  try {
    await client.query('BEGIN');
    // Re-check inside transaction to avoid double-creation under concurrent requests
    const existing = await client.query(
      `SELECT workspace_id FROM public.workspace_members WHERE user_id = $1::uuid LIMIT 1`,
      [user.id]
    );
    if (existing.rows.length > 0) {
      await client.query('COMMIT');
      return;
    }

    await client.query(
      `INSERT INTO public.profiles (id, full_name)
       VALUES ($1::uuid, $2)
       ON CONFLICT (id) DO NOTHING`,
      [user.id, displayName]
    );

    const inserted = await client.query(
      `INSERT INTO public.workspaces (name, slug, owner_id, settings)
       VALUES ($1, $2, $3::uuid, $4::jsonb)
       RETURNING id`,
      [wsName, wsSlug, user.id, JSON.stringify(settings)]
    );

    await client.query(
      `INSERT INTO public.workspace_members (workspace_id, user_id, role)
       VALUES ($1::uuid, $2::uuid, 'owner')
       ON CONFLICT (workspace_id, user_id) DO NOTHING`,
      [inserted.rows[0].id, user.id]
    );

    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function fetchUserWorkspaces(userId) {
  const { rows } = await dbPool.query(
    `SELECT
       w.id,
       w.name,
       w.slug,
       w.owner_id,
       w.plan_tier,
       w.settings,
       w.created_at,
       w.updated_at,
       wm.role,
       (SELECT COUNT(*)::int FROM public.workspace_members m WHERE m.workspace_id = w.id) AS member_count,
       (SELECT COUNT(*)::int FROM public.knowledge_bases kb WHERE kb.workspace_id = w.id) AS kb_count
     FROM public.workspaces w
     JOIN public.workspace_members wm
       ON wm.workspace_id = w.id
      AND wm.user_id = $1::uuid
     ORDER BY w.created_at ASC`,
    [userId]
  );
  return rows;
}

// GET /api/workspaces: List all workspaces the authenticated user belongs to
router.get('/', requireAuth, async (req, res, next) => {
  try {
    let workspaces = await fetchUserWorkspaces(req.user.id);
    if (workspaces.length === 0) {
      await ensureDefaultWorkspaceForUser(req.user);
      workspaces = await fetchUserWorkspaces(req.user.id);
    }
    return res.json({ workspaces });
  } catch (err) {
    return next(err);
  }
});

// POST /api/workspaces: Create a new workspace (caller becomes `owner`)
router.post('/', requireAuth, async (req, res, next) => {
  try {
    const rawName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
    if (rawName.length < 2 || rawName.length > 80) {
      return res.status(400).json({
        error: 'Workspace name must be between 2 and 80 characters.',
        code: 'INVALID_WORKSPACE_NAME',
      });
    }

    let slug;
    if (req.body?.slug !== undefined && String(req.body.slug).trim() !== '') {
      slug = normalizeSlug(req.body.slug);
      if (!SLUG_REGEX.test(slug)) {
        return res.status(400).json({
          error:
            'Slug must be 3–63 characters of lowercase letters, numbers, and hyphens (cannot start or end with a hyphen).',
          code: 'INVALID_WORKSPACE_SLUG',
        });
      }
    } else {
      slug = slugifyName(rawName);
    }

    const sanitizedSettings =
      (await sanitizeWorkspaceSettingsPatch(req.body?.settings, null)) || {};

    const client = await dbPool.connect();
    try {
      await client.query('BEGIN');

      const wsInsert = await client.query(
        `INSERT INTO public.workspaces (name, slug, owner_id, settings)
         VALUES ($1, $2, $3::uuid, $4::jsonb)
         RETURNING id, name, slug, owner_id, plan_tier, settings, created_at, updated_at`,
        [rawName, slug, req.user.id, JSON.stringify(sanitizedSettings)]
      );

      const ws = wsInsert.rows[0];

      await client.query(
        `INSERT INTO public.workspace_members (workspace_id, user_id, role)
         VALUES ($1::uuid, $2::uuid, 'owner')`,
        [ws.id, req.user.id]
      );

      await client.query('COMMIT');

      return res.status(201).json({
        workspace: {
          ...ws,
          role: 'owner',
          member_count: 1,
          kb_count: 0,
        },
      });
    } catch (err) {
      await client.query('ROLLBACK');
      if (err?.code === '23505') {
        return res.status(409).json({
          error: 'A workspace with that slug already exists. Please choose another slug.',
          code: 'SLUG_CONFLICT',
        });
      }
      throw err;
    } finally {
      client.release();
    }
  } catch (err) {
    return next(err);
  }
});

// GET /api/workspaces/:id: Get workspace details (member+)
router.get(
  '/:id',
  requireAuth,
  requireWorkspaceRole(null, { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const { rows } = await dbPool.query(
        `SELECT
           w.id,
           w.name,
           w.slug,
           w.owner_id,
           w.plan_tier,
           w.settings,
           w.created_at,
           w.updated_at,
           wm.role,
           (SELECT COUNT(*)::int FROM public.workspace_members m WHERE m.workspace_id = w.id) AS member_count,
           (SELECT COUNT(*)::int FROM public.knowledge_bases kb WHERE kb.workspace_id = w.id) AS kb_count
         FROM public.workspaces w
         JOIN public.workspace_members wm
           ON wm.workspace_id = w.id AND wm.user_id = $2::uuid
         WHERE w.id = $1::uuid
         LIMIT 1`,
        [req.workspaceId, req.user.id]
      );

      if (rows.length === 0) {
        return res.status(404).json({
          error: 'Workspace not found.',
          code: 'WORKSPACE_NOT_FOUND',
        });
      }

      return res.json({ workspace: rows[0] });
    } catch (err) {
      return next(err);
    }
  }
);

// PATCH /api/workspaces/:id: Update workspace name, slug, and/or AI defaults
router.patch(
  '/:id',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin'], { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const updates = [];
      const values = [];
      let paramIdx = 1;

      if (req.body?.name !== undefined) {
        const trimmedName = typeof req.body.name === 'string' ? req.body.name.trim() : '';
        if (trimmedName.length < 2 || trimmedName.length > 80) {
          return res.status(400).json({
            error: 'Workspace name must be between 2 and 80 characters.',
            code: 'INVALID_WORKSPACE_NAME',
          });
        }
        updates.push(`name = $${paramIdx++}`);
        values.push(trimmedName);
      }

      if (req.body?.slug !== undefined) {
        const slug = normalizeSlug(req.body.slug);
        if (!SLUG_REGEX.test(slug)) {
          return res.status(400).json({
            error:
              'Slug must be 3–63 characters of lowercase letters, numbers, and hyphens.',
            code: 'INVALID_WORKSPACE_SLUG',
          });
        }
        updates.push(`slug = $${paramIdx++}`);
        values.push(slug);
      }

      let settingsPatch = null;
      if (req.body?.settings !== undefined) {
        settingsPatch = await sanitizeWorkspaceSettingsPatch(
          req.body.settings,
          req.workspaceId
        );
        updates.push(`settings = COALESCE(settings, '{}'::jsonb) || $${paramIdx++}::jsonb`);
        values.push(JSON.stringify(settingsPatch));
      }

      if (updates.length === 0) {
        return res.status(400).json({
          error: 'Provide at least one updatable field (name, slug, or settings).',
          code: 'EMPTY_UPDATE',
        });
      }

      values.push(req.workspaceId);

      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');
        const { rows } = await client.query(
          `UPDATE public.workspaces
              SET ${updates.join(', ')}
            WHERE id = $${paramIdx}::uuid
            RETURNING id, name, slug, owner_id, plan_tier, settings, created_at, updated_at`,
          values
        );

        if (rows.length === 0) {
          await client.query('ROLLBACK').catch(() => {});
          return res.status(404).json({
            error: 'Workspace not found.',
            code: 'WORKSPACE_NOT_FOUND',
          });
        }

        if (settingsPatch && 'default_llm_connection_id' in settingsPatch) {
          await syncConnectionDefaultFlagFromWorkspace(client, {
            workspaceId: req.workspaceId,
            purpose: 'chat',
            connectionId: settingsPatch.default_llm_connection_id || null,
          });
        }
        if (settingsPatch && 'default_embedding_connection_id' in settingsPatch) {
          await syncConnectionDefaultFlagFromWorkspace(client, {
            workspaceId: req.workspaceId,
            purpose: 'embedding',
            connectionId: settingsPatch.default_embedding_connection_id || null,
          });
        }

        await client.query('COMMIT');

        const counts = await dbPool.query(
          `SELECT
             (SELECT COUNT(*)::int FROM public.workspace_members WHERE workspace_id = $1::uuid) AS member_count,
             (SELECT COUNT(*)::int FROM public.knowledge_bases WHERE workspace_id = $1::uuid) AS kb_count`,
          [req.workspaceId]
        );

        await recordWorkspaceAuditEvent({
          workspaceId: req.workspaceId,
          ...extractAuditActor(req),
          action: 'workspace.updated',
          resourceType: 'workspace',
          resourceId: req.workspaceId,
          summary: `Updated workspace settings (${rows[0].name})`,
          diffMetadata: {
            updated_fields: Object.keys(req.body || {}),
          },
        });

        return res.json({
          workspace: {
            ...rows[0],
            role: req.workspaceRole,
            member_count: counts.rows[0]?.member_count ?? 1,
            kb_count: counts.rows[0]?.kb_count ?? 0,
          },
        });
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        if (err?.code === '23505') {
          return res.status(409).json({
            error: 'A workspace with that slug already exists.',
            code: 'SLUG_CONFLICT',
          });
        }
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /api/workspaces/:id: Owner-only workspace deletion (purges Storage first)
router.delete(
  '/:id',
  requireAuth,
  requireWorkspaceRole(['owner'], { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const cleanup = await purgeWorkspaceStorageBlobs([req.workspaceId]);
      if (cleanup.errors.length > 0) {
        console.warn(
          `[Workspaces] Storage cleanup warnings for ${req.workspaceId}:`,
          cleanup.errors
        );
      }

      const { rowCount } = await dbPool.query(
        `DELETE FROM public.workspaces WHERE id = $1::uuid`,
        [req.workspaceId]
      );

      if (rowCount === 0) {
        return res.status(404).json({
          error: 'Workspace not found.',
          code: 'WORKSPACE_NOT_FOUND',
        });
      }

      await cancelIngestionJobs({
        workspaceId: req.workspaceId,
        cancelWorkspace: true,
        requestId: req.requestId,
      });

      invalidateWorkspaceRoleCache(req.workspaceId);
      invalidateApiKeyCache({ workspaceId: req.workspaceId });

      return res.json({
        deleted: true,
        id: req.workspaceId,
        deleted_storage_files: cleanup.deletedPaths,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/workspaces/:id/members: List team members (member+)
router.get(
  '/:id/members',
  requireAuth,
  requireWorkspaceRole(null, { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const { rows } = await dbPool.query(
        `SELECT
           wm.workspace_id,
           wm.user_id,
           wm.role,
           wm.created_at,
           u.email,
           COALESCE(p.full_name, u.raw_user_meta_data->>'full_name', '') AS full_name,
           p.avatar_url
         FROM public.workspace_members wm
         JOIN auth.users u ON u.id = wm.user_id
         LEFT JOIN public.profiles p ON p.id = wm.user_id
         WHERE wm.workspace_id = $1::uuid
         ORDER BY
           CASE wm.role
             WHEN 'owner' THEN 1
             WHEN 'admin' THEN 2
             WHEN 'editor' THEN 3
             ELSE 4
           END,
           wm.created_at ASC`,
        [req.workspaceId]
      );

      return res.json({ members: rows });
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/workspaces/:id/members: Add existing registered user by email
router.post(
  '/:id/members',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin'], { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const email = typeof req.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
      const role = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : 'viewer';

      if (!email || !EMAIL_REGEX.test(email)) {
        return res.status(400).json({
          error: 'A valid member email address is required.',
          code: 'INVALID_EMAIL',
        });
      }

      if (!WORKSPACE_ROLES.includes(role)) {
        return res.status(400).json({
          error: `Role must be one of: ${WORKSPACE_ROLES.join(', ')}.`,
          code: 'INVALID_ROLE',
        });
      }

      if (role === 'owner' && req.workspaceRole !== 'owner') {
        return res.status(403).json({
          error: 'Only workspace owners can assign the owner role.',
          code: 'OWNER_ROLE_REQUIRED',
        });
      }

      const userLookup = await dbPool.query(
        `SELECT u.id, u.email,
                COALESCE(p.full_name, u.raw_user_meta_data->>'full_name', '') AS full_name,
                p.avatar_url
           FROM auth.users u
           LEFT JOIN public.profiles p ON p.id = u.id
          WHERE lower(u.email) = $1
          LIMIT 1`,
        [email]
      );

      if (userLookup.rows.length === 0) {
        return res.status(404).json({
          error:
            'No VectraForge account exists for that email yet. Ask your teammate to sign up first, then add them here.',
          code: 'USER_NOT_FOUND',
        });
      }

      const targetUser = userLookup.rows[0];

      try {
        const inserted = await dbPool.query(
          `INSERT INTO public.workspace_members (workspace_id, user_id, role)
           VALUES ($1::uuid, $2::uuid, $3)
           RETURNING workspace_id, user_id, role, created_at`,
          [req.workspaceId, targetUser.id, role]
        );

        invalidateWorkspaceRoleCache(req.workspaceId, targetUser.id);

        await recordWorkspaceAuditEvent({
          workspaceId: req.workspaceId,
          ...extractAuditActor(req),
          action: 'member.invited',
          resourceType: 'workspace_member',
          resourceId: targetUser.id,
          summary: `Added workspace member ${targetUser.email} with role '${role}'`,
          diffMetadata: { email: targetUser.email, role },
        });

        return res.status(201).json({
          member: {
            ...inserted.rows[0],
            email: targetUser.email,
            full_name: targetUser.full_name,
            avatar_url: targetUser.avatar_url,
          },
        });
      } catch (err) {
        if (err?.code === '23505') {
          return res.status(409).json({
            error: 'This user is already a member of the workspace.',
            code: 'ALREADY_MEMBER',
          });
        }
        throw err;
      }
    } catch (err) {
      return next(err);
    }
  }
);

// PATCH /api/workspaces/:id/members/:userId: Update a member's RBAC role
router.patch(
  '/:id/members/:userId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin'], { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const targetUserId = String(req.params.userId || '').trim();
      const newRole = typeof req.body?.role === 'string' ? req.body.role.trim().toLowerCase() : '';

      if (!isValidUuid(targetUserId)) {
        return res.status(400).json({
          error: 'Target user ID must be a valid UUID.',
          code: 'INVALID_USER_ID',
        });
      }

      if (!WORKSPACE_ROLES.includes(newRole)) {
        return res.status(400).json({
          error: `Role must be one of: ${WORKSPACE_ROLES.join(', ')}.`,
          code: 'INVALID_ROLE',
        });
      }

      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');

        const existingRes = await client.query(
          `SELECT role
             FROM public.workspace_members
            WHERE workspace_id = $1::uuid AND user_id = $2::uuid
            FOR UPDATE`,
          [req.workspaceId, targetUserId]
        );

        if (existingRes.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({
            error: 'Workspace member not found.',
            code: 'MEMBER_NOT_FOUND',
          });
        }

        const currentRole = existingRes.rows[0].role;

        if (
          (currentRole === 'owner' || newRole === 'owner') &&
          req.workspaceRole !== 'owner'
        ) {
          await client.query('ROLLBACK');
          return res.status(403).json({
            error: 'Only workspace owners can promote to or modify the owner role.',
            code: 'OWNER_ROLE_REQUIRED',
          });
        }

        const updatedRes = await client.query(
          `UPDATE public.workspace_members
              SET role = $3
            WHERE workspace_id = $1::uuid AND user_id = $2::uuid
            RETURNING workspace_id, user_id, role, created_at`,
          [req.workspaceId, targetUserId, newRole]
        );

        // If demoting the primary owner_id while another owner exists, keep workspaces.owner_id consistent
        if (currentRole === 'owner' && newRole !== 'owner') {
          const replacement = await client.query(
            `SELECT user_id
               FROM public.workspace_members
              WHERE workspace_id = $1::uuid
                AND role = 'owner'
                AND user_id <> $2::uuid
              ORDER BY created_at ASC
              LIMIT 1`,
            [req.workspaceId, targetUserId]
          );
          if (replacement.rows.length > 0) {
            await client.query(
              `UPDATE public.workspaces
                  SET owner_id = $2::uuid
                WHERE id = $1::uuid AND owner_id = $3::uuid`,
              [req.workspaceId, replacement.rows[0].user_id, targetUserId]
            );
          }
        }

        const profileRes = await client.query(
          `SELECT u.email,
                  COALESCE(p.full_name, u.raw_user_meta_data->>'full_name', '') AS full_name,
                  p.avatar_url
             FROM auth.users u
             LEFT JOIN public.profiles p ON p.id = u.id
            WHERE u.id = $1::uuid`,
          [targetUserId]
        );

        await client.query('COMMIT');
        invalidateWorkspaceRoleCache(req.workspaceId, targetUserId);

        await recordWorkspaceAuditEvent({
          workspaceId: req.workspaceId,
          ...extractAuditActor(req),
          action: 'member.role_changed',
          resourceType: 'workspace_member',
          resourceId: targetUserId,
          summary: `Changed member ${profileRes.rows[0]?.email || targetUserId} role from ${currentRole} to ${newRole}`,
          diffMetadata: {
            user_id: targetUserId,
            previous_role: currentRole,
            next_role: newRole,
          },
        });

        return res.json({
          member: {
            ...updatedRes.rows[0],
            email: profileRes.rows[0]?.email || '',
            full_name: profileRes.rows[0]?.full_name || '',
            avatar_url: profileRes.rows[0]?.avatar_url || null,
          },
        });
      } catch (err) {
        await client.query('ROLLBACK');
        if (isLastOwnerError(err)) {
          return res.status(400).json({
            error:
              'Workspace must retain at least one owner. Promote another member to owner first.',
            code: 'LAST_OWNER_REQUIRED',
          });
        }
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /api/workspaces/:id/members/:userId: Remove a member or leave workspace
router.delete(
  '/:id/members/:userId',
  requireAuth,
  requireWorkspaceRole(null, { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const targetUserId = String(req.params.userId || '').trim();
      if (!isValidUuid(targetUserId)) {
        return res.status(400).json({
          error: 'Target user ID must be a valid UUID.',
          code: 'INVALID_USER_ID',
        });
      }

      const isSelf = targetUserId === req.user.id;
      const isAdminOrOwner = req.workspaceRole === 'owner' || req.workspaceRole === 'admin';
      if (!isSelf && !isAdminOrOwner) {
        return res.status(403).json({
          error: 'Only workspace owners and admins can remove other members.',
          code: 'INSUFFICIENT_WORKSPACE_ROLE',
        });
      }

      const client = await dbPool.connect();
      try {
        await client.query('BEGIN');

        const existingRes = await client.query(
          `SELECT role
             FROM public.workspace_members
            WHERE workspace_id = $1::uuid AND user_id = $2::uuid
            FOR UPDATE`,
          [req.workspaceId, targetUserId]
        );

        if (existingRes.rows.length === 0) {
          await client.query('ROLLBACK');
          return res.status(404).json({
            error: 'Workspace member not found.',
            code: 'MEMBER_NOT_FOUND',
          });
        }

        const targetRole = existingRes.rows[0].role;
        if (!isSelf && targetRole === 'owner' && req.workspaceRole !== 'owner') {
          await client.query('ROLLBACK');
          return res.status(403).json({
            error: 'Only workspace owners can remove another owner.',
            code: 'OWNER_ROLE_REQUIRED',
          });
        }

        // If removing the current workspaces.owner_id, transfer owner_id to another owner first
        if (targetRole === 'owner') {
          const replacement = await client.query(
            `SELECT user_id
               FROM public.workspace_members
              WHERE workspace_id = $1::uuid
                AND role = 'owner'
                AND user_id <> $2::uuid
              ORDER BY created_at ASC
              LIMIT 1`,
            [req.workspaceId, targetUserId]
          );
          if (replacement.rows.length > 0) {
            await client.query(
              `UPDATE public.workspaces
                  SET owner_id = $2::uuid
                WHERE id = $1::uuid AND owner_id = $3::uuid`,
              [req.workspaceId, replacement.rows[0].user_id, targetUserId]
            );
          }
        }

        await client.query(
          `DELETE FROM public.workspace_members
            WHERE workspace_id = $1::uuid AND user_id = $2::uuid`,
          [req.workspaceId, targetUserId]
        );

        await client.query('COMMIT');
        invalidateWorkspaceRoleCache(req.workspaceId, targetUserId);

        await recordWorkspaceAuditEvent({
          workspaceId: req.workspaceId,
          ...extractAuditActor(req),
          action: 'member.removed',
          resourceType: 'workspace_member',
          resourceId: targetUserId,
          summary: `Removed workspace member ${targetUserId} (${targetRole})`,
          diffMetadata: { user_id: targetUserId, removed_role: targetRole },
        });

        return res.json({
          removed: true,
          workspace_id: req.workspaceId,
          user_id: targetUserId,
        });
      } catch (err) {
        await client.query('ROLLBACK');
        if (isLastOwnerError(err)) {
          return res.status(400).json({
            error:
              'Workspace must retain at least one owner. Transfer ownership or delete the workspace instead.',
            code: 'LAST_OWNER_REQUIRED',
          });
        }
        throw err;
      } finally {
        client.release();
      }
    } catch (err) {
      return next(err);
    }
  }
);

const presenceReadLimiter = createInternalRateLimiter({
  routeKey: 'workspace-presence',
  limitRpm: 120,
});

// GET /api/workspaces/:workspaceId/presence: Tenant-isolated live online members
router.get(
  '/:workspaceId/presence',
  requireAuth,
  requireWorkspaceRole(null, { paramName: 'workspaceId', allowHeader: false }),
  presenceReadLimiter,
  async (req, res, next) => {
    try {
      const data = await PresenceService.getWorkspaceOnlineMembers(req.workspaceId, req.user.id);
      return res.json(data);
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/workspaces/:id/rag-defaults/sync: Apply or link workspace RAG defaults across KBs
router.post(
  '/:id/rag-defaults/sync',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin'], { paramName: 'id', allowHeader: false }),
  async (req, res, next) => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      const out = await syncWorkspaceDefaultsToKbs({
        workspaceId: req.workspaceId,
        userId: req.user?.id || null,
        sections: body.sections,
        kbIds: body.kb_ids,
        mode: body.mode,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
