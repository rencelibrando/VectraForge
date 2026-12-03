import { Readable } from 'node:stream';
import { requireAuth } from '../middleware/auth.js';
import { isValidUuid, requireWorkspaceRole } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';
import { PresenceService } from '../services/presence.js';
import { ragFetch } from '../utils/ragClient.js';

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

async function assertKbInWorkspace(workspaceId, kbId) {
  if (!isValidUuid(kbId)) {
    const err = new Error('kb_id must be a valid UUID.');
    err.status = 400;
    err.code = 'INVALID_KB_ID';
    throw err;
  }
  const { rows } = await dbPool.query(
    `SELECT id FROM public.knowledge_bases
      WHERE id = $1::uuid AND workspace_id = $2::uuid
      LIMIT 1`,
    [kbId, workspaceId]
  );
  if (rows.length === 0) {
    const err = new Error('Knowledge Base not found in this workspace.');
    err.status = 404;
    err.code = 'KB_NOT_FOUND';
    throw err;
  }
}

async function assertOptionalChatConnection(workspaceId, llmConnectionId) {
  if (!llmConnectionId) return null;
  if (!isValidUuid(llmConnectionId)) {
    const err = new Error('llm_connection_id must be a valid UUID.');
    err.status = 400;
    err.code = 'INVALID_LLM_CONNECTION';
    throw err;
  }
  const { rows } = await dbPool.query(
    `SELECT id FROM public.llm_connections
      WHERE id = $1::uuid AND workspace_id = $2::uuid AND purpose = 'chat'
      LIMIT 1`,
    [llmConnectionId, workspaceId]
  );
  if (rows.length === 0) {
    const err = new Error('LLM connection not found in this workspace.');
    err.status = 404;
    err.code = 'LLM_CONNECTION_NOT_FOUND';
    throw err;
  }
  return rows[0].id;
}

async function forwardUpstreamError(upstream, res) {
  const contentType = upstream.headers.get('content-type') || '';
  if (contentType.includes('application/json')) {
    try {
      const data = await upstream.json();
      const detail = data?.detail;
      if (detail && typeof detail === 'object') {
        return res.status(upstream.status).json({
          error: detail.error || detail.message || 'RAG service request failed.',
          code: detail.code || `HTTP_${upstream.status}`,
        });
      }
      return res.status(upstream.status).json({
        error: data?.error || (typeof detail === 'string' ? detail : 'RAG service request failed.'),
        code: data?.code || `HTTP_${upstream.status}`,
      });
    } catch {
      // Fall through to generic status response
    }
  }
  const text = await upstream.text().catch(() => '');
  return res.status(upstream.status).json({
    error: text.trim() || 'RAG service request failed.',
    code: `HTTP_${upstream.status}`,
  });
}

async function pipeSseResponse(upstream, req, res) {
  res.status(upstream.status);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  if (typeof res.flushHeaders === 'function') {
    res.flushHeaders();
  }
  if (req.socket) {
    req.socket.setTimeout(0);
  }

  if (!upstream.body) {
    res.end();
    return;
  }

  const nodeStream = Readable.fromWeb(upstream.body);
  const cleanup = () => {
    if (!nodeStream.destroyed) {
      nodeStream.destroy();
    }
  };
  res.on('close', cleanup);

  nodeStream.on('error', () => {
    if (!res.writableEnded) {
      res.end();
    }
  });
  nodeStream.pipe(res);
}

export const setupProxies = (app) => {
  // Managed Retrieval-Only endpoint for Playground & KB Chunk Inspector
  app.post('/api/retrieve', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
    try {
      const body = req.body || {};
      const kbId = String(body.kb_id || req.headers['x-kb-id'] || '').trim();
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      if (!query) {
        return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
      }
      await assertKbInWorkspace(req.workspaceId, kbId);

      const upstream = await ragFetch('/retrieve', {
        method: 'POST',
        headers: buildForwardHeaders(req, {
          'Content-Type': 'application/json',
          'x-kb-id': kbId,
        }),
        body: JSON.stringify({
          ...body,
          workspace_id: req.workspaceId,
          kb_id: kbId,
          query,
        }),
      });

      if (!upstream.ok) {
        return await forwardUpstreamError(upstream, res);
      }
      const data = await upstream.json();
      return res.json(data);
    } catch (err) {
      if (err?.status) return next(err);
      console.error('[Retrieve Proxy Error]:', err.message);
      return res.status(503).json({
        error: 'The VectraForge RAG engine is currently unavailable. Please verify the service is running and try again.',
        code: 'RAG_SERVICE_UNAVAILABLE',
      });
    }
  });

  // Managed Full-RAG Chat endpoint (resumable SSE stream=true or JSON stream=false)
  app.post('/api/chat', requireAuth, requireWorkspaceRole(null), async (req, res, next) => {
    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

    try {
      const body = req.body || {};
      const kbId = String(body.kb_id || req.headers['x-kb-id'] || '').trim();
      const query = typeof body.query === 'string' ? body.query.trim() : '';
      const llmConnectionId = String(
        body.llm_connection_id || req.headers['x-llm-connection-id'] || ''
      ).trim() || null;

      if (!query) {
        return res.status(400).json({ error: 'query is required.', code: 'EMPTY_QUERY' });
      }

      await assertKbInWorkspace(req.workspaceId, kbId);
      await assertOptionalChatConnection(req.workspaceId, llmConnectionId);

      try {
        PresenceService.touch(req.user, req, 'Running RAG Query');
      } catch (_) {}

      const headers = buildForwardHeaders(req, {
        'Content-Type': 'application/json',
        'x-kb-id': kbId,
      });
      if (llmConnectionId) {
        headers['x-llm-connection-id'] = llmConnectionId;
      }

      const wantsStream = body.stream !== false;
      const upstream = await ragFetch('/chat', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          ...body,
          workspace_id: req.workspaceId,
          kb_id: kbId,
          llm_connection_id: llmConnectionId,
          query,
          stream: wantsStream,
        }),
        signal: controller.signal,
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
          error: 'The VectraForge RAG engine is currently unavailable. Please verify the service is running and try again.',
          code: 'RAG_SERVICE_UNAVAILABLE',
        });
      }
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Cancel active generation task
  app.post('/api/chat/cancel', requireAuth, requireWorkspaceRole(null), async (req, res) => {
    try {
      const sessionId = String(req.body?.session_id || '').trim();
      const upstream = await ragFetch('/cancel', {
        method: 'POST',
        headers: buildForwardHeaders(req, { 'Content-Type': 'application/json' }),
        body: JSON.stringify({ session_id: sessionId }),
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
    res.on('close', () => {
      if (!res.writableEnded) {
        controller.abort();
      }
    });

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
    }
  });
};
