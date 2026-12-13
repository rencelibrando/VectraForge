import express from 'express';
import os from 'os';
import { verifyBearerTokenCached } from '../middleware/auth.js';
import { listActiveRestrictionsForCaller } from '../middleware/usageRestrictionGuard.js';
import { isValidUuid, resolveWorkspaceMembershipRole } from '../middleware/workspaceAuth.js';
import { dbPool, getPoolStats } from '../services/db.js';
import { PresenceService } from '../services/presence.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import { getRuntimeMetrics } from '../services/runtimeMetrics.js';
import { ragFetch } from '../utils/ragClient.js';

const extractAuthUser = async (req) => {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.substring(7).trim();
    if (!token) return null;
    const { user, error } = await verifyBearerTokenCached(token);
    if (error || !user) return null;
    return user;
  } catch (_) {
    return null;
  }
};

const router = express.Router();

/**
 * Return the default theme preference without spawning blocking OS shell commands.
 * Browsers report their own prefers-color-scheme on the client side.
 */
export function detectHostSystemTheme() {
  return 'dark';
}

router.get('/theme', (_req, res) => {
  const systemTheme = detectHostSystemTheme();
  res.json({ systemTheme });
});

router.get('/queue', async (req, res) => {
  try {
    const response = await ragFetch('/system/queue-status', {
      timeoutMs: 3000,
      requestId: req.requestId,
    });
    if (!response.ok) {
      return res
        .status(502)
        .json({ error: 'The RAG service returned an unexpected response. Please try again shortly.' });
    }
    const data = await response.json();
    return res.json(data);
  } catch (err) {
    console.error('[Queue Status Error]:', err.message);
    return res.status(503).json({
      error: 'The VectraForge RAG engine is currently offline or unreachable.',
      max_concurrent: parseInt(
        process.env.MAX_LOCAL_GPU_CONCURRENT || process.env.MAX_CONCURRENT_QUERIES || '1',
        10
      ),
      active_queries: 0,
      queued_queries: 0,
      offline: true,
    });
  }
});

router.get('/online-users', async (_req, res) => {
  try {
    const data = await PresenceService.getOnlineUsers();
    res.json(data);
  } catch (err) {
    console.error('[Online Users Error]:', err.message);
    res.status(500).json({ error: 'Failed to retrieve active users.', onlineCount: 0, users: [] });
  }
});

const heartbeatLimiter = createInternalRateLimiter({
  routeKey: 'system-heartbeat',
  limitRpm: 120,
});

router.post('/heartbeat', heartbeatLimiter, async (req, res) => {
  try {
    const user = await extractAuthUser(req);
    if (user) {
      const rawWsHeader = req.headers['x-workspace-id'];
      const candidateWorkspaceId = String(
        (Array.isArray(rawWsHeader) ? rawWsHeader[0] : rawWsHeader) ||
          req.body?.workspace_id ||
          ''
      ).trim();
      const touchOptions = {};
      if (candidateWorkspaceId) {
        if (isValidUuid(candidateWorkspaceId)) {
          const role = await resolveWorkspaceMembershipRole(candidateWorkspaceId, user.id);
          touchOptions.workspaceId = role ? candidateWorkspaceId : null;
        } else {
          touchOptions.workspaceId = null;
        }
      }
      const explicitView =
        typeof req.body?.current_view === 'string' && req.body.current_view.trim()
          ? req.body.current_view.trim()
          : null;
      const rawStatus =
        typeof req.body?.status === 'string' && req.body.status.trim()
          ? req.body.status.trim()
          : null;
      if (explicitView) {
        touchOptions.currentView = explicitView;
      } else if (rawStatus && rawStatus !== 'Active') {
        touchOptions.currentView = rawStatus;
      }
      PresenceService.touch(user, req, explicitView || (rawStatus !== 'Active' ? rawStatus : null), touchOptions);
    }
    const data = await PresenceService.getOnlineUsers();
    res.json({ status: 'ok', onlineCount: data.onlineCount });
  } catch (err) {
    console.error('[Heartbeat Error]:', err.message);
    res.status(500).json({ error: 'Failed to process heartbeat.' });
  }
});

router.post('/offline', async (req, res) => {
  try {
    const user = await extractAuthUser(req);
    if (user) {
      PresenceService.setOffline(user.id);
    } else if (req.body?.userId) {
      PresenceService.setOffline(req.body.userId);
    }
    res.json({ status: 'ok' });
  } catch (err) {
    console.error('[Offline Error]:', err.message);
    res.status(500).json({ error: 'Failed to update presence status.' });
  }
});

router.get('/status', async (req, res) => {
  const totalMem = os.totalmem();
  const freeMem = os.freemem();
  const usedMem = totalMem - freeMem;
  const loadAvg = os.loadavg();
  const cpus = os.cpus();

  const [ragQueue, onlineUsers] = await Promise.all([
    ragFetch('/system/queue-status', { timeoutMs: 3000, requestId: req.requestId })
      .then((qResp) => (qResp.ok ? qResp.json() : null))
      .catch(() => null),
    PresenceService.getOnlineUsers().catch(() => ({ onlineCount: 0, users: [] })),
  ]);

  res.json({
    timestamp: new Date().toISOString(),
    uptime: os.uptime(),
    host: {
      platform: os.platform(),
      arch: os.arch(),
      cpuModel: cpus[0]?.model || 'Unknown',
      cpuCores: cpus.length,
      loadAverage: loadAvg,
      memory: {
        totalBytes: totalMem,
        usedBytes: usedMem,
        freeBytes: freeMem,
        usedPercent: ((usedMem / totalMem) * 100).toFixed(1),
      },
    },
    gateway: {
      dbPool: getPoolStats(),
      ...getRuntimeMetrics(),
    },
    concurrencyConfig: {
      maxConcurrentQueries: parseInt(process.env.MAX_CONCURRENT_QUERIES || '1', 10),
      maxQueueSize: parseInt(process.env.MAX_QUEUE_SIZE || '50', 10),
      queueTimeoutSeconds: parseInt(process.env.QUEUE_TIMEOUT_SECONDS || '180', 10),
    },
    queue: ragQueue,
    onlineUsers,
  });
});

router.get('/announcements', async (_req, res) => {
  try {
    const { rows } = await dbPool.query(
      `SELECT id, title, message, severity, starts_at, ends_at, created_at
         FROM public.platform_announcements
        WHERE is_active = TRUE
          AND starts_at <= NOW()
          AND (ends_at IS NULL OR ends_at > NOW())
        ORDER BY created_at DESC
        LIMIT 5`
    );
    return res.json({ announcements: rows });
  } catch (err) {
    return res.json({ announcements: [] });
  }
});

router.get('/my-restrictions', async (req, res) => {
  try {
    const user = await extractAuthUser(req);
    if (!user) {
      return res.json({ restrictions: [] });
    }
    const rawWs = req.headers['x-workspace-id'];
    const workspaceId = Array.isArray(rawWs) ? rawWs[0] : rawWs;
    const restrictions = await listActiveRestrictionsForCaller({
      workspaceId: workspaceId || null,
      userId: user.id,
    });
    return res.json({ restrictions });
  } catch {
    return res.json({ restrictions: [] });
  }
});

export default router;
