import express from 'express';
import multer from 'multer';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import dotenv from 'dotenv';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import {
  getSupabaseStorageAdmin,
  removeStorageBlobs,
} from '../services/workspaceCleanup.js';
import { signPreviewToken, verifyPreviewToken } from '../utils/previewToken.js';
import { ragFetch } from '../utils/ragClient.js';

dotenv.config({ quiet: true });

const DOCUMENTS_BUCKET = 'documents';
const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB
const parsedBatchLimit = Number.parseInt(process.env.MAX_UPLOAD_FILES_PER_REQUEST || '250', 10);
export const MAX_BATCH_FILES =
  Number.isInteger(parsedBatchLimit) && parsedBatchLimit > 0 ? parsedBatchLimit : 250;
const TEMP_UPLOAD_DIR = path.join(os.tmpdir(), 'vectraforge-uploads');

fs.mkdirSync(TEMP_UPLOAD_DIR, { recursive: true });

const supabaseStorage = getSupabaseStorageAdmin();

// Ensure 'documents' bucket exists, is strictly PRIVATE (public: false), and enforces 50MB limit
const ensurePrivateDocumentsBucket = async () => {
  try {
    const { data: bucket, error } = await supabaseStorage.storage.getBucket(DOCUMENTS_BUCKET);
    if (error && (error.status === 404 || error.message?.toLowerCase().includes('not found'))) {
      const { error: createError } = await supabaseStorage.storage.createBucket(DOCUMENTS_BUCKET, {
        public: false,
        fileSizeLimit: MAX_FILE_SIZE_BYTES,
      });
      if (createError) {
        console.warn("Could not create private 'documents' bucket:", createError.message);
      }
    } else if (
      bucket &&
      (bucket.public !== false || bucket.file_size_limit !== MAX_FILE_SIZE_BYTES)
    ) {
      const { error: updateError } = await supabaseStorage.storage.updateBucket(DOCUMENTS_BUCKET, {
        public: false,
        fileSizeLimit: MAX_FILE_SIZE_BYTES,
      });
      if (updateError) {
        console.warn("Could not enforce private 'documents' bucket policy:", updateError.message);
      }
    }
  } catch (err) {
    console.warn("Error checking/updating 'documents' bucket:", err.message);
  }
};
ensurePrivateDocumentsBucket();

export const ALLOWED_EXTENSIONS = new Set([
  '.pdf',
  '.docx',
  '.txt',
  '.md',
  '.csv',
  '.xlsx',
  '.pptx',
  '.html',
  '.json',
  '.png',
  '.jpg',
  '.jpeg',
]);

const ALLOWED_MIME_TYPES = new Set([
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/plain',
  'text/markdown',
  'text/csv',
  'application/csv',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/html',
  'application/json',
  'image/png',
  'image/jpeg',
  'image/jpg',
]);

const EXTENSION_MIME_MAP = Object.freeze({
  '.pdf': 'application/pdf',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  '.html': 'text/html; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
});

const ACTIVE_DEDUPE_STATUSES = new Set([
  'queued',
  'extracting',
  'chunking',
  'embedding',
  'ready',
]);

// Disk-backed multer storage prevents heap OOM spikes on large multi-file batches
const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(TEMP_UPLOAD_DIR, { recursive: true }, (err) => cb(err, TEMP_UPLOAD_DIR));
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().slice(0, 16);
    cb(null, `${Date.now()}-${uuidv4()}${ext}`);
  },
});

const upload = multer({
  storage: diskStorage,
  limits: {
    fileSize: MAX_FILE_SIZE_BYTES,
    files: MAX_BATCH_FILES,
  },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase();
    if (ext === '.doc' || file.mimetype === 'application/msword') {
      const err = new Error(
        'Legacy .doc files are not supported in v1. Please save as .docx or .pdf.'
      );
      err.status = 400;
      err.code = 'UNSUPPORTED_DOC_FORMAT';
      return cb(err, false);
    }
    if (ALLOWED_EXTENSIONS.has(ext) || (ext === '' && ALLOWED_MIME_TYPES.has(file.mimetype))) {
      return cb(null, true);
    }
    const err = new Error(
      `Invalid file type '${ext || file.mimetype}'. Allowed: PDF, DOCX, TXT, MD, CSV, XLSX, PPTX, HTML, JSON, PNG, JPG, JPEG.`
    );
    err.status = 400;
    err.code = 'INVALID_FILE_TYPE';
    return cb(err, false);
  },
});

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

