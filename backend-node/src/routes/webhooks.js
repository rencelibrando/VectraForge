/**
 * Workspace Outbound Webhooks routes (/api/webhooks) and internal service dispatch bridge.
 */

import crypto from 'node:crypto';
import express from 'express';
import { requireAuth } from '../middleware/auth.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { extractAuditActor } from '../services/auditLogger.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import {
  createWorkspaceWebhook,
  deleteWorkspaceWebhook,
  dispatchWorkspaceEvent,
  listWebhookDeliveries,
  listWorkspaceWebhooks,
  retryWebhookDelivery,
  testWorkspaceWebhook,
  updateWorkspaceWebhook,
} from '../services/webhooksService.js';
import { getInternalServiceSecret } from '../utils/ragClient.js';

const router = express.Router();

const readLimiter = createInternalRateLimiter({ routeKey: 'webhooks-read', limitRpm: 60 });
const writeLimiter = createInternalRateLimiter({ routeKey: 'webhooks-write', limitRpm: 20 });
const internalDispatchLimiter = createInternalRateLimiter({
  routeKey: 'webhooks-internal-dispatch',
  limitRpm: 240,
});

function requireInternalServiceKey(req, res, next) {
  const expected = getInternalServiceSecret();
  const provided = String(req.headers['x-internal-service-key'] || '').trim();
  if (!expected || !provided) {
    return res.status(401).json({ error: 'Unauthorized internal dispatch.', code: 'UNAUTHORIZED' });
  }
  const digestExpected = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const digestProvided = crypto.createHash('sha256').update(provided, 'utf8').digest();
  if (!crypto.timingSafeEqual(digestExpected, digestProvided)) {
    return res.status(401).json({ error: 'Unauthorized internal dispatch.', code: 'UNAUTHORIZED' });
  }
  return next();
}

router.post(
  '/internal/dispatch',
  internalDispatchLimiter,
  requireInternalServiceKey,
  async (req, res, next) => {
    try {
      const payload = {
        workspaceId: req.body?.workspace_id,
        eventType: req.body?.event_type,
        title: req.body?.title || null,
        summary: req.body?.summary || null,
        data: req.body?.data || {},
      };
      if (req.body?.sync === true) {
        const result = await dispatchWorkspaceEvent(payload);
        return res.json(result);
      }
      void dispatchWorkspaceEvent(payload).catch((dispatchErr) => {
        console.warn('[Webhooks] Async internal dispatch failed:', dispatchErr?.message || dispatchErr);
      });
      return res.status(202).json({ accepted: true });
    } catch (err) {
      return next(err);
    }
  }
);

router.get('/', requireAuth, requireWorkspaceRole(null), readLimiter, async (req, res, next) => {
  try {
    const webhooks = await listWorkspaceWebhooks(req.workspaceId);
    return res.json({ webhooks });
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
      const result = await createWorkspaceWebhook({
        workspaceId: req.workspaceId,
        userId: req.user.id,
        name: req.body?.name,
        targetUrl: req.body?.target_url,
        subscribedEvents: req.body?.subscribed_events,
        isEnabled: req.body?.is_enabled !== false,
        actor: extractAuditActor(req),
      });
      return res.status(201).json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.get(
  '/deliveries',
  requireAuth,
  requireWorkspaceRole(null),
  readLimiter,
  async (req, res, next) => {
    try {
      const data = await listWebhookDeliveries({
        workspaceId: req.workspaceId,
        webhookId: req.query.webhook_id,
        status: req.query.status,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json(data);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/deliveries/:deliveryId/retry',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await retryWebhookDelivery({
        workspaceId: req.workspaceId,
        deliveryId: req.params.deliveryId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.patch(
  '/:webhookId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await updateWorkspaceWebhook({
        workspaceId: req.workspaceId,
        webhookId: req.params.webhookId,
        patch: req.body || {},
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.delete(
  '/:webhookId',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await deleteWorkspaceWebhook({
        workspaceId: req.workspaceId,
        webhookId: req.params.webhookId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

router.post(
  '/:webhookId/test',
  requireAuth,
  requireWorkspaceRole(['owner', 'admin']),
  writeLimiter,
  async (req, res, next) => {
    try {
      const result = await testWorkspaceWebhook({
        workspaceId: req.workspaceId,
        webhookId: req.params.webhookId,
        actor: extractAuditActor(req),
      });
      return res.json(result);
    } catch (err) {
      return next(err);
    }
  }
);

export default router;
