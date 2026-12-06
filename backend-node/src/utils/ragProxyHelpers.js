/**
 * Shared RAG gateway helpers for tenant validation, upstream error normalization,
 * and native Node 20 fetch SSE streaming (`Readable.fromWeb`).
 *
 * Used by both internal Playground routes (`proxy.js`) and external Developer API (`v1.js`).
 */

import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { isValidUuid } from '../middleware/workspaceAuth.js';
import { dbPool } from '../services/db.js';

/**
 * Verify that `kbId` is a valid UUID owned by `workspaceId`.
 *
 * @param {string} workspaceId
 * @param {string} kbId
 */
export async function assertKbInWorkspace(workspaceId, kbId) {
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

/**
 * Verify that all requested KB UUIDs belong to `workspaceId`.
 *
 * @param {string} workspaceId
 * @param {string[]} kbIds
 */
export async function assertKbsInWorkspace(workspaceId, kbIds) {
  if (!Array.isArray(kbIds) || kbIds.length === 0) {
    const err = new Error('At least one Knowledge Base ID is required.');
    err.status = 400;
    err.code = 'INVALID_KB_ID';
    throw err;
  }
  for (const id of kbIds) {
    if (!isValidUuid(id)) {
      const err = new Error(`Invalid KB UUID '${id}'.`);
      err.status = 400;
      err.code = 'INVALID_KB_ID';
      throw err;
    }
  }
  const { rows } = await dbPool.query(
    `SELECT id FROM public.knowledge_bases
      WHERE workspace_id = $1::uuid AND id = ANY($2::uuid[])`,
    [workspaceId, kbIds]
  );
  if (rows.length !== kbIds.length) {
    const err = new Error('One or more requested Knowledge Bases were not found in this workspace.');
    err.status = 404;
    err.code = 'KB_NOT_FOUND';
    throw err;
  }
}

/**
 * Verify that an optional `llmConnectionId` belongs to `workspaceId` with purpose `'chat'`.
 *
 * @param {string} workspaceId
 * @param {string | null | undefined} llmConnectionId
 * @returns {Promise<string | null>}
 */
export async function assertOptionalChatConnection(workspaceId, llmConnectionId) {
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

/**
 * Normalize and forward non-2xx responses from the Python RAG service as structured JSON.
 *
 * @param {Response} upstream
 * @param {import('express').Response} res
 */
export async function forwardUpstreamError(upstream, res) {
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

/**
 * Pipe an upstream SSE `fetch()` response directly to Express without buffering.
 *
 * @param {Response} upstream
 * @param {import('express').Request} req
 * @param {import('express').Response} res
 */
export async function pipeSseResponse(upstream, req, res) {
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

  try {
    await pipeline(nodeStream, res);
  } catch (err) {
    if (
      err?.code !== 'ERR_STREAM_PREMATURE_CLOSE' &&
      err?.code !== 'ECONNRESET' &&
      err?.name !== 'AbortError'
    ) {
      console.warn('[SSE Pipe] Stream ended with error:', err?.message || err);
    }
    if (!res.writableEnded) {
      res.end();
    }
  } finally {
    res.off('close', cleanup);
  }
}