async function unlinkTempFiles(files) {
  for (const file of files || []) {
    if (file?.path) {
      try {
        await fs.promises.unlink(file.path);
      } catch {
        // Ignore already-removed temp files
      }
    }
  }
}

function parseOptionalMetadata(rawMetadata) {
  if (rawMetadata === undefined || rawMetadata === null || rawMetadata === '') {
    return {};
  }
  let parsed = rawMetadata;
  if (typeof rawMetadata === 'string') {
    if (rawMetadata.length > 16384) {
      const err = new Error('metadata JSON payload exceeds 16 KB limit.');
      err.status = 400;
      err.code = 'INVALID_METADATA';
      throw err;
    }
    try {
      parsed = JSON.parse(rawMetadata);
    } catch {
      const err = new Error('metadata field must be valid JSON.');
      err.status = 400;
      err.code = 'INVALID_METADATA';
      throw err;
    }
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('metadata must be a JSON object of key/value tags.');
    err.status = 400;
    err.code = 'INVALID_METADATA';
    throw err;
  }
  // Strip reserved internal metadata keys
  const sanitized = {};
  for (const [k, v] of Object.entries(parsed)) {
    const key = String(k).trim();
    if (!key || key === 'warnings' || key.length > 64) continue;
    sanitized[key] = v;
  }
  return sanitized;
}

async function loadScopedKb(workspaceId, kbId) {
  if (!isValidUuid(kbId)) {
    const err = new Error('Invalid knowledge base ID.');
    err.status = 400;
    err.code = 'INVALID_KB_ID';
    throw err;
  }
  const { rows } = await dbPool.query(
    `SELECT id, workspace_id, name, status, active_index_version,
            embedding_model_id, embedding_dim
       FROM public.knowledge_bases
      WHERE id = $1::uuid AND workspace_id = $2::uuid
      LIMIT 1`,
    [kbId, workspaceId]
  );
  if (rows.length === 0) {
    const err = new Error('Knowledge Base not found.');
    err.status = 404;
    err.code = 'KB_NOT_FOUND';
    throw err;
  }
  return rows[0];
}

function formatDocumentRow(row) {
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  return {
    id: row.id,
    workspace_id: row.workspace_id,
    kb_id: row.kb_id,
    uploaded_by: row.uploaded_by,
    filename: row.filename,
    mime_type: row.mime_type,
    file_size_bytes: Number(row.file_size_bytes || 0),
    storage_path: row.storage_path,
    content_sha256: row.content_sha256,
    status: row.status,
    progress: Number(row.progress || 0),
    chunk_count: Number(row.chunk_count || 0),
    token_count: Number(row.token_count || 0),
    error_message: row.error_message || null,
    metadata,
    warnings: Array.isArray(metadata.warnings) ? metadata.warnings : [],
    file_url: `/api/kbs/${row.kb_id}/documents/${row.id}/file`,
    created_at: row.created_at,
    updated_at: row.updated_at,
    latest_job_status: row.latest_job_status || null,
    latest_job_attempts: row.latest_job_attempts !== undefined && row.latest_job_attempts !== null
      ? Number(row.latest_job_attempts)
      : null,
  };
}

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
 * Shared handler for streaming a private document file via Bearer JWT OR 60s HMAC preview_token.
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
      sql += ` AND kb_id = $2::uuid`;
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

// ============================================================================
// KB-Scoped Documents Router — MUST use mergeParams: true under /api/kbs/:kbId/documents
// ============================================================================
const router = express.Router({ mergeParams: true });

