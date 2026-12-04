/**
 * KB-scoped document routes (/api/kbs/:kbId/documents) and authenticated private
 * document preview router (/api/documents).
 */

import express from 'express';
import path from 'path';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import {
  ALLOWED_EXTENSIONS,
  DOCUMENTS_BUCKET,
  EXTENSION_MIME_MAP,
  MAX_BATCH_FILES,
  deleteKbDocument,
  documentUploadMiddleware,
  ensurePrivateDocumentsBucket,
  getKbDocument,
  ingestUploadedDocuments,
  listKbDocuments,
  loadScopedKb,
  supabaseStorage,
  unlinkTempFiles,
} from '../services/documentService.js';
import { signPreviewToken, verifyPreviewToken } from '../utils/previewToken.js';

export { ALLOWED_EXTENSIONS, MAX_BATCH_FILES };

ensurePrivateDocumentsBucket();

async function hasWorkspaceAccess(workspaceId, userId) {
  if (!workspaceId || !userId) return false;
  const { rowCount } = await dbPool.query(
    `SELECT 1 FROM public.workspace_members
      WHERE workspace_id = $1::uuid AND user_id = $2::uuid
      LIMIT 1`,
    [workspaceId, userId]
  );
  return rowCount > 0;
}

/**
 * Stream a private document file via Bearer JWT or 60s HMAC preview_token.
 */
async function handleDocumentFileStream(req, res, { expectedKbId = null } = {}) {
  try {
    const docId = String(req.params.docId || req.params.id || '').trim();
    if (!docId || !isValidUuid(docId)) {
      return res.status(400).json({ error: 'Invalid document ID.', code: 'BAD_REQUEST' });
    }
    if (expectedKbId && !isValidUuid(expectedKbId)) {
      return res.status(400).json({ error: 'Invalid knowledge base ID.', code: 'INVALID_KB_ID' });
    }

    const authHeader = req.headers.authorization;
    const bearerToken =
      authHeader && authHeader.startsWith('Bearer ')
        ? authHeader.substring(7).trim()
        : null;
    const previewToken = req.query.preview_token
      ? String(req.query.preview_token).trim()
      : null;

    if (!bearerToken && !previewToken) {
      return res.status(401).json({
        error: 'Authentication required to access document files.',
        code: 'UNAUTHORIZED',
      });
    }

    let actorUserId = null;
    let actorWorkspaceId = req.headers['x-workspace-id']
      ? String(req.headers['x-workspace-id']).trim()
      : null;

    if (bearerToken) {
      const { data: authData, error: authErr } = await supabaseStorage.auth.getUser(bearerToken);
      if (authErr || !authData?.user?.id) {
        return res.status(401).json({
          error: 'Invalid or expired authentication token.',
          code: 'INVALID_TOKEN',
        });
      }
      actorUserId = authData.user.id;
    } else if (previewToken) {
      const verified = verifyPreviewToken(previewToken, docId);
      if (!verified.valid) {
        return res.status(401).json({
          error: 'Invalid or expired preview token.',
          code: verified.reason || 'INVALID_PREVIEW_TOKEN',
        });
      }
      actorUserId = verified.payload.userId;
      if (verified.payload.workspaceId) {
        actorWorkspaceId = verified.payload.workspaceId;
      }
    }

    const params = [docId];
    let sql = `SELECT id, workspace_id, kb_id, filename, mime_type, storage_path
                 FROM public.kb_documents
                WHERE id = $1::uuid`;
    if (expectedKbId) {
      params.push(expectedKbId);
      sql += ' AND kb_id = $2::uuid';
    }
    sql += ' LIMIT 1';

    const { rows } = await dbPool.query(sql, params);
    if (rows.length === 0) {
      return res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
    }
    const doc = rows[0];

    let authorized = await hasWorkspaceAccess(doc.workspace_id, actorUserId);
    if (authorized && actorWorkspaceId && String(doc.workspace_id) !== String(actorWorkspaceId)) {
      authorized = false;
    }
    if (!authorized) {
      return res.status(403).json({
        error: 'Access forbidden: you do not have permission to access this document.',
        code: 'FORBIDDEN',
      });
    }

    const { data: fileBlob, error: downloadError } = await supabaseStorage.storage
      .from(DOCUMENTS_BUCKET)
      .download(doc.storage_path);

    if (downloadError || !fileBlob) {
      return res.status(404).json({
        error: 'File content could not be retrieved from private storage.',
        code: 'FILE_NOT_FOUND',
      });
    }

    const buffer = Buffer.from(await fileBlob.arrayBuffer());
    const ext = path.extname(doc.filename || '').toLowerCase();
    const resolvedMime =
      EXTENSION_MIME_MAP[ext] || doc.mime_type || fileBlob.type || 'application/octet-stream';

    const isDownload = req.query.download === '1' || req.query.download === 'true';
    const disposition = isDownload ? 'attachment' : 'inline';

    res.setHeader('Content-Type', resolvedMime);
    res.setHeader(
      'Content-Disposition',
      `${disposition}; filename="${encodeURIComponent(doc.filename || 'document')}"`
    );
    res.setHeader('Content-Length', buffer.length);
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Accept-Ranges', 'bytes');
    return res.send(buffer);
  } catch (err) {
    console.error('[Document File Stream] Error:', err);
    return res.status(500).json({
      error: 'Internal server error while retrieving document.',
      code: 'INTERNAL_SERVER_ERROR',
    });
  }
}

