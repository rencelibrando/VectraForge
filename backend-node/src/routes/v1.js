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
import { isValidUuid } from '../middleware/workspaceAuth.js';
import { extractAuditActor, recordWorkspaceAuditEvent } from '../services/auditLogger.js';
import { dbPool } from '../services/db.js';
import {
  bulkDocumentAction,
  updateDocumentMetadata,
} from '../services/documentLifecycleService.js';
import {
  deleteKbDocument,
  documentUploadMiddleware,
  getKbDocument,
  ingestUploadedDocuments,
  listKbDocuments,
  unlinkTempFiles,
} from '../services/documentService.js';
import { listWorkspaceEmbeddingModels } from '../services/embeddingCatalog.js';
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

      const { kb, results } = await ingestUploadedDocuments({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        uploadedBy: null,
        uploadedFiles,
        replaceDuplicates,
        rawMetadata: req.body?.metadata,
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

      await assertKbInWorkspace(req.workspaceId, kbId);

      const forwardBody = {
        workspace_id: req.workspaceId,
        kb_id: kbId,
        api_key_id: req.apiKey.id,
        query,
        metadata_filter: validatedFilter,
        acl_groups: validatedAcl,
        bypass_cache: Boolean(body.bypass_cache),
      };
      if (body.top_k !== undefined) forwardBody.top_k = body.top_k;
      if (body.min_similarity !== undefined) forwardBody.min_similarity = body.min_similarity;
      if (body.vector_weight !== undefined) forwardBody.vector_weight = body.vector_weight;
      if (body.fts_weight !== undefined) forwardBody.fts_weight = body.fts_weight;
      if (body.rrf_k !== undefined) forwardBody.rrf_k = body.rrf_k;
      if (body.reranker !== undefined) forwardBody.reranker = body.reranker;

      const upstream = await ragFetch('/retrieve', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-workspace-id': req.workspaceId,
          'x-kb-id': kbId,
          'x-api-key-id': req.apiKey.id,
        },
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
        bypass_cache: Boolean(body.bypass_cache),
        history: Array.isArray(body.history) ? body.history : [],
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
    const validatedAcl = validateAclGroups(body.acl_groups);

    await assertKbsInWorkspace(req.workspaceId, targetKbIds);

    const isMulti = targetKbIds.length > 1;
    const forwardBody = isMulti
      ? {
          workspace_id: req.workspaceId,
          kb_ids: targetKbIds,
          query,
          top_k: body.top_k ?? undefined,
          metadata_filter: validatedFilter,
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
          reranker: body.reranker ?? undefined,
          metadata_filter: validatedFilter,
          acl_groups: validatedAcl,
          bypass_cache: Boolean(body.bypass_cache),
        };

    const upstream = await ragFetch(isMulti ? '/retrieve/multi' : '/retrieve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-workspace-id': req.workspaceId,
        'x-kb-id': targetKbIds[0],
        'x-api-key-id': req.apiKey.id,
      },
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
    const validatedAcl = validateAclGroups(body.acl_groups);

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
      acl_groups: validatedAcl,
      bypass_cache: Boolean(body.bypass_cache),
      history: Array.isArray(body.history) ? body.history : [],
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

export default router;