// GET /api/kbs/:kbId/documents — List documents in KB
router.get('/', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
  try {
    const kb = await loadScopedKb(req.workspaceId, req.params.kbId);
    const statusFilter = typeof req.query.status === 'string' ? req.query.status.trim() : '';
    const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

    const params = [req.workspaceId, kb.id];
    const conditions = ['d.workspace_id = $1::uuid', 'd.kb_id = $2::uuid'];

    if (statusFilter && statusFilter !== 'all') {
      params.push(statusFilter);
      conditions.push(`d.status = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      conditions.push(`d.filename ILIKE $${params.length}`);
    }

    const { rows } = await dbPool.query(
      `SELECT
         d.*,
         j.status AS latest_job_status,
         j.attempts AS latest_job_attempts
       FROM public.kb_documents d
       LEFT JOIN LATERAL (
         SELECT status, attempts
           FROM public.ingestion_jobs
          WHERE document_id = d.id
          ORDER BY created_at DESC
          LIMIT 1
       ) j ON TRUE
       WHERE ${conditions.join(' AND ')}
       ORDER BY d.created_at DESC`,
      params
    );

    return res.json({
      kb_id: kb.id,
      kb_status: kb.status,
      active_index_version: kb.active_index_version,
      documents: rows.map(formatDocumentRow),
    });
  } catch (err) {
    return next(err);
  }
});

// POST /api/kbs/:kbId/documents (and /upload alias) — Disk-stream upload, SHA-256 dedupe, enqueue ingestion_jobs
const uploadFields = upload.fields([
  { name: 'file', maxCount: MAX_BATCH_FILES },
  { name: 'files', maxCount: MAX_BATCH_FILES },
]);

router.post(
  ['/', '/upload'],
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  (req, res, next) => {
    uploadFields(req, res, (err) => {
      if (err) return next(err);
      return next();
    });
  },
  async (req, res, next) => {
    const uploadedFiles = [
      ...((req.files && req.files.file) || []),
      ...((req.files && req.files.files) || []),
    ];

    try {
      if (uploadedFiles.length === 0) {
        return res.status(400).json({
          error: 'No file uploaded. Attach multipart field "file" or "files".',
          code: 'NO_FILE_UPLOADED',
        });
      }

      const kb = await loadScopedKb(req.workspaceId, req.params.kbId);
      if (kb.status === 'reindexing') {
        return res.status(409).json({
          error:
            'This Knowledge Base is currently re-indexing. Uploads are paused until re-indexing completes.',
          code: 'KB_REINDEXING',
        });
      }

      const replaceDuplicates =
        String(req.query.replace || req.body?.replace || '').toLowerCase() === 'true' ||
        req.query.replace === '1';
      const userMetadata = parseOptionalMetadata(req.body?.metadata);

      const results = [];
      let enqueuedAny = false;

      for (const file of uploadedFiles) {
        const sha256 = await computeFileSha256(file.path);
        const filename = (file.originalname || 'document').trim().slice(0, 255);
        const ext = path.extname(filename).toLowerCase() || '.txt';
        const mimeType =
          file.mimetype && file.mimetype !== 'application/octet-stream'
            ? file.mimetype
            : EXTENSION_MIME_MAP[ext] || 'application/octet-stream';

        // Check for duplicate SHA-256 inside this KB
        const dupRes = await dbPool.query(
          `SELECT *
             FROM public.kb_documents
            WHERE workspace_id = $1::uuid
              AND kb_id = $2::uuid
              AND content_sha256 = $3
            ORDER BY created_at DESC
            LIMIT 1`,
          [req.workspaceId, kb.id, sha256]
        );

        if (dupRes.rows.length > 0) {
          const existing = dupRes.rows[0];
          const isActiveDup = ACTIVE_DEDUPE_STATUSES.has(existing.status);

          if (isActiveDup && !replaceDuplicates) {
            results.push({
              deduplicated: true,
              replaced: false,
              document_id: existing.id,
              job_id: null,
              kb_id: kb.id,
              filename: existing.filename,
              status: existing.status,
              progress: Number(existing.progress || 0),
              document: formatDocumentRow(existing),
            });
            continue;
          }

          // Either ?replace=true on an active/ready doc OR superseding an 'error' doc
          if (existing.storage_path) {
            await removeStorageBlobs([existing.storage_path]);
          }
          await dbPool.query(
            `DELETE FROM public.kb_documents
              WHERE id = $1::uuid AND workspace_id = $2::uuid`,
            [existing.id, req.workspaceId]
          );
        }

        const docId = uuidv4();
        const storagePath = `${req.workspaceId}/${kb.id}/${docId}${ext}`;

        // Stream directly from disk via openAsBlob (avoids duplicating 50MB buffers on V8 heap)
        const fileBlob = await fs.openAsBlob(file.path, { type: mimeType });
        const { error: uploadError } = await supabaseStorage.storage
          .from(DOCUMENTS_BUCKET)
          .upload(storagePath, fileBlob, {
            contentType: mimeType,
            upsert: false,
          });

        if (uploadError) {
          const err = new Error(uploadError.message || 'Failed to upload document to private storage.');
          err.status = 502;
          err.code = 'STORAGE_UPLOAD_FAILED';
          throw err;
        }

        // Atomically insert kb_documents + ingestion_jobs in PostgreSQL
        const client = await dbPool.connect();
        let docRow;
        let jobId;
        try {
          await client.query('BEGIN');
          const docInsert = await client.query(
            `INSERT INTO public.kb_documents (
               id, workspace_id, kb_id, uploaded_by, filename, mime_type,
               file_size_bytes, storage_path, content_sha256, status, progress, metadata
             )
             VALUES (
               $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6,
               $7, $8, $9, 'queued', 0, $10::jsonb
             )
             RETURNING *`,
            [
              docId,
              req.workspaceId,
              kb.id,
              req.user.id,
              filename,
              mimeType,
              Number(file.size || 0),
              storagePath,
              sha256,
              JSON.stringify(userMetadata),
            ]
          );
          docRow = docInsert.rows[0];

          const jobInsert = await client.query(
            `INSERT INTO public.ingestion_jobs (
               workspace_id, kb_id, document_id, job_type, payload, status
             )
             VALUES ($1::uuid, $2::uuid, $3::uuid, 'ingest_document', $4::jsonb, 'queued')
             RETURNING id`,
            [
              req.workspaceId,
              kb.id,
              docId,
              JSON.stringify({ document_id: docId, filename }),
            ]
          );
          jobId = jobInsert.rows[0].id;
          await client.query('COMMIT');
        } catch (dbErr) {
          await client.query('ROLLBACK');
          await removeStorageBlobs([storagePath]);
          throw dbErr;
        } finally {
          client.release();
        }

        enqueuedAny = true;
        results.push({
          deduplicated: false,
          replaced: dupRes.rows.length > 0,
          document_id: docId,
          job_id: jobId,
          kb_id: kb.id,
          filename,
          status: 'queued',
          progress: 0,
          document: formatDocumentRow(docRow),
        });
      }

      if (enqueuedAny) {
        // Non-blocking immediate wake for bounded Python asyncio worker
        ragFetch('/jobs/nudge', { method: 'POST' }).catch(() => {});
      }

      // Single-file ergonomics matching API spec (`200` on dedupe, `202` on enqueue)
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
    const kb = await loadScopedKb(req.workspaceId, req.params.kbId);
    const docId = String(req.params.docId || '').trim();
    if (!isValidUuid(docId)) {
      return res.status(400).json({ error: 'Invalid document ID.', code: 'INVALID_DOC_ID' });
    }

    const { rows } = await dbPool.query(
      `SELECT
         d.*,
         j.status AS latest_job_status,
         j.attempts AS latest_job_attempts
       FROM public.kb_documents d
       LEFT JOIN LATERAL (
         SELECT status, attempts
           FROM public.ingestion_jobs
          WHERE document_id = d.id
          ORDER BY created_at DESC
          LIMIT 1
       ) j ON TRUE
       WHERE d.id = $1::uuid
         AND d.kb_id = $2::uuid
         AND d.workspace_id = $3::uuid
       LIMIT 1`,
      [docId, kb.id, req.workspaceId]
    );

    if (rows.length === 0) {
      return res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
    }

    return res.json({ document: formatDocumentRow(rows[0]) });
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
    let where = `workspace_id = $1::uuid AND kb_id = $2::uuid AND document_id = $3::uuid AND index_version = $4::int`;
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

// DELETE /api/kbs/:kbId/documents/:docId — Purge Storage blob BEFORE DB delete
router.delete(
  '/:docId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  async (req, res, next) => {
    try {
      const kb = await loadScopedKb(req.workspaceId, req.params.kbId);
      if (kb.status === 'reindexing') {
        return res.status(409).json({
          error: 'Cannot delete documents while the Knowledge Base is re-indexing.',
          code: 'KB_REINDEXING',
        });
      }

      const docId = String(req.params.docId || '').trim();
      if (!isValidUuid(docId)) {
        return res.status(400).json({ error: 'Invalid document ID.', code: 'INVALID_DOC_ID' });
      }

      const { rows } = await dbPool.query(
        `SELECT id, storage_path FROM public.kb_documents
          WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
          LIMIT 1`,
        [docId, kb.id, req.workspaceId]
      );
      if (rows.length === 0) {
        return res.status(404).json({ error: 'Document not found.', code: 'NOT_FOUND' });
      }

      if (rows[0].storage_path) {
        await removeStorageBlobs([rows[0].storage_path]);
      }

      await dbPool.query(
        `DELETE FROM public.kb_documents
          WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid`,
        [docId, kb.id, req.workspaceId]
      );

      return res.json({ deleted: true, id: docId });
    } catch (err) {
      return next(err);
    }
  }
);

// ============================================================================
// Minimal Authenticated Preview Router mounted at /api/documents
// (Keeps Next.js /api/documents/[id]/file proxy & Phase 0 security invariants intact)
// ============================================================================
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
