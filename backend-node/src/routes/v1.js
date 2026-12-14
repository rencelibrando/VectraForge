/**
 * External Developer API router (/v1/*).
 *
 * Protected globally by `authenticateApiKey` (Bearer rag_sk_live_..., SHA-256 hash
 * lookup, revoked/expired check, and per-key sliding-window RPM via BaseRateLimitStore).
 * Each route enforces its required permission scope and KB allowlist before execution.
 *
 * Streaming `/v1/kbs/:kbId/chat` uses Node 20 native `fetch()` (`ragFetch`) plus
 * `Readable.fromWeb(upstream.body)` so both SSE (`stream: true`) and JSON (`stream: false`)
 * work cleanly after `express.json()` without http-proxy-middleware hangs.
 */

import express from 'express';
import {
  authenticateApiKey,
  requireApiKeyKbAccess,
  requireApiKeyScope,
} from '../middleware/apiKeyAuth.js';
import { enforceUsageRestriction } from '../middleware/usageRestrictionGuard.js';
import { isValidUuid } from '../middleware/workspaceAuth.js';
import { buildWorkspaceAnalyticsOverview, parseDays, parseSource } from './analytics.js';
import {
  createWorkspaceKb,
  deleteWorkspaceKb,
  getWorkspaceKb,
  listWorkspaceKbs,
  triggerWorkspaceKbReindex,
  updateWorkspaceKb,
} from './knowledgeBases.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { dbPool } from '../services/db.js';
import {
  bulkDocumentAction,
  updateDocumentMetadata,
} from '../services/documentLifecycleService.js';
import {
  createKbProfile,
  deleteKbProfile,
  listKbProfiles,
  updateKbProfile,
} from '../services/kbProfilesService.js';
import {
  deleteKbDocument,
  documentUploadMiddleware,
  getKbDocument,
  ingestUploadedDocuments,
  listDocumentChunks,
  listKbDocuments,
  unlinkTempFiles,
} from '../services/documentService.js';
import { listWorkspaceEmbeddingModels } from '../services/embeddingCatalog.js';
import {
  cancelWorkspaceJob,
  flushWorkspaceSemanticCache,
  getWorkspaceCacheSummary,
  getWorkspaceJob,
  getWorkspaceJobsSummary,
  listWorkspaceJobs,
  retryWorkspaceJob,
} from '../services/jobsService.js';
import { getWorkspaceTraceDetail, listWorkspaceTraces } from '../services/tracesService.js';
import { PresenceService } from '../services/presence.js';
import {
  createWorkspaceAlertRule,
  createWorkspaceWebhook,
  deleteWorkspaceAlertRule,
  deleteWorkspaceWebhook,
  listWebhookDeliveries,
  listWorkspaceAlertRules,
  listWorkspaceWebhooks,
  retryWebhookDelivery,
  testWorkspaceAlertRule,
  testWorkspaceWebhook,
  updateWorkspaceAlertRule,
  updateWorkspaceWebhook,
} from '../services/webhooksService.js';
import {
  resolveTargetKbIds,
  validateAclGroups,
  validateMetadataFilterDsl,
} from '../utils/metadataFilterDsl.js';
import { ragFetch } from '../utils/ragClient.js';
import {
  assertKbInWorkspace,
  assertKbsInWorkspace,
  assertOptionalChatConnection,
  forwardUpstreamError,
  pipeSseResponse,
} from '../utils/ragProxyHelpers.js';

const router = express.Router();

// Deny by default across every /v1 endpoint
router.use(authenticateApiKey);
router.use(enforceUsageRestriction);

