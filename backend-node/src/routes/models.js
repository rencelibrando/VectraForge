/**
 * Internal Admin Console embedding models catalog route (/api/models/embeddings).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import {
  isLocalHfModelCached,
  listWorkspaceEmbeddingModels,
} from '../services/embeddingCatalog.js';

const router = express.Router();

export { isLocalHfModelCached };

// GET /api/models/embeddings — Merge seeded catalog + workspace custom embedding connections
router.get(
  '/embeddings',
  requireAuth,
  requireWorkspaceRole(null),
  async (req, res, next) => {
    try {
      const payload = await listWorkspaceEmbeddingModels(req.workspaceId);
      return res.json(payload);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
