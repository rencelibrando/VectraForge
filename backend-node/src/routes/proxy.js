import { requireAuth } from '../middleware/auth.js';
import { enforceUsageRestriction } from '../middleware/usageRestrictionGuard.js';
import { requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { PresenceService } from '../services/presence.js';
import { createInternalRateLimiter } from '../services/rateLimitStore.js';
import {
  resolveTargetKbIds,
  validateAclGroups,
  validateMetadataFilterDsl,
} from '../utils/metadataFilterDsl.js';
import { ragFetch } from '../utils/ragClient.js';
import {
  assertKbsInWorkspace,
  assertOptionalChatConnection,
  forwardUpstreamError,
  pipeSseResponse,
} from '../utils/ragProxyHelpers.js';

const retrieveRateLimiter = createInternalRateLimiter({
  routeKey: 'retrieve',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_RETRIEVE_RPM || '120', 10) || 120,
});

const chatRateLimiter = createInternalRateLimiter({
  routeKey: 'chat',
  limitRpm: Number.parseInt(process.env.API_RATE_LIMIT_CHAT_RPM || '60', 10) || 60,
});

function buildForwardHeaders(req, extra = {}) {
  const headers = {
    'x-workspace-id': req.workspaceId,
    ...extra,
  };

  if (req.user) {
    headers['x-user-id'] = req.user.id;
    if (req.user.email) {
      headers['x-user-email'] = req.user.email;
    }
    const fullName =
      req.user.user_metadata?.full_name ||
      (req.user.email ? req.user.email.split('@')[0] : 'User');
    headers['x-user-name'] = encodeURIComponent(fullName);
  }

  return headers;
}

