/**
 * Shared Knowledge Base document storage, SHA-256 deduplication, and durable
 * ingestion enqueueing service.
 *
 * Used by both internal Console routes (`documents.js`) and the external
 * Developer API (`v1.js`). Enforces private `documents` Storage bucket,
 * disk-backed multer streaming, allowed file extensions (rejecting legacy `.doc`),
 * `409 KB_REINDEXING` guards, and Storage cleanup before DB deletion.
 */

import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';
import multer from 'multer';
import dotenv from 'dotenv';
import { isValidUuid } from '../middleware/workspaceAuth.js';
import { dbPool } from './db.js';
import { resolveProfileForUpload } from './kbProfilesService.js';
import {
  collectStoragePathsFromRows,
  getSupabaseStorageAdmin,
  removeStorageBlobs,
} from './workspaceCleanup.js';
import { cancelIngestionJobs, nudgeIngestionWorker } from '../utils/ragClient.js';

dotenv.config({ quiet: true });

export const DOCUMENTS_BUCKET = 'documents';
export const MAX_FILE_SIZE_BYTES = 50 * 1024 * 1024;
const parsedBatchLimit = Number.parseInt(process.env.MAX_UPLOAD_FILES_PER_REQUEST || '250', 10);
export const MAX_BATCH_FILES =
  Number.isInteger(parsedBatchLimit) && parsedBatchLimit > 0 ? parsedBatchLimit : 250;
const TEMP_UPLOAD_DIR = path.join(os.tmpdir(), 'vectraforge-uploads');
const TEMP_FILE_MAX_AGE_MS = 30 * 60 * 1000;
const TEMP_SWEEP_INTERVAL_MS = 15 * 60 * 1000;
const DEFAULT_DOCUMENT_LIST_LIMIT = 100;
const MAX_DOCUMENT_LIST_LIMIT = 200;

export const DOCUMENT_PUBLIC_COLUMNS = `
  id,
  workspace_id,
  kb_id,
  uploaded_by,
  filename,
  mime_type,
  file_size_bytes,
  storage_path,
  segments_storage_path,
  detected_language,
  quality_metrics,
  content_sha256,
  status,
  progress,
  chunk_count,
  token_count,
  error_message,
  metadata,
  lifecycle_status,
  effective_date,
  expires_at,
  profile_id,
  created_at,
  updated_at
`;

const DOCUMENT_PUBLIC_COLUMNS_D = `
  d.id,
  d.workspace_id,
  d.kb_id,
  d.uploaded_by,
  d.filename,
  d.mime_type,
  d.file_size_bytes,
  d.storage_path,
  d.segments_storage_path,
  d.detected_language,
  d.quality_metrics,
  d.content_sha256,
  d.status,
  d.progress,
  d.chunk_count,
  d.token_count,
  d.error_message,
  d.metadata,
  d.lifecycle_status,
  d.effective_date,
  d.expires_at,
  d.profile_id,
  d.created_at,
  d.updated_at
`;

fs.mkdirSync(TEMP_UPLOAD_DIR, { recursive: true });

async function sweepOrphanTempUploads() {
  try {
    const cutoff = Date.now() - TEMP_FILE_MAX_AGE_MS;
    const entries = await fs.promises.readdir(TEMP_UPLOAD_DIR, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isFile()) continue;
      const fullPath = path.join(TEMP_UPLOAD_DIR, entry.name);
      try {
        const stat = await fs.promises.stat(fullPath);
        if (stat.mtimeMs < cutoff) {
          await fs.promises.unlink(fullPath);
        }
      } catch {
        // Ignore files already cleaned up concurrently
      }
    }
  } catch {
    // Ignore transient temp dir errors
  }
}

const tempSweepTimer = setInterval(sweepOrphanTempUploads, TEMP_SWEEP_INTERVAL_MS);
if (typeof tempSweepTimer.unref === 'function') {
  tempSweepTimer.unref();
}

export const supabaseStorage = getSupabaseStorageAdmin();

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