function createHttpError(status, message, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Validate an optional client-supplied `session_id` on `/v1/kbs/:kbId/chat`.
 *
 * If the session exists, it must belong to `(workspaceId, kbId)` or 403 is thrown.
 * If it does not exist yet, a new workspace/KB-scoped `chat_sessions` row is created so
 * multi-turn conversation memory works automatically for external API apps.
 */
async function ensureScopedApiSession({
  workspaceId,
  kbId,
  sessionId,
  llmConnectionId,
  queryPreview,
}) {
  if (!sessionId) return null;
  const cleanId = String(sessionId).trim();
  if (!isValidUuid(cleanId)) {
    throw createHttpError(400, 'session_id must be a valid UUID.', 'INVALID_SESSION_ID');
  }

  const title = (queryPreview || 'API Chat Session').trim().slice(0, 80) || 'API Chat Session';
  // Single atomic round-trip: insert if absent (no dead tuple on existing row) and return owner scope
  const res = await dbPool.query(
    `WITH ins AS (
       INSERT INTO public.chat_sessions (id, workspace_id, kb_id, llm_connection_id, user_id, title)
       VALUES ($1::uuid, $2::uuid, $3::uuid, $4::uuid, NULL, $5)
       ON CONFLICT (id) DO NOTHING
       RETURNING workspace_id, kb_id
     )
     SELECT workspace_id, kb_id FROM ins
     UNION ALL
     SELECT workspace_id, kb_id FROM public.chat_sessions WHERE id = $1::uuid
     LIMIT 1`,
    [cleanId, workspaceId, kbId, llmConnectionId || null, title]
  );

  if (
    res.rows.length === 0 ||
    String(res.rows[0].workspace_id) !== String(workspaceId) ||
    String(res.rows[0].kb_id) !== String(kbId)
  ) {
    throw createHttpError(
      403,
      'This session_id does not belong to the authorized workspace and Knowledge Base.',
      'SESSION_ACCESS_DENIED'
    );
  }

  return cleanId;
}

// GET /v1/models/embeddings — List enabled local, cloud, and custom embedding models
router.get('/models/embeddings', async (req, res, next) => {
  try {
    const payload = await listWorkspaceEmbeddingModels(req.workspaceId);
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// GET /v1/llm-connections — Read-only public listing of workspace chat LLM connections
router.get('/llm-connections', async (req, res, next) => {
  try {
    const { rows } = await dbPool.query(
      `SELECT id, name, purpose, provider, model_id, context_window_tokens, is_default, last_test_status
         FROM public.llm_connections
        WHERE workspace_id = $1::uuid
          AND purpose = 'chat'
        ORDER BY is_default DESC, created_at ASC`,
      [req.workspaceId]
    );
    return res.json({ connections: rows });
  } catch (err) {
    return next(err);
  }
});

// GET /v1/usage — Self-introspection and 30d usage summary for the calling API key
router.get('/usage', async (req, res, next) => {
  try {
    const [usageRes, breakdownRes] = await Promise.all([
      dbPool.query(
        `SELECT
           COUNT(*)::int AS requests_30d,
           COUNT(*) FILTER (WHERE error_code IS NOT NULL)::int AS errors_30d,
           COALESCE(SUM(input_tokens), 0)::bigint AS input_tokens_30d,
           COALESCE(SUM(output_tokens), 0)::bigint AS output_tokens_30d,
           ROUND(AVG(latency_ms) FILTER (WHERE latency_ms > 0))::int AS avg_latency_ms_30d
         FROM public.usage_events
         WHERE workspace_id = $1::uuid
           AND api_key_id = $2::uuid
           AND created_at >= NOW() - INTERVAL '30 days'`,
        [req.workspaceId, req.apiKey.id]
      ),
      dbPool.query(
        `SELECT
           event_type,
           COUNT(*)::int AS requests,
           COUNT(*) FILTER (WHERE error_code IS NOT NULL)::int AS errors,
           COALESCE(SUM(input_tokens + output_tokens), 0)::bigint AS tokens,
           ROUND(AVG(latency_ms) FILTER (WHERE latency_ms > 0))::int AS avg_latency_ms
         FROM public.usage_events
         WHERE workspace_id = $1::uuid
           AND api_key_id = $2::uuid
           AND created_at >= NOW() - INTERVAL '30 days'
         GROUP BY event_type
         ORDER BY requests DESC`,
        [req.workspaceId, req.apiKey.id]
      ),
    ]);

    const row = usageRes.rows[0] || {};
    const inputTokens = Number(row.input_tokens_30d || 0);
    const outputTokens = Number(row.output_tokens_30d || 0);
    return res.json({
      api_key: req.apiKey,
      usage_30d: {
        requests: Number(row.requests_30d || 0),
        errors: Number(row.errors_30d || 0),
        input_tokens: inputTokens,
        output_tokens: outputTokens,
        total_tokens: inputTokens + outputTokens,
        avg_latency_ms:
          row.avg_latency_ms_30d !== null && row.avg_latency_ms_30d !== undefined
            ? Number(row.avg_latency_ms_30d)
            : null,
      },
      breakdown_by_event: (breakdownRes.rows || []).map((r) => ({
        event_type: r.event_type,
        requests: Number(r.requests || 0),
        errors: Number(r.errors || 0),
        tokens: Number(r.tokens || 0),
        avg_latency_ms:
          r.avg_latency_ms !== null && r.avg_latency_ms !== undefined
            ? Number(r.avg_latency_ms)
            : null,
      })),
    });
  } catch (err) {
    return next(err);
  }
});

// GET /v1/analytics/overview (and /v1/metrics alias) — Workspace/KB telemetry scoped to key allowlist
async function handleV1AnalyticsOverview(req, res, next) {
  try {
    const { daysKey, daysInt } = parseDays(req.query.days);
    const source = parseSource(req.query.source);
    let kbId = null;

    if (req.query.kb_id && String(req.query.kb_id).trim() !== '' && req.query.kb_id !== 'all') {
      const candidate = String(req.query.kb_id).trim();
      if (!isValidUuid(candidate)) {
        return res.status(400).json({ error: 'kb_id must be a valid UUID.', code: 'INVALID_KB_ID' });
      }
      assertApiKeyAllowsEveryKb(req.apiKey, [candidate]);
      kbId = candidate;
    }

    const payload = await buildWorkspaceAnalyticsOverview({
      workspaceId: req.workspaceId,
      daysKey,
      daysInt,
      kbId,
      source,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
}

router.get('/analytics/overview', requireApiKeyScope('analytics:read'), handleV1AnalyticsOverview);
router.get('/metrics', requireApiKeyScope('analytics:read'), handleV1AnalyticsOverview);

// Knowledge Base management (/v1/kbs)
router.get('/kbs', requireApiKeyScope('kbs:read'), async (req, res, next) => {
  try {
    const payload = await listWorkspaceKbs(req.workspaceId, {
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.post('/kbs', requireApiKeyScope('kbs:write'), async (req, res, next) => {
  try {
    if (Array.isArray(req.apiKey.allowed_kb_ids)) {
      return res.status(403).json({
        error: 'KB-restricted API keys cannot create new workspace Knowledge Bases.',
        code: 'KB_ACCESS_DENIED',
      });
    }
    const payload = await createWorkspaceKb({
      workspaceId: req.workspaceId,
      body: req.body,
      workspaceRole: 'admin',
      userId: null,
      actor: extractAuditActor(req),
    });
    return res.status(201).json(payload);
  } catch (err) {
    return next(err);
  }
});

router.get(
  '/kbs/:kbId',
  requireApiKeyScope('kbs:read'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const payload = await getWorkspaceKb(req.workspaceId, req.params.kbId);
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/kbs/:kbId',
  requireApiKeyScope('kbs:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const payload = await updateWorkspaceKb({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        body: req.body,
        workspaceRole: 'admin',
        userId: null,
        actor: extractAuditActor(req),
      });
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/kbs/:kbId/reindex',
  requireApiKeyScope('kbs:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const payload = await triggerWorkspaceKbReindex({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        body: req.body,
        requestId: req.requestId,
        actor: extractAuditActor(req),
      });
      return res.status(202).json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/kbs/:kbId',
  requireApiKeyScope('kbs:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const payload = await deleteWorkspaceKb({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        requestId: req.requestId,
        actor: extractAuditActor(req),
      });
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

// GET /v1/kbs/:kbId/documents — List documents in an authorized Knowledge Base
router.get(
  '/kbs/:kbId/documents',
  requireApiKeyScope('documents:read'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      const payload = await listKbDocuments({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        statusFilter,
        search,
        limit: req.query.limit,
        offset: req.query.offset,
        includeInternalFileUrl: false,
      });
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

function normalizeProfilesArray(rawProfiles) {
  if (rawProfiles === undefined || rawProfiles === null) return undefined;
  if (!Array.isArray(rawProfiles) || rawProfiles.length > 16) {
    throw createHttpError(400, 'profiles must be an array of up to 16 profile slugs or UUIDs.', 'INVALID_PROFILES');
  }
  const cleaned = [];
  for (const item of rawProfiles) {
    if (typeof item !== 'string' || !item.trim()) {
      throw createHttpError(400, 'profiles items must be non-empty strings.', 'INVALID_PROFILES');
    }
    cleaned.push(item.trim().slice(0, 64));
  }
  return cleaned;
}

// Sub-KB Content Profiles (/v1/kbs/:kbId/profiles)
router.get(
  '/kbs/:kbId/profiles',
  requireApiKeyScope('documents:read'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const out = await listKbProfiles(req.workspaceId, req.params.kbId);
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/kbs/:kbId/profiles',
  requireApiKeyScope('documents:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const out = await createKbProfile({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        payload: req.body,
        actor: extractAuditActor(req),
      });
      return res.status(201).json(out);
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/kbs/:kbId/profiles/:profileId',
  requireApiKeyScope('documents:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const out = await updateKbProfile({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        profileId: req.params.profileId,
        payload: req.body,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/kbs/:kbId/profiles/:profileId',
  requireApiKeyScope('documents:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const out = await deleteKbProfile({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        profileId: req.params.profileId,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

// POST /v1/kbs/:kbId/documents — Upload document(s), SHA-256 dedupe, enqueue ingestion_jobs
router.post(
  '/kbs/:kbId/documents',
  requireApiKeyScope('documents:write'),
  requireApiKeyKbAccess('kbId'),
  documentUploadMiddleware,
  async (req, res, next) => {
    const uploadedFiles = [
      ...((req.files && req.files.file) || []),
      ...((req.files && req.files.files) || []),
    ];

    try {
      const replaceDuplicates =
        String(req.query.replace || req.body?.replace || '').toLowerCase() === 'true' ||
        req.query.replace === '1';

      const profileRef =
        req.body?.profile || req.body?.profile_id || req.query?.profile || null;

      const { kb, results } = await ingestUploadedDocuments({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        uploadedBy: null,
        uploadedFiles,
        replaceDuplicates,
        rawMetadata: req.body?.metadata,
        profileRef,
        includeInternalFileUrl: false,
      });

      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'document.uploaded',
        resourceType: 'document',
        resourceId: results.length === 1 ? results[0]?.id || results[0]?.document_id || kb.id : kb.id,
        summary: `Uploaded ${results.length} document(s) via /v1 API into ${kb.name}`,
        diffMetadata: {
          kb_id: kb.id,
          filenames: results.map((r) => r.filename),
        },
      });
      trackExternalEndUser(req, 'Document Upload', kb.id);

      if (uploadedFiles.length === 1 && !(req.files && req.files.files && !req.files.file)) {
        const single = results[0];
        return res.status(single.deduplicated ? 200 : 202).json(single);
      }

      const allDeduped = results.every((r) => r.deduplicated);
      return res.status(allDeduped ? 200 : 202).json({
        kb_id: kb.id,
        documents: results,
        summary: {
          total: results.length,
          queued: results.filter((r) => !r.deduplicated).length,
          deduplicated: results.filter((r) => r.deduplicated).length,
        },
      });
    } catch (err) {
      return next(err);
    } finally {
      await unlinkTempFiles(uploadedFiles);
    }
  }
);

// GET /v1/kbs/:kbId/documents/:documentId — Poll document ingestion status & warnings
router.get(
  '/kbs/:kbId/documents/:documentId',
  requireApiKeyScope('documents:read'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const doc = await getKbDocument({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        docId: req.params.documentId,
        includeInternalFileUrl: false,
      });

      return res.json({
        document_id: doc.id,
        kb_id: doc.kb_id,
        filename: doc.filename,
        status: doc.status,
        progress: doc.progress,
        chunk_count: doc.chunk_count,
        token_count: doc.token_count,
        detected_language: doc.detected_language,
        quality_metrics: doc.quality_metrics,
        error_message: doc.error_message,
        metadata: doc.metadata,
        warnings: doc.warnings,
        created_at: doc.created_at,
        updated_at: doc.updated_at,
        document: doc,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// GET /v1/kbs/:kbId/documents/:documentId/chunks — Paginated chunk inspection
router.get(
  '/kbs/:kbId/documents/:documentId/chunks',
  requireApiKeyScope('documents:read'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const payload = await listDocumentChunks({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        docId: req.params.documentId,
        page: req.query.page,
        limit: req.query.limit,
        search: req.query.search,
        chunkRole: req.query.chunk_role,
      });
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

// PATCH /v1/kbs/:kbId/documents/:documentId/metadata — Zero-re-embedding metadata update
router.patch(
  '/kbs/:kbId/documents/:documentId/metadata',
  requireApiKeyScope('documents:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const out = await updateDocumentMetadata({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        docId: req.params.documentId,
        patch: req.body,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

// POST /v1/kbs/:kbId/documents/bulk — Bulk retry, delete, archive, activate, or tag documents
router.post(
  '/kbs/:kbId/documents/bulk',
  requireApiKeyScope('documents:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const body = isPlainObject(req.body) ? req.body : {};
      const out = await bulkDocumentAction({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        documentIds: body.document_ids,
        action: body.action,
        tags: body.tags,
        actor: extractAuditActor(req),
      });
      return res.json(out);
    } catch (err) {
      return next(err);
    }
  }
);

// DELETE /v1/kbs/:kbId/documents/:documentId — Remove private storage blob and DB row
router.delete(
  '/kbs/:kbId/documents/:documentId',
  requireApiKeyScope('documents:write'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    try {
      const result = await deleteKbDocument({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        docId: req.params.documentId,
      });
      await recordWorkspaceAuditEvent({
        workspaceId: req.workspaceId,
        ...extractAuditActor(req),
        action: 'document.deleted',
        resourceType: 'document',
        resourceId: result.id,
        summary: `Deleted document ${result.id} via /v1 API`,
        diffMetadata: { kb_id: req.params.kbId, document_id: result.id },
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

// POST /v1/kbs/:kbId/retrieve — Managed Retrieval-Only API
router.post(
  '/kbs/:kbId/retrieve',
  requireApiKeyScope('retrieve'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    res.on('close', onClose);

    try {
      const body = isPlainObject(req.body) ? req.body : {};
      const kbId = String(req.params.kbId || '').trim();
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query) {
        return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
      }
      const validatedFilter = validateMetadataFilterDsl(body.metadata_filter);
      const validatedAcl = validateAclGroups(body.acl_groups);
      const validatedProfiles = normalizeProfilesArray(body.profiles);

      await assertKbInWorkspace(req.workspaceId, kbId);

      const forwardBody = {
        workspace_id: req.workspaceId,
        kb_id: kbId,
        api_key_id: req.apiKey.id,
        query,
        metadata_filter: validatedFilter,
        acl_groups: validatedAcl,
        ...(validatedProfiles !== undefined ? { profiles: validatedProfiles } : {}),
        bypass_cache: Boolean(body.bypass_cache),
      };
      if (body.top_k !== undefined) forwardBody.top_k = body.top_k;
      if (body.min_similarity !== undefined) forwardBody.min_similarity = body.min_similarity;
      if (body.vector_weight !== undefined) forwardBody.vector_weight = body.vector_weight;
      if (body.fts_weight !== undefined) forwardBody.fts_weight = body.fts_weight;
      if (body.rrf_k !== undefined) forwardBody.rrf_k = body.rrf_k;
      if (body.lexical_query_mode !== undefined) {
        forwardBody.lexical_query_mode = body.lexical_query_mode;
      }
      if (body.reranker !== undefined) forwardBody.reranker = body.reranker;

      const retrieveHeaders = {
        'Content-Type': 'application/json',
        'x-workspace-id': req.workspaceId,
        'x-kb-id': kbId,
        'x-api-key-id': req.apiKey.id,
      };
      attachEndUserHeaders(req, retrieveHeaders);
      trackExternalEndUser(req, 'Retrieval Query', kbId);

      const upstream = await ragFetch('/retrieve', {
        method: 'POST',
        headers: retrieveHeaders,
        body: JSON.stringify(forwardBody),
        signal: controller.signal,
        timeoutMs: 30000,
        requestId: req.requestId,
      });

      if (!upstream.ok) {
        return await forwardUpstreamError(upstream, res);
      }

      const data = await upstream.json();
      return res.json(data);
    } catch (err) {
      if (err?.name === 'AbortError' || res.writableEnded) {
        return;
      }
      if (err?.status) return next(err);
      console.error('[v1 Retrieve Error]:', err.message);
      return res.status(503).json({
        error: 'The VectraForge RAG engine is currently unavailable. Please try again shortly.',
        code: 'RAG_SERVICE_UNAVAILABLE',
      });
    } finally {
      res.off('close', onClose);
    }
  }
);

function normalizeUserContext(raw) {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw createHttpError(400, 'user_context must be a string.', 'INVALID_USER_CONTEXT');
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (trimmed.length > 1500) {
    throw createHttpError(400, 'user_context cannot exceed 1500 characters.', 'INVALID_USER_CONTEXT');
  }
  return trimmed;
}

function decodeHeaderText(raw) {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

function attachEndUserHeaders(req, headers) {
  const endUserId = typeof req.headers['x-end-user-id'] === 'string' ? req.headers['x-end-user-id'].trim() : '';
  const userName = typeof req.headers['x-user-name'] === 'string' ? req.headers['x-user-name'].trim() : '';
  const userEmail = typeof req.headers['x-user-email'] === 'string' ? req.headers['x-user-email'].trim() : '';
  if (endUserId) headers['x-user-id'] = endUserId.slice(0, 128);
  if (userName) headers['x-user-name'] = userName.slice(0, 256);
  if (userEmail) headers['x-user-email'] = userEmail.slice(0, 256);
}

function trackExternalEndUser(req, activity, kbId = null) {
  const endUserId = typeof req.headers['x-end-user-id'] === 'string' ? req.headers['x-end-user-id'].trim() : '';
  const userName = decodeHeaderText(req.headers['x-user-name']);
  const userEmail = typeof req.headers['x-user-email'] === 'string' ? req.headers['x-user-email'].trim() : '';
  if (!endUserId && !userName && !userEmail) return;
  try {
    PresenceService.touchExternalUser({
      workspaceId: req.workspaceId,
      apiKeyId: req.apiKey?.id || null,
      endUserId,
      fullName: userName,
      email: userEmail,
      activity,
      kbId,
    });
  } catch {
    // External presence tracking is best-effort
  }
}

// POST /v1/kbs/:kbId/chat — Managed End-to-End RAG Chat (SSE default or JSON stream:false)
router.post(
  '/kbs/:kbId/chat',
  requireApiKeyScope('chat'),
  requireApiKeyKbAccess('kbId'),
  async (req, res, next) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    res.on('close', onClose);

    try {
      const body = isPlainObject(req.body) ? req.body : {};
      const kbId = String(req.params.kbId || '').trim();
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      const llmConnectionId =
        typeof body.llm_connection_id === 'string' && body.llm_connection_id.trim()
          ? body.llm_connection_id.trim()
          : null;

      if (!query) {
        return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
      }
      const validatedFilter = validateMetadataFilterDsl(body.metadata_filter);
      const validatedAcl = validateAclGroups(body.acl_groups);
      const validatedProfiles = normalizeProfilesArray(body.profiles);
      const userContext = normalizeUserContext(body.user_context);
      if (body.history !== undefined && !Array.isArray(body.history)) {
        return res.status(400).json({
          error: 'history must be an array of { role, content } turns.',
          code: 'INVALID_HISTORY',
        });
      }

      await Promise.all([
        assertKbInWorkspace(req.workspaceId, kbId),
        assertOptionalChatConnection(req.workspaceId, llmConnectionId),
      ]);

      const scopedSessionId = await ensureScopedApiSession({
        workspaceId: req.workspaceId,
        kbId,
        sessionId: body.session_id,
        llmConnectionId,
        queryPreview: query,
      });

      const wantsStream = body.stream !== false;
      const includeCitations = body.include_citations !== false;

      const forwardHeaders = {
        'Content-Type': 'application/json',
        'x-workspace-id': req.workspaceId,
        'x-kb-id': kbId,
        'x-api-key-id': req.apiKey.id,
        'x-cancel-on-disconnect': 'true',
      };
      if (llmConnectionId) {
        forwardHeaders['x-llm-connection-id'] = llmConnectionId;
      }
      attachEndUserHeaders(req, forwardHeaders);
      trackExternalEndUser(req, 'Chat Query', kbId);

      const forwardBody = {
        workspace_id: req.workspaceId,
        kb_id: kbId,
        api_key_id: req.apiKey.id,
        query,
        session_id: scopedSessionId,
        llm_connection_id: llmConnectionId,
        stream: wantsStream,
        include_citations: includeCitations,
        metadata_filter: validatedFilter,
        acl_groups: validatedAcl,
        ...(validatedProfiles !== undefined ? { profiles: validatedProfiles } : {}),
        bypass_cache: Boolean(body.bypass_cache),
        history: Array.isArray(body.history) ? body.history : [],
        ...(userContext ? { user_context: userContext } : {}),
      };

      const upstream = await ragFetch('/chat', {
        method: 'POST',
        headers: forwardHeaders,
        body: JSON.stringify(forwardBody),
        signal: controller.signal,
        timeoutMs: 300000,
        requestId: req.requestId,
      });

      if (!upstream.ok) {
        return await forwardUpstreamError(upstream, res);
      }

      const contentType = upstream.headers.get('content-type') || '';
      if (wantsStream && contentType.includes('text/event-stream')) {
        await pipeSseResponse(upstream, req, res);
        return;
      }

      const data = await upstream.json();
      return res.status(upstream.status).json(data);
    } catch (err) {
      if (err?.name === 'AbortError' || res.writableEnded) {
        return;
      }
      if (err?.status) return next(err);
      console.error('[v1 Chat Error]:', err.message);
      if (!res.headersSent) {
        return res.status(503).json({
          error: 'The VectraForge RAG engine is currently unavailable. Please try again shortly.',
          code: 'RAG_SERVICE_UNAVAILABLE',
        });
      }
      if (!res.writableEnded) {
        res.end();
      }
    } finally {
      res.off('close', onClose);
    }
  }
);

export function assertApiKeyAllowsEveryKb(apiKey, kbIds) {
  const allowed = apiKey?.allowed_kb_ids;
  if (!Array.isArray(allowed)) return;
  for (const id of kbIds) {
    if (!allowed.includes(id)) {
      throw createHttpError(
        403,
        `This API key is not authorized to access Knowledge Base '${id}'.`,
        'KB_ACCESS_DENIED'
      );
    }
  }
}

function validateKbFiltersMap(rawKbFilters, allowedKbIds) {
  if (rawKbFilters === undefined || rawKbFilters === null) return null;
  if (!isPlainObject(rawKbFilters)) {
    throw createHttpError(400, 'kb_filters must be a JSON object keyed by kb_id.', 'INVALID_METADATA_FILTER');
  }
  const allowedSet = new Set(allowedKbIds);
  const out = {};
  for (const [kbId, expr] of Object.entries(rawKbFilters)) {
    if (!allowedSet.has(kbId)) {
      throw createHttpError(400, `kb_filters key '${kbId}' must be listed in kb_ids.`, 'INVALID_METADATA_FILTER');
    }
    const validated = validateMetadataFilterDsl(expr);
    if (validated) out[kbId] = validated;
  }
  return Object.keys(out).length > 0 ? out : null;
}

// POST /v1/retrieve — Single or Federated Multi-KB Retrieval
router.post('/retrieve', requireApiKeyScope('retrieve'), async (req, res, next) => {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClose);

  try {
    const body = isPlainObject(req.body) ? req.body : {};
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    if (!query) {
      return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
    }
    const targetKbIds = resolveTargetKbIds(body);
    assertApiKeyAllowsEveryKb(req.apiKey, targetKbIds);

    const validatedFilter = validateMetadataFilterDsl(body.metadata_filter);
    const validatedKbFilters = validateKbFiltersMap(body.kb_filters, targetKbIds);
    const validatedAcl = validateAclGroups(body.acl_groups);
    const validatedProfiles = normalizeProfilesArray(body.profiles);

    await assertKbsInWorkspace(req.workspaceId, targetKbIds);

    const isMulti = targetKbIds.length > 1;
    const forwardBody = isMulti
      ? {
          workspace_id: req.workspaceId,
          kb_ids: targetKbIds,
          query,
          top_k: body.top_k ?? undefined,
          metadata_filter: validatedFilter,
          ...(validatedKbFilters ? { kb_filters: validatedKbFilters } : {}),
          acl_groups: validatedAcl,
          bypass_cache: Boolean(body.bypass_cache),
        }
      : {
          workspace_id: req.workspaceId,
          kb_id: targetKbIds[0],
          api_key_id: req.apiKey.id,
          query,
          top_k: body.top_k ?? undefined,
          min_similarity: body.min_similarity ?? undefined,
          vector_weight: body.vector_weight ?? undefined,
          fts_weight: body.fts_weight ?? undefined,
          rrf_k: body.rrf_k ?? undefined,
          lexical_query_mode: body.lexical_query_mode ?? undefined,
          reranker: body.reranker ?? undefined,
          metadata_filter: validatedFilter,
          acl_groups: validatedAcl,
          ...(validatedProfiles !== undefined ? { profiles: validatedProfiles } : {}),
          bypass_cache: Boolean(body.bypass_cache),
        };

    const forwardHeaders = {
      'Content-Type': 'application/json',
      'x-workspace-id': req.workspaceId,
      'x-kb-id': targetKbIds[0],
      'x-api-key-id': req.apiKey.id,
    };
    attachEndUserHeaders(req, forwardHeaders);
    trackExternalEndUser(req, 'Retrieval Query', targetKbIds[0]);

    const upstream = await ragFetch(isMulti ? '/retrieve/multi' : '/retrieve', {
      method: 'POST',
      headers: forwardHeaders,
      body: JSON.stringify(forwardBody),
      signal: controller.signal,
      timeoutMs: 30000,
      requestId: req.requestId,
    });

    if (!upstream.ok) {
      return await forwardUpstreamError(upstream, res);
    }
    const data = await upstream.json();
    return res.json(data);
  } catch (err) {
    if (err?.name === 'AbortError' || res.writableEnded) return;
    if (err?.status) return next(err);
    console.error('[v1 Federated Retrieve Error]:', err.message);
    return res.status(503).json({
      error: 'The VectraForge RAG engine is currently unavailable. Please try again shortly.',
      code: 'RAG_SERVICE_UNAVAILABLE',
    });
  } finally {
    res.off('close', onClose);
  }
});

// POST /v1/chat — Single or Federated Multi-KB Chat (SSE default or JSON stream:false)
router.post('/chat', requireApiKeyScope('chat'), async (req, res, next) => {
  const controller = new AbortController();
  const onClose = () => {
    if (!res.writableEnded) controller.abort();
  };
  res.on('close', onClose);

  try {
    const body = isPlainObject(req.body) ? req.body : {};
    const query = typeof body.query === 'string' ? body.query.trim() : '';
    const llmConnectionId =
      typeof body.llm_connection_id === 'string' && body.llm_connection_id.trim()
        ? body.llm_connection_id.trim()
        : null;
    if (!query) {
      return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
    }
    if (body.history !== undefined && !Array.isArray(body.history)) {
      return res.status(400).json({
        error: 'history must be an array of { role, content } turns.',
        code: 'INVALID_HISTORY',
      });
    }

    const targetKbIds = resolveTargetKbIds(body);
    assertApiKeyAllowsEveryKb(req.apiKey, targetKbIds);

    const validatedFilter = validateMetadataFilterDsl(body.metadata_filter);
    const validatedKbFilters = validateKbFiltersMap(body.kb_filters, targetKbIds);
    const validatedAcl = validateAclGroups(body.acl_groups);
    const validatedProfiles = normalizeProfilesArray(body.profiles);
    const userContext = normalizeUserContext(body.user_context);

    await Promise.all([
      assertKbsInWorkspace(req.workspaceId, targetKbIds),
      assertOptionalChatConnection(req.workspaceId, llmConnectionId),
    ]);

    const leadKbId = targetKbIds[0];
    const scopedSessionId = await ensureScopedApiSession({
      workspaceId: req.workspaceId,
      kbId: leadKbId,
      sessionId: body.session_id,
      llmConnectionId,
      queryPreview: query,
    });

    const isMulti = targetKbIds.length > 1;
    const wantsStream = body.stream !== false;
    const includeCitations = body.include_citations !== false;

    const forwardHeaders = {
      'Content-Type': 'application/json',
      'x-workspace-id': req.workspaceId,
      'x-kb-id': leadKbId,
      'x-api-key-id': req.apiKey.id,
      'x-cancel-on-disconnect': 'true',
    };
    if (llmConnectionId) forwardHeaders['x-llm-connection-id'] = llmConnectionId;
    attachEndUserHeaders(req, forwardHeaders);
    trackExternalEndUser(req, 'Chat Query', leadKbId);

    const forwardBody = {
      workspace_id: req.workspaceId,
      ...(isMulti ? { kb_ids: targetKbIds } : { kb_id: leadKbId }),
      api_key_id: req.apiKey.id,
      query,
      session_id: scopedSessionId,
      llm_connection_id: llmConnectionId,
      stream: wantsStream,
      include_citations: includeCitations,
      metadata_filter: validatedFilter,
      ...(isMulti && validatedKbFilters ? { kb_filters: validatedKbFilters } : {}),
      acl_groups: validatedAcl,
      ...(!isMulti && validatedProfiles !== undefined ? { profiles: validatedProfiles } : {}),
      bypass_cache: Boolean(body.bypass_cache),
      history: Array.isArray(body.history) ? body.history : [],
      ...(userContext ? { user_context: userContext } : {}),
    };

    const upstream = await ragFetch(isMulti ? '/chat/multi' : '/chat', {
      method: 'POST',
      headers: forwardHeaders,
      body: JSON.stringify(forwardBody),
      signal: controller.signal,
      timeoutMs: 300000,
      requestId: req.requestId,
    });

    if (!upstream.ok) {
      return await forwardUpstreamError(upstream, res);
    }

    const contentType = upstream.headers.get('content-type') || '';
    if (wantsStream && contentType.includes('text/event-stream')) {
      await pipeSseResponse(upstream, req, res);
      return;
    }

    const data = await upstream.json();
    return res.status(upstream.status).json(data);
  } catch (err) {
    if (err?.name === 'AbortError' || res.writableEnded) return;
    if (err?.status) return next(err);
    console.error('[v1 Federated Chat Error]:', err.message);
    if (!res.headersSent) {
      return res.status(503).json({
        error: 'The VectraForge RAG engine is currently unavailable. Please try again shortly.',
        code: 'RAG_SERVICE_UNAVAILABLE',
      });
    }
    if (!res.writableEnded) res.end();
  } finally {
    res.off('close', onClose);
  }
});

// Pipeline Jobs & Semantic Cache (/v1/jobs, /v1/cache)
router.get('/jobs/summary', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const payload = await getWorkspaceJobsSummary({
      workspaceId: req.workspaceId,
      requestId: req.requestId,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.get('/jobs', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const payload = await listWorkspaceJobs({
      workspaceId: req.workspaceId,
      status: req.query.status,
      jobType: req.query.job_type,
      kbId: req.query.kb_id,
      search: req.query.search,
      limit: req.query.limit,
      offset: req.query.offset,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.get('/jobs/:jobId', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const job = await getWorkspaceJob({
      workspaceId: req.workspaceId,
      jobId: req.params.jobId,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json({ job });
  } catch (err) {
    return next(err);
  }
});

router.post('/jobs/:jobId/cancel', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    await getWorkspaceJob({
      workspaceId: req.workspaceId,
      jobId: req.params.jobId,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    const payload = await cancelWorkspaceJob({
      workspaceId: req.workspaceId,
      jobId: req.params.jobId,
      requestId: req.requestId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.post('/jobs/:jobId/retry', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    await getWorkspaceJob({
      workspaceId: req.workspaceId,
      jobId: req.params.jobId,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    const payload = await retryWorkspaceJob({
      workspaceId: req.workspaceId,
      jobId: req.params.jobId,
      requestId: req.requestId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.get('/cache/summary', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const payload = await getWorkspaceCacheSummary(req.workspaceId, {
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.post('/cache/flush', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const kbId = req.body?.kb_id ? String(req.body.kb_id).trim() : null;
    if (Array.isArray(req.apiKey.allowed_kb_ids)) {
      if (!kbId) {
        return res.status(403).json({
          error: 'KB-restricted API keys must specify an authorized kb_id when flushing cache.',
          code: 'KB_ACCESS_DENIED',
        });
      }
      assertApiKeyAllowsEveryKb(req.apiKey, [kbId]);
    }
    const payload = await flushWorkspaceSemanticCache({
      workspaceId: req.workspaceId,
      kbId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// Query Traces (/v1/traces)
router.get('/traces', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const payload = await listWorkspaceTraces({
      workspaceId: req.workspaceId,
      filters: req.query,
      limit: req.query.limit,
      offset: req.query.offset,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.get('/traces/:traceId', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const payload = await getWorkspaceTraceDetail({
      workspaceId: req.workspaceId,
      traceId: req.params.traceId,
      currentUserId: null,
      allowedKbIds: req.apiKey.allowed_kb_ids,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// Webhooks (/v1/webhooks)
router.get('/webhooks', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const webhooks = await listWorkspaceWebhooks(req.workspaceId);
    return res.json({ webhooks });
  } catch (err) {
    return next(err);
  }
});

router.get('/webhooks/deliveries', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const payload = await listWebhookDeliveries({
      workspaceId: req.workspaceId,
      webhookId: req.query.webhook_id,
      status: req.query.status,
      limit: req.query.limit,
      offset: req.query.offset,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.post('/webhooks', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const payload = await createWorkspaceWebhook({
      workspaceId: req.workspaceId,
      userId: null,
      name: req.body?.name,
      targetUrl: req.body?.target_url,
      subscribedEvents: req.body?.subscribed_events,
      isEnabled: req.body?.is_enabled !== false,
      actor: extractAuditActor(req),
    });
    return res.status(201).json(payload);
  } catch (err) {
    return next(err);
  }
});

router.patch('/webhooks/:webhookId', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const payload = await updateWorkspaceWebhook({
      workspaceId: req.workspaceId,
      webhookId: req.params.webhookId,
      patch: req.body || {},
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.delete('/webhooks/:webhookId', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const payload = await deleteWorkspaceWebhook({
      workspaceId: req.workspaceId,
      webhookId: req.params.webhookId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.post('/webhooks/:webhookId/test', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const payload = await testWorkspaceWebhook({
      workspaceId: req.workspaceId,
      webhookId: req.params.webhookId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.post('/webhooks/deliveries/:deliveryId/retry', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const payload = await retryWebhookDelivery({
      workspaceId: req.workspaceId,
      deliveryId: req.params.deliveryId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// Alert Rules (/v1/alerts)
router.get('/alerts', requireApiKeyScope('ops:read'), async (req, res, next) => {
  try {
    const rules = await listWorkspaceAlertRules(req.workspaceId);
    return res.json({ rules });
  } catch (err) {
    return next(err);
  }
});

router.post('/alerts', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const rule = await createWorkspaceAlertRule({
      workspaceId: req.workspaceId,
      userId: null,
      name: req.body?.name,
      ruleType: req.body?.rule_type,
      channelType: req.body?.channel_type,
      webhookId: req.body?.webhook_id || null,
      channelTarget: req.body?.channel_target || '',
      thresholdConfig: req.body?.threshold_config || {},
      isEnabled: req.body?.is_enabled !== false,
      actor: extractAuditActor(req),
    });
    return res.status(201).json({ rule });
  } catch (err) {
    return next(err);
  }
});

router.patch('/alerts/:ruleId', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const rule = await updateWorkspaceAlertRule({
      workspaceId: req.workspaceId,
      ruleId: req.params.ruleId,
      patch: req.body || {},
      actor: extractAuditActor(req),
    });
    return res.json({ rule });
  } catch (err) {
    return next(err);
  }
});

router.delete('/alerts/:ruleId', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const payload = await deleteWorkspaceAlertRule({
      workspaceId: req.workspaceId,
      ruleId: req.params.ruleId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

router.post('/alerts/:ruleId/test', requireApiKeyScope('ops:write'), async (req, res, next) => {
  try {
    const payload = await testWorkspaceAlertRule({
      workspaceId: req.workspaceId,
      ruleId: req.params.ruleId,
      actor: extractAuditActor(req),
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

export default router;
