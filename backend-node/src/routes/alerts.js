/**
 * Workspace Team Alert Rules routes (/api/alerts).
 */

import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor } from '../services/auditLogger.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import {
  createWorkspaceAlertRule,
  deleteWorkspaceAlertRule,
  listWorkspaceAlertRules,
  testWorkspaceAlertRule,
  updateWorkspaceAlertRule,
} from '../services/webhooksService.js';

const router = express.Router();

const readLimiter = createInternalRateLimiter({ routeKey: 'alerts-read', limitRpm: 60 });
const writeLimiter = createInternalRateLimiter({ routeKey: 'alerts-write', limitRpm: 20 });

router.get('/', requireAuth, requireWorkspaceRole(null), readLimiter, async (req, res, next) => {
  try {
    const rules = await listWorkspaceAlertRules(req.workspaceId);
    return res.json({ rules });
  } catch (err) {
    return next(err);
  }
});

router.post(
  '/',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const rule = await createWorkspaceAlertRule({
        workspaceId: req.workspaceId,
        userId: req.user.id,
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
  }
);

router.patch(
  '/:ruleId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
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
  }
);

router.delete(
  '/:ruleId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await deleteWorkspaceAlertRule({
        workspaceId: req.workspaceId,
        ruleId: req.params.ruleId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:ruleId/test',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await testWorkspaceAlertRule({
        workspaceId: req.workspaceId,
        ruleId: req.params.ruleId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