export const setupProxies = (app) => {
  // Managed Retrieval-Only endpoint for Playground & KB Chunk Inspector
  app.post(
    '/api/retrieve',
    requireAuth,
    requireWorkspaceRole(null),
    enforceUsageRestriction,
    retrieveRateLimiter,
    async (req, res, next) => {
      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) controller.abort();
      };
      res.on('close', onClose);

      try {
        const body = req.body || {};
        const headerKb = String(req.headers['x-kb-id'] || '').trim();
        const targetKbIds = resolveTargetKbIds(body, headerKb);
        const query = typeof body.query === 'string' ? body.query.trim() : '';
        if (!query) {
          return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
        }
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
              ...body,
              workspace_id: req.workspaceId,
              kb_id: targetKbIds[0],
              query,
              metadata_filter: validatedFilter,
              acl_groups: validatedAcl,
              bypass_cache: Boolean(body.bypass_cache),
            };

        const upstream = await ragFetch(isMulti ? '/retrieve/multi' : '/retrieve', {
          method: 'POST',
          headers: buildForwardHeaders(req, {
            'Content-Type': 'application/json',
            'x-kb-id': targetKbIds[0],
          }),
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
        console.error('[Retrieve Proxy Error]:', err.message);
        return res.status(503).json({
          error:
            'The VectraForge RAG engine is currently unavailable. Please verify the service is running and try again.',
          code: 'RAG_SERVICE_UNAVAILABLE',
        });
      } finally {
        res.off('close', onClose);
      }
    }
  );

  // Managed Full-RAG Chat endpoint (resumable SSE stream=true or JSON stream=false)
  app.post(
    '/api/chat',
    requireAuth,
    requireWorkspaceRole(null),
    enforceUsageRestriction,
    chatRateLimiter,
    async (req, res, next) => {
      const controller = new AbortController();
      const onClose = () => {
        if (!res.writableEnded) {
          controller.abort();
        }
      };
      res.on('close', onClose);

      try {
        const body = req.body || {};
        const headerKb = String(req.headers['x-kb-id'] || '').trim();
        const targetKbIds = resolveTargetKbIds(body, headerKb);
        const query = typeof body.query === 'string' ? body.query.trim() : '';
        const llmConnectionId =
          String(body.llm_connection_id || req.headers['x-llm-connection-id'] || '').trim() ||
          null;

        if (!query) {
          return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
        }
        const validatedFilter = validateMetadataFilterDsl(body.metadata_filter);
        const validatedAcl = validateAclGroups(body.acl_groups);

        await Promise.all([
          assertKbsInWorkspace(req.workspaceId, targetKbIds),
          assertOptionalChatConnection(req.workspaceId, llmConnectionId),
        ]);

        try {
          PresenceService.touch(req.user, req, 'Running RAG Query');
        } catch (_) {}

        const leadKbId = targetKbIds[0];
        const isMulti = targetKbIds.length > 1;
        const headers = buildForwardHeaders(req, {
          'Content-Type': 'application/json',
          'x-kb-id': leadKbId,
        });
        if (llmConnectionId) {
          headers['x-llm-connection-id'] = llmConnectionId;
        }

        const wantsStream = body.stream !== false;
        const forwardBody = {
          ...body,
          workspace_id: req.workspaceId,
          ...(isMulti ? { kb_ids: targetKbIds } : { kb_id: leadKbId }),
          llm_connection_id: llmConnectionId,
          query,
          stream: wantsStream,
          metadata_filter: validatedFilter,
          acl_groups: validatedAcl,
          bypass_cache: Boolean(body.bypass_cache),
        };
        const upstream = await ragFetch(isMulti ? '/chat/multi' : '/chat', {
          method: 'POST',
          headers,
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
        console.error('[Chat Proxy Error]:', err.message);
        if (!res.headersSent) {
          return res.status(503).json({
            error:
              'The VectraForge RAG engine is currently unavailable. Please verify the service is running and try again.',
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

  // Cancel active generation task
  app.post('/api/chat/cancel', requireAuth, requireWorkspaceRole(null), async (req, res) => {
    try {
      const sessionId = String(req.body?.session_id || '').trim();
      const upstream = await ragFetch('/cancel', {
        method: 'POST',
        headers: buildForwardHeaders(req, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ session_id: sessionId }),
        timeoutMs: 5000,
        requestId: req.requestId,
      });
      if (!upstream.ok) {
        return await forwardUpstreamError(upstream, res);
      }
      const data = await upstream.json();
      return res.json(data);
    } catch (err) {
      console.error('[Cancel Proxy Error]:', err.message);
      return res.status(503).json({
        error: 'Unable to reach RAG engine to cancel generation.',
        code: 'RAG_SERVICE_UNAVAILABLE',
      });
    }
  });

  // Active stream lookup for session reconnect
  app.get('/api/chat/stream/active', requireAuth, requireWorkspaceRole(null), async (req, res) => {
    try {
      const sessionId = String(req.query.session_id || '').trim();
      const qs = new URLSearchParams({ session_id: sessionId });
      const upstream = await ragFetch(`/stream/active?${qs.toString()}`, {
        method: 'GET',
        headers: buildForwardHeaders(req),
        timeoutMs: 5000,
        requestId: req.requestId,
      });
      if (!upstream.ok) {
        return await forwardUpstreamError(upstream, res);
      }
      const data = await upstream.json();
      return res.json(data);
    } catch (err) {
      console.error('[Active Stream Proxy Error]:', err.message);
      return res.status(503).json({
        error: 'Unable to reach RAG engine for active stream lookup.',
        code: 'RAG_SERVICE_UNAVAILABLE',
      });
    }
  });

  // Resumable SSE stream attachment
  app.get('/api/chat/stream/:jobId', requireAuth, requireWorkspaceRole(null), async (req, res) => {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    };
    res.on('close', onClose);

    try {
      const jobId = encodeURIComponent(String(req.params.jobId || '').trim());
      const afterRaw = req.query.after;
      const qs = new URLSearchParams();
      if (afterRaw !== undefined && String(afterRaw).trim() !== '') {
        qs.set('after', String(afterRaw).trim());
      }
      const extraHeaders = {};
      if (req.headers['last-event-id']) {
        extraHeaders['Last-Event-ID'] = String(req.headers['last-event-id']);
      }

      const path = qs.toString() ? `/stream/${jobId}?${qs.toString()}` : `/stream/${jobId}`;
      const upstream = await ragFetch(path, {
        method: 'GET',
        headers: buildForwardHeaders(req, extraHeaders),
        signal: controller.signal,
        timeoutMs: 300000,
        requestId: req.requestId,
      });

      if (!upstream.ok) {
        return await forwardUpstreamError(upstream, res);
      }

      await pipeSseResponse(upstream, req, res);
    } catch (err) {
      if (err?.name === 'AbortError' || res.writableEnded) {
        return;
      }
      console.error('[Stream Resume Proxy Error]:', err.message);
      if (!res.headersSent) {
        return res.status(503).json({
          error: 'Unable to resume RAG stream.',
          code: 'RAG_SERVICE_UNAVAILABLE',
        });
      }
      if (!res.writableEnded) {
        res.end();
      }
    } finally {
      res.off('close', onClose);
    }
  });
};