export const EXTENSION_MIME_MAP = Object.freeze({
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

// Ensure private documents bucket policy on startup
export async function ensurePrivateDocumentsBucket() {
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
}

const diskStorage = multer.diskStorage({
  destination: (_req, _file, cb) => {
    fs.mkdir(TEMP_UPLOAD_DIR, { recursive: true }, (err) => cb(err, TEMP_UPLOAD_DIR));
  },
  filename: (_req, file, cb) => {
    const ext = path.extname(file.originalname || '').toLowerCase().slice(0, 16);
    cb(null, `${Date.now()}-${crypto.randomUUID()}${ext}`);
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

const uploadFields = upload.fields([
  { name: 'file', maxCount: MAX_BATCH_FILES },
  { name: 'files', maxCount: MAX_BATCH_FILES },
]);

/**
 * Express middleware handling multipart uploads for `file` and `files` fields.
 * Unlinks any partially written temporary files on Multer errors or aborted uploads.
 */
export function documentUploadMiddleware(req, res, next) {
  const collectFiles = () => [
    ...((req.files && req.files.file) || []),
    ...((req.files && req.files.files) || []),
  ];
  const onAborted = () => {
    unlinkTempFiles(collectFiles()).catch(() => {});
  };
  req.on('aborted', onAborted);

  uploadFields(req, res, (err) => {
    req.off('aborted', onAborted);
    if (err) {
      unlinkTempFiles(collectFiles()).catch(() => {});
      return next(err);
    }
    return next();
  });
}

export function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('error', reject);
    stream.on('end', () => resolve(hash.digest('hex')));
  });
}

export async function unlinkTempFiles(files) {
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

export function parseOptionalMetadata(rawMetadata) {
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
  const sanitized = {};
  for (const [k, v] of Object.entries(parsed)) {
    const key = String(k).trim();
    if (!key || key === 'warnings' || key.length > 64) continue;
    sanitized[key] = v;
  }
  return sanitized;
}

export async function loadScopedKb(workspaceId, kbId) {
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

export function computeFreshnessStatus(row) {
  const lifecycle = row.lifecycle_status === 'archived' ? 'archived' : 'active';
  if (lifecycle === 'archived') return 'archived';
  if (row.expires_at) {
    const expMs = Date.parse(String(row.expires_at));
    if (!Number.isNaN(expMs)) {
      const nowMs = Date.now();
      if (expMs <= nowMs) return 'expired';
      if (expMs <= nowMs + 30 * 24 * 60 * 60 * 1000) return 'expiring_soon';
    }
  }
  return 'active';
}

export function formatDocumentRow(row, { includeInternalFileUrl = true } = {}) {
  const metadata = row.metadata && typeof row.metadata === 'object' ? row.metadata : {};
  const qualityMetrics =
    row.quality_metrics && typeof row.quality_metrics === 'object' ? row.quality_metrics : {};
  const formatted = {
    id: row.id,
    workspace_id: row.workspace_id,
    kb_id: row.kb_id,
    uploaded_by: row.uploaded_by,
    filename: row.filename,
    mime_type: row.mime_type,
    file_size_bytes: Number(row.file_size_bytes || 0),
    storage_path: row.storage_path,
    segments_storage_path: row.segments_storage_path || null,
    detected_language: row.detected_language || null,
    quality_metrics: qualityMetrics,
    content_sha256: row.content_sha256,
    status: row.status,
    progress: Number(row.progress || 0),
    chunk_count: Number(row.chunk_count || 0),
    token_count: Number(row.token_count || 0),
    error_message: row.error_message || null,
    metadata,
    warnings: Array.isArray(metadata.warnings) ? metadata.warnings : [],
    lifecycle_status: row.lifecycle_status === 'archived' ? 'archived' : 'active',
    effective_date: row.effective_date
      ? row.effective_date instanceof Date
        ? row.effective_date.toISOString().slice(0, 10)
        : String(row.effective_date).slice(0, 10)
      : null,
    expires_at: row.expires_at || null,
    freshness_status: computeFreshnessStatus(row),
    profile_id: row.profile_id || null,
    profile_slug: row.profile_slug || metadata.profile_slug || null,
    profile_name: row.profile_name || null,
    created_at: row.created_at,
    updated_at: row.updated_at,
    latest_job_status: row.latest_job_status || null,
    latest_job_attempts:
      row.latest_job_attempts !== undefined && row.latest_job_attempts !== null
        ? Number(row.latest_job_attempts)
        : null,
  };
  if (includeInternalFileUrl) {
    formatted.file_url = `/api/kbs/${row.kb_id}/documents/${row.id}/file`;
  }
  return formatted;
}

export async function listKbDocuments({
  workspaceId,
  kbId,
  statusFilter = '',
  freshnessFilter = '',
  search = '',
  limit = DEFAULT_DOCUMENT_LIST_LIMIT,
  offset = 0,
  includeInternalFileUrl = true,
}) {
  const kb = await loadScopedKb(workspaceId, kbId);
  const parsedLimit = Number.parseInt(String(limit ?? DEFAULT_DOCUMENT_LIST_LIMIT), 10);
  const safeLimit =
    Number.isInteger(parsedLimit) && parsedLimit > 0
      ? Math.min(MAX_DOCUMENT_LIST_LIMIT, parsedLimit)
      : DEFAULT_DOCUMENT_LIST_LIMIT;
  const parsedOffset = Number.parseInt(String(offset ?? 0), 10);
  const safeOffset = Number.isInteger(parsedOffset) && parsedOffset >= 0 ? parsedOffset : 0;

  const params = [workspaceId, kb.id];
  const conditions = ['d.workspace_id = $1::uuid', 'd.kb_id = $2::uuid'];

  if (statusFilter && statusFilter !== 'all') {
    params.push(statusFilter);
    conditions.push(`d.status = $${params.length}`);
  }
  if (freshnessFilter && freshnessFilter !== 'all') {
    const cleanFresh = String(freshnessFilter).trim().toLowerCase();
    if (cleanFresh === 'archived') {
      conditions.push(`d.lifecycle_status = 'archived'`);
    } else if (cleanFresh === 'expired') {
      conditions.push(`d.lifecycle_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at <= NOW()`);
    } else if (cleanFresh === 'expiring_soon') {
      conditions.push(
        `d.lifecycle_status = 'active' AND d.expires_at IS NOT NULL AND d.expires_at > NOW() AND d.expires_at <= NOW() + INTERVAL '30 days'`
      );
    } else if (cleanFresh === 'active') {
      conditions.push(
        `d.lifecycle_status = 'active' AND (d.expires_at IS NULL OR d.expires_at > NOW())`
      );
    }
  }
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`d.filename ILIKE $${params.length}`);
  }

  params.push(safeLimit, safeOffset);
  const limitParam = `$${params.length - 1}`;
  const offsetParam = `$${params.length}`;

  const { rows } = await dbPool.query(
    `SELECT
       ${DOCUMENT_PUBLIC_COLUMNS_D},
       p.slug AS profile_slug,
       p.name AS profile_name,
       j.status AS latest_job_status,
       j.attempts AS latest_job_attempts
     FROM public.kb_documents d
     LEFT JOIN public.kb_profiles p
       ON p.id = d.profile_id AND p.kb_id = d.kb_id AND p.workspace_id = d.workspace_id
     LEFT JOIN LATERAL (
       SELECT status, attempts
         FROM public.ingestion_jobs
        WHERE document_id = d.id
        ORDER BY created_at DESC
        LIMIT 1
     ) j ON TRUE
     WHERE ${conditions.join(' AND ')}
     ORDER BY d.created_at DESC
     LIMIT ${limitParam} OFFSET ${offsetParam}`,
    params
  );

  return {
    kb_id: kb.id,
    kb_status: kb.status,
    active_index_version: kb.active_index_version,
    limit: safeLimit,
    offset: safeOffset,
    documents: rows.map((row) => formatDocumentRow(row, { includeInternalFileUrl })),
  };
}

export async function getKbDocument({
  workspaceId,
  kbId,
  docId,
  includeInternalFileUrl = true,
}) {
  const kb = await loadScopedKb(workspaceId, kbId);
  const cleanDocId = String(docId || '').trim();
  if (!isValidUuid(cleanDocId)) {
    const err = new Error('Invalid document ID.');
    err.status = 400;
    err.code = 'INVALID_DOC_ID';
    throw err;
  }

  const { rows } = await dbPool.query(
    `SELECT
       ${DOCUMENT_PUBLIC_COLUMNS_D},
       p.slug AS profile_slug,
       p.name AS profile_name,
       j.status AS latest_job_status,
       j.attempts AS latest_job_attempts
     FROM public.kb_documents d
     LEFT JOIN public.kb_profiles p
       ON p.id = d.profile_id AND p.kb_id = d.kb_id AND p.workspace_id = d.workspace_id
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
    [cleanDocId, kb.id, workspaceId]
  );

  if (rows.length === 0) {
    const err = new Error('Document not found.');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }

  return formatDocumentRow(rows[0], { includeInternalFileUrl });
}

export async function listDocumentChunks({
  workspaceId,
  kbId,
  docId,
  page = 1,
  limit = 25,
  search = '',
  chunkRole = '',
}) {
  const kb = await loadScopedKb(workspaceId, kbId);
  const cleanDocId = String(docId || '').trim();
  if (!isValidUuid(cleanDocId)) {
    const err = new Error('Invalid document ID.');
    err.status = 400;
    err.code = 'INVALID_DOC_ID';
    throw err;
  }

  const docCheck = await dbPool.query(
    `SELECT id, filename, status, chunk_count, token_count
       FROM public.kb_documents
      WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
      LIMIT 1`,
    [cleanDocId, kb.id, workspaceId]
  );
  if (docCheck.rows.length === 0) {
    const err = new Error('Document not found.');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }

  const safePage = Math.max(1, Number.parseInt(String(page || '1'), 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, Number.parseInt(String(limit || '25'), 10) || 25));
  const offset = (safePage - 1) * safeLimit;
  const cleanSearch = typeof search === 'string' ? search.trim() : '';
  const cleanRole = typeof chunkRole === 'string' ? chunkRole.trim().toLowerCase() : '';
  if (cleanRole && !['standard', 'parent', 'child'].includes(cleanRole)) {
    const err = new Error("Invalid chunk_role filter. Expected 'standard', 'parent', or 'child'.");
    err.status = 400;
    err.code = 'INVALID_CHUNK_ROLE';
    throw err;
  }

  const params = [workspaceId, kb.id, cleanDocId, kb.active_index_version];
  let where =
    'workspace_id = $1::uuid AND kb_id = $2::uuid AND document_id = $3::uuid AND index_version = $4::int';
  if (cleanRole) {
    params.push(cleanRole);
    where += ` AND chunk_role = $${params.length}`;
  }
  if (cleanSearch) {
    params.push(`%${cleanSearch}%`);
    where += ` AND (content ILIKE $${params.length} OR COALESCE(embed_content, '') ILIKE $${params.length})`;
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
         chunk_role,
         parent_chunk_id,
         content,
         embed_content,
         content_hash,
         token_count,
         metadata,
         is_disabled,
         override_note,
         embedding_model_id,
         embedding_dim,
         created_at
       FROM public.document_chunks
       WHERE ${where}
       ORDER BY chunk_index ASC
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, safeLimit, offset]
    ),
  ]);

  return {
    document: docCheck.rows[0],
    active_index_version: kb.active_index_version,
    page: safePage,
    limit: safeLimit,
    total: Number(countRes.rows[0]?.total || 0),
    chunks: chunksRes.rows,
  };
}

export async function ingestUploadedDocuments({
  workspaceId,
  kbId,
  uploadedBy = null,
  uploadedFiles,
  replaceDuplicates = false,
  rawMetadata,
  profileRef = null,
  includeInternalFileUrl = true,
}) {
  if (!uploadedFiles || uploadedFiles.length === 0) {
    const err = new Error('No file uploaded. Attach multipart field "file" or "files".');
    err.status = 400;
    err.code = 'NO_FILE_UPLOADED';
    throw err;
  }

  const kb = await loadScopedKb(workspaceId, kbId);
  if (kb.status === 'reindexing') {
    const err = new Error(
      'This Knowledge Base is currently re-indexing. Uploads are paused until re-indexing completes.'
    );
    err.status = 409;
    err.code = 'KB_REINDEXING';
    throw err;
  }

  const userMetadata = parseOptionalMetadata(rawMetadata);
  const matchedProfile = await resolveProfileForUpload({
    workspaceId,
    kbId: kb.id,
    explicitProfile: profileRef,
    metadata: userMetadata,
  });
  const docMetadata = matchedProfile
    ? {
        ...userMetadata,
        profile_id: matchedProfile.id,
        profile_slug: matchedProfile.slug,
      }
    : userMetadata;
  const externalUserId =
    typeof userMetadata?.external_user_id === 'string' && userMetadata.external_user_id.trim()
      ? userMetadata.external_user_id.trim()
      : null;
  const results = [];
  let enqueuedAny = false;

  const preparedFiles = [];
  for (const file of uploadedFiles) {
    const sha256 = await computeFileSha256(file.path);
    const filename = (file.originalname || 'document').trim().slice(0, 255);
    const ext = path.extname(filename).toLowerCase() || '.txt';
    const mimeType =
      file.mimetype && file.mimetype !== 'application/octet-stream'
        ? file.mimetype
        : EXTENSION_MIME_MAP[ext] || 'application/octet-stream';
    preparedFiles.push({ file, sha256, filename, ext, mimeType });
  }

  // Batch duplicate SHA-256 lookup once per request, scoped by external_user_id when provided
  const uniqueHashes = [...new Set(preparedFiles.map((item) => item.sha256))];
  const existingByHash = new Map();
  if (uniqueHashes.length > 0) {
    const dupParams = [workspaceId, kb.id, uniqueHashes];
    const ownerFilter = externalUserId
      ? ` AND COALESCE(metadata->>'external_user_id', '') = $4`
      : '';
    if (externalUserId) {
      dupParams.push(externalUserId);
    }
    const dupRes = await dbPool.query(
      `SELECT ${DOCUMENT_PUBLIC_COLUMNS}
         FROM public.kb_documents
        WHERE workspace_id = $1::uuid
          AND kb_id = $2::uuid
          AND content_sha256 = ANY($3::text[])${ownerFilter}
        ORDER BY created_at DESC`,
      dupParams
    );
    for (const row of dupRes.rows) {
      if (!existingByHash.has(row.content_sha256)) {
        existingByHash.set(row.content_sha256, row);
      }
    }
  }

  for (const { file, sha256, filename, ext, mimeType } of preparedFiles) {
    const existing = existingByHash.get(sha256) || null;
    let wasReplaced = false;

    if (existing) {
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
          document: formatDocumentRow(existing, { includeInternalFileUrl }),
        });
        continue;
      }

      const blobPaths = collectStoragePathsFromRows([existing]);
      if (blobPaths.length > 0) {
        await removeStorageBlobs(blobPaths);
      }
      await dbPool.query(
        `DELETE FROM public.kb_documents
          WHERE id = $1::uuid AND workspace_id = $2::uuid`,
        [existing.id, workspaceId]
      );
      if (isActiveDup) {
        await cancelIngestionJobs({
          workspaceId,
          kbId: kb.id,
          documentIds: [existing.id],
        });
      }
      existingByHash.delete(sha256);
      wasReplaced = true;
    }

    const docId = crypto.randomUUID();
    const storagePath = `${workspaceId}/${kb.id}/${docId}${ext}`;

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

    const client = await dbPool.connect();
    let docRow;
    let jobId;
    try {
      await client.query('BEGIN');
      const docInsert = await client.query(
        `INSERT INTO public.kb_documents (
           id, workspace_id, kb_id, uploaded_by, filename, mime_type,
           file_size_bytes, storage_path, content_sha256, status, progress, metadata, profile_id
         )
         VALUES (
           $1::uuid, $2::uuid, $3::uuid, $4::uuid, $5, $6,
           $7, $8, $9, 'queued', 0, $10::jsonb, $11::uuid
         )
         RETURNING ${DOCUMENT_PUBLIC_COLUMNS}`,
        [
          docId,
          workspaceId,
          kb.id,
          uploadedBy,
          filename,
          mimeType,
          Number(file.size || 0),
          storagePath,
          sha256,
          JSON.stringify(docMetadata),
          matchedProfile ? matchedProfile.id : null,
        ]
      );
      docRow = {
        ...docInsert.rows[0],
        profile_slug: matchedProfile ? matchedProfile.slug : null,
        profile_name: matchedProfile ? matchedProfile.name : null,
      };

      const jobInsert = await client.query(
        `INSERT INTO public.ingestion_jobs (
           workspace_id, kb_id, document_id, job_type, payload, status
         )
         VALUES ($1::uuid, $2::uuid, $3::uuid, 'ingest_document', $4::jsonb, 'queued')
         RETURNING id`,
        [
          workspaceId,
          kb.id,
          docId,
          JSON.stringify({
            document_id: docId,
            filename,
            ...(matchedProfile ? { profile_id: matchedProfile.id, profile_slug: matchedProfile.slug } : {}),
          }),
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

    existingByHash.set(sha256, docRow);
    enqueuedAny = true;
    results.push({
      deduplicated: false,
      replaced: wasReplaced,
      document_id: docId,
      job_id: jobId,
      kb_id: kb.id,
      filename,
      status: 'queued',
      progress: 0,
      document: formatDocumentRow(docRow, { includeInternalFileUrl }),
    });
  }

  if (enqueuedAny) {
    nudgeIngestionWorker();
  }

  return { kb, results };
}

export async function deleteKbDocument({ workspaceId, kbId, docId }) {
  const kb = await loadScopedKb(workspaceId, kbId);
  if (kb.status === 'reindexing') {
    const err = new Error('Cannot delete documents while the Knowledge Base is re-indexing.');
    err.status = 409;
    err.code = 'KB_REINDEXING';
    throw err;
  }

  const cleanDocId = String(docId || '').trim();
  if (!isValidUuid(cleanDocId)) {
    const err = new Error('Invalid document ID.');
    err.status = 400;
    err.code = 'INVALID_DOC_ID';
    throw err;
  }

  const { rows } = await dbPool.query(
    `SELECT id, storage_path, segments_storage_path FROM public.kb_documents
      WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid
      LIMIT 1`,
    [cleanDocId, kb.id, workspaceId]
  );
  if (rows.length === 0) {
    const err = new Error('Document not found.');
    err.status = 404;
    err.code = 'NOT_FOUND';
    throw err;
  }

  const blobPaths = collectStoragePathsFromRows(rows);
  if (blobPaths.length > 0) {
    await removeStorageBlobs(blobPaths);
  }

  await dbPool.query(
    `DELETE FROM public.kb_documents
      WHERE id = $1::uuid AND kb_id = $2::uuid AND workspace_id = $3::uuid`,
    [cleanDocId, kb.id, workspaceId]
  );

  await cancelIngestionJobs({
    workspaceId,
    kbId: kb.id,
    documentIds: [cleanDocId],
  });

  await dbPool.query(
    `DELETE FROM public.semantic_cache_entries
      WHERE workspace_id = $1::uuid AND kb_id = $2::uuid`,
    [workspaceId, kb.id]
  );

  return { deleted: true, id: cleanDocId, document_id: cleanDocId };
}