// KB-scoped documents router (must use mergeParams: true under /api/kbs/:kbId/documents)
const router = express.Router({ mergeParams: true });

// GET /api/kbs/:kbId/documents — List documents in KB
router.get('/', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
    const payload = await listKbDocuments({
      workspaceId: req.workspaceId,
      kbId: req.params.kbId,
      statusFilter,
      search,
      includeInternalFileUrl: true,
    });
    return res.json(payload);
  } catch (err) {
    return next(err);
  }
});

// POST /api/kbs/:kbId/documents (and /upload alias) — Disk-stream upload, SHA-256 dedupe, enqueue
router.post(
  ['/', '/upload'],
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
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
        uploadedBy: req.user.id,
        uploadedFiles,
        replaceDuplicates,
        rawMetadata: req.body?.metadata,
        includeInternalFileUrl: true,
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

// GET /api/kbs/:kbId/documents/:docId — Fetch single document status & metadata
router.get('/:docId', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const document = await getKbDocument({
      workspaceId: req.workspaceId,
      kbId: req.params.kbId,
      docId: req.params.docId,
      includeInternalFileUrl: true,
    });
    return res.json({ document });
  } catch (err) {
    return next(err);
  }
});

// GET /api/kbs/:kbId/documents/:docId/chunks — Paginated Chunk Inspector
router.get('/:docId/chunks', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const kb = await loadScopedKb(req.workspaceId, req.params.kbId);
    const docId = String(req.params.docId || '').trim();
    if (!isValidUuid(docId)) {
      return res.status(400).json({ error: 'Invalid document ID.', code: 'INVALID_DOC_ID' });
    }

    const docCheck = await dbPool.query(
      `SELECT id, filename, status, chunk_count, token_count
         FROM public.kb_documents
        WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
        LIMIT 1`,
      [docId, kb.id, req.workspaceId]
    );
    if (docCheck.rows.length === 0) {
      return res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
    }

    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(String(req.query.limit || '25'), 10) || 25));
    const offset = (page - 1) * limit;
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const params = [req.workspaceId, kb.id, docId, kb.active_index_version];
    let where =
      'workspace_id = $1::uuid AND kb_id = $2::uuid AND document_id = $3::uuid AND index_version = $4::int';
    if (search) {
      params.push(`%${search}%`);
      where += ` AND content ILIKE $${params.length}`;
    }

    const [countRes, chunksRes] = await Promise.all([
      dbPool.query(`SELECT COUNT(*)::int AS total FROM public.document_chunks WHERE ${where}`, params),
      dbPool.query(
        `SELECT
           chunk_id,
           workspace_id,
           kb_id,
           document_id,
           index_version,
           chunk_index,
           content,
           token_count,
           metadata,
           embedding_model_id,
           embedding_dim,
           created_at
         FROM public.document_chunks
         WHERE ${where}
         ORDER BY chunk_index ASC
         LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, limit, offset]
      ),
    ]);

    return res.json({
      document: docCheck.rows[0],
      active_index_version: kb.active_index_version,
      page,
      limit,
      total: Number(countRes.rows[0]?.total || 0),
      chunks: chunksRes.rows,
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/kbs/:kbId/documents/:docId/preview-token — Issue 60s HMAC preview token
router.post(
  '/:docId/preview-token',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const kb = await loadScopedKb(req.workspaceId, req.params.kbId);
      const docId = String(req.params.docId || '').trim();
      if (!isValidUuid(docId)) {
        return res.status(400).json({ error: 'Invalid document ID.', code: 'INVALID_DOC_ID' });
      }

      const { rows } = await dbPool.query(
        `SELECT id FROM public.kb_documents
          WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
          LIMIT 1`,
        [docId, kb.id, req.workspaceId]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
      }

      const previewToken = signPreviewToken({
        docId,
        userId: req.user.id,
        workspaceId: req.workspaceId,
        ttlSeconds: 60,
      });

      return res.json({
        preview_token: previewToken,
        expires_in: 60,
        url: `/api/kbs/${encodeURIComponent(kb.id)}/documents/${encodeURIComponent(docId)}/file?preview_token=${encodeURIComponent(previewToken)}`,
      });
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/kbs/:kbId/documents/:docId/file (and /preview) — Authenticated private file stream
router.get(['/:docId/file', '/:docId/preview'], async (req, res) => {
  return handleDocumentFileStream(req, res, { expectedKbId: String(req.params.kbId || '').trim() });
});

// DELETE /api/kbs/:kbId/documents/:docId — Purge Storage blob before DB delete
router.delete(
  '/:docId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const result = await deleteKbDocument({
        workspaceId: req.workspaceId,
        kbId: req.params.kbId,
        docId: req.params.docId,
      });
      return res.json({ deleted: result.deleted, id: result.id });
    } catch (err) {
      return next(err);
    }
  }
);

// Minimal Authenticated Preview Router mounted at /api/documents
export const documentPreviewRouter = express.Router();

documentPreviewRouter.post(
  '/:docId/preview-token',
  requireAuth,
  async (req, res, next) => {
    try {
      const docId = String(req.params.docId || '').trim();
      if (!isValidUuid(docId)) {
        return res.status(400).json({ error: 'Invalid document ID.', code: 'BAD_REQUEST' });
      }

      const { rows } = await dbPool.query(
        `SELECT d.id, d.workspace_id
           FROM public.kb_documents d
           JOIN public.workspace_members wm
             ON wm.workspace_id = d.workspace_id
            AND wm.user_id = $2::uuid
          WHERE d.id = $1::uuid
          LIMIT 1`,
        [docId, req.user.id]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
      }

      const previewToken = signPreviewToken({
        docId,
        userId: req.user.id,
        workspaceId: rows[0].workspace_id,
        ttlSeconds: 60,
      });

      return res.json({
        preview_token: previewToken,
        expires_in: 60,
        url: `/api/documents/${encodeURIComponent(docId)}/file?preview_token=${encodeURIComponent(previewToken)}`,
      });
    } catch (err) {
      return next(err);
    }
  }
);

documentPreviewRouter.get(['/:docId/file', '/:docId/preview'], async (req, res) => {
  return handleDocumentFileStream(req, res);
});

export default router;
