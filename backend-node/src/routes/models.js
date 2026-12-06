/**
 * Internal Admin Console embedding models catalog route (/api/models/embeddings).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import {
  recordPlatformAuditLog,
  requirePlatformOwner,
} from '../middleware/platformOwnerAuth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import {
  invalidateEmbeddingCatalogCache,
  isLocalHfModelCached,
  listWorkspaceEmbeddingModels,
} from '../services/embeddingCatalog.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { ragFetch } from '../utils/ragClient.js';

const router = express.Router();

const modelDownloadLimiter = createInternalRateLimiter({
  routeKey: 'models-embeddings-download',
  limitRpm: 10,
});

export { isLocalHfModelCached };

// GET /api/models/embeddings — Merge seeded catalog + workspace custom embedding connections
router.get(
  '/embeddings',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const payload = await listWorkspaceEmbeddingModels(req.workspaceId, {
        requestId: req.requestId,
      });
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

// POST /api/models/embeddings/download — Pre-cache a local Hugging Face embedding model (Platform Owner)
router.post(
  '/embeddings/download',
  requireAuth,
  requirePlatformOwner,
  modelDownloadLimiter,
  async (req, res, next) => {
    try {
      const rawModelId = req.body?.model_id;
      const modelId = typeof rawModelId === 'string' ? rawModelId.trim() : '';
      if (!modelId || modelId.length > 200) {
        return res.status(400).json({
          error: 'model_id must be a non-empty string up to 200 characters.',
          code: 'VALIDATION_ERROR',
        });
      }

      const background = Boolean(req.body?.background);

      let pyResp;
      try {
        pyResp = await ragFetch('/models/download', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model_id: modelId, background }),
          timeoutMs: background ? 15000 : 300000,
          requestId: req.requestId,
        });
      } catch (err) {
        return res.status(503).json({
          error: 'RAG engine is unavailable to download the model.',
          code: 'RAG_SERVICE_UNAVAILABLE',
          detail: err?.message,
        });
      }

      const payload = await pyResp.json().catch(() => ({}));
      if (!pyResp.ok) {
        const detailObj =
          payload && typeof payload.detail === 'object' && payload.detail !== null
            ? payload.detail
            : null;
        return res.status(pyResp.status).json({
          error:
            detailObj?.error ||
            payload?.error ||
            (typeof payload?.detail === 'string' ? payload.detail : null) ||
            'Failed to download embedding model.',
          code: detailObj?.code || payload?.code || 'MODEL_DOWNLOAD_FAILED',
        });
      }

      if (payload.status !== 'downloading') {
        invalidateEmbeddingCatalogCache();
      }

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action:
          payload.status === 'downloading'
            ? 'embedding_model.download_started'
            : 'embedding_model.download',
        resourceType: 'embedding_model',
        resourceId: payload.model_id || modelId,
        details: {
          model_name: payload.model_name || modelId,
          status: payload.status || 'completed',
          already_cached: Boolean(payload.already_cached),
          download_ms: Number(payload.download_ms || 0),
        },
      });

      return res.status(pyResp.status).json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

// GET /api/models/embeddings/download/status — Poll active/recent Hugging Face download progress
router.get('/embeddings/download/status', requireAuth, async (req, res) => {
  try {
    const rawModelId = typeof req.query?.model_id === 'string' ? req.query.model_id.trim() : '';
    const qs = rawModelId ? `?model_id=${encodeURIComponent(rawModelId)}` : '';
    const pyResp = await ragFetch(`/models/download/status${qs}`, {
      method: 'GET',
      timeoutMs: 3000,
      requestId: req.requestId,
    });
    if (!pyResp.ok) {
      return res.json({ downloads: [] });
    }
    const payload = await pyResp.json().catch(() => ({ downloads: [] }));
    const downloads = Array.isArray(payload?.downloads) ? payload.downloads : [];
    if (downloads.some((d) => d?.status === 'completed')) {
      invalidateEmbeddingCatalogCache();
    }
    return res.json({ downloads });
  } catch {
    return res.json({ downloads: [] });
  }
});

// DELETE /api/models/embeddings/cache — Remove a downloaded local HF embedding model from disk (Platform Owner)
router.delete(
  '/embeddings/cache',
  requireAuth,
  requirePlatformOwner,
  modelDownloadLimiter,
  async (req, res, next) => {
    try {
      const rawModelId =
        typeof req.query?.model_id === 'string'
          ? req.query.model_id
          : typeof req.body?.model_id === 'string'
            ? req.body.model_id
            : '';
      const modelId = rawModelId.trim();
      if (!modelId || modelId.length > 200) {
        return res.status(400).json({
          error: 'model_id must be a non-empty string up to 200 characters.',
          code: 'VALIDATION_ERROR',
        });
      }

      let pyResp;
      try {
        pyResp = await ragFetch(`/models/cache?model_id=${encodeURIComponent(modelId)}`, {
          method: 'DELETE',
          timeoutMs: 30000,
          requestId: req.requestId,
        });
      } catch (err) {
        return res.status(503).json({
          error: 'RAG engine is unavailable to delete the cached model.',
          code: 'RAG_SERVICE_UNAVAILABLE',
          detail: err?.message,
        });
      }

      const payload = await pyResp.json().catch(() => ({}));
      if (!pyResp.ok) {
        const detailObj =
          payload && typeof payload.detail === 'object' && payload.detail !== null
            ? payload.detail
            : null;
        return res.status(pyResp.status).json({
          error:
            detailObj?.error ||
            payload?.error ||
            (typeof payload?.detail === 'string' ? payload.detail : null) ||
            'Failed to delete cached embedding model.',
          code: detailObj?.code || payload?.code || 'MODEL_CACHE_DELETE_FAILED',
        });
      }

      invalidateEmbeddingCatalogCache();

      await recordPlatformAuditLog({
        userId: req.user.id,
        email: req.user.email,
        action: 'embedding_model.delete_cache',
        resourceType: 'embedding_model',
        resourceId: payload.model_id || modelId,
        details: {
          model_name: payload.model_name || modelId,
          already_deleted: Boolean(payload.already_deleted),
          freed_bytes: Number(payload.freed_bytes || 0),
        },
      });

      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
