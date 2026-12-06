/**
 * Workspace Pipeline Blueprints routes (/api/blueprints).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor } from '../services/auditLogger.js';
import {
  applyBlueprintToKbs,
  createWorkspaceBlueprint,
  deleteWorkspaceBlueprint,
  listWorkspaceBlueprints,
  updateWorkspaceBlueprint,
} from '../services/blueprintsService.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';

const router = express.Router();

const readLimiter = createInternalRateLimiter({ routeKey: 'blueprints-read', limitRpm: 90 });
const writeLimiter = createInternalRateLimiter({ routeKey: 'blueprints-write', limitRpm: 30 });

router.get('/', requireAuth, requireWorkspaceRole(null), readLimiter, async (req, res, next) => {
  try {
    const blueprints = await listWorkspaceBlueprints(req.workspaceId);
    return res.json({ blueprints });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const blueprint = await createWorkspaceBlueprint({
        workspaceId: req.workspaceId,
        userId: req.user.id,
        name: req.body?.name,
        description: req.body?.description,
        category: req.body?.category,
        sourceKbId: req.body?.source_kb_id || null,
        config: req.body?.config || null,
        actor: extractAuditActor(req),
      });
      return res.status(201).json({ blueprint });
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/:blueprintId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const blueprint = await updateWorkspaceBlueprint({
        workspaceId: req.workspaceId,
        blueprintId: req.params.blueprintId,
        patch: req.body || {},
        actor: extractAuditActor(req),
      });
      return res.json({ blueprint });
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/:blueprintId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await deleteWorkspaceBlueprint({
        workspaceId: req.workspaceId,
        blueprintId: req.params.blueprintId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:blueprintId/apply',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin', 'editor']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await applyBlueprintToKbs({
        workspaceId: req.workspaceId,
        userId: req.user.id,
        blueprintId: req.params.blueprintId,
        kbIds: req.body?.kb_ids,
        applyChunking: Boolean(req.body?.apply_chunking),
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
