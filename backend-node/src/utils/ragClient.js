/**
 * Centralized Node Gateway -> Python RAG Service HTTP client.
 * Always attaches X-Internal-Service-Key, forwards X-Request-Id, and enforces bounded timeouts.
 */

export function getRagServiceUrl() {
  return (process.env.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
}

export function getInternalServiceSecret() {
  return (process.env.INTERNAL_SERVICE_SECRET || '').trim();
}

export function getRagAuthHeaders(extraHeaders = {}, requestId = null) {
  const headers = { ...extraHeaders };
  const secret = getInternalServiceSecret();
  if (secret) {
    headers['X-Internal-Service-Key'] = secret;
  }
  if (requestId && !headers['X-Request-Id'] && !headers['x-request-id']) {
    headers['X-Request-Id'] = String(requestId);
  }
  return headers;
}

export function attachRagAuthHeader(proxyReq) {
  const secret = getInternalServiceSecret();
  if (secret) {
    proxyReq.setHeader('X-Internal-Service-Key', secret);
  }
}

export async function ragFetch(path, options = {}) {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const url = `${getRagServiceUrl()}${normalizedPath}`;
  const { timeoutMs, requestId, signal: callerSignal, headers: rawHeaders, ...fetchOptions } =
    options;
  const mergedHeaders = getRagAuthHeaders(rawHeaders || {}, requestId);

  let effectiveSignal = callerSignal;
  if (Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0) {
    const timeoutSignal = AbortSignal.timeout(Number(timeoutMs));
    effectiveSignal = callerSignal
      ? AbortSignal.any([callerSignal, timeoutSignal])
      : timeoutSignal;
  }

  return fetch(url, {
    ...fetchOptions,
    headers: mergedHeaders,
    ...(effectiveSignal ? { signal: effectiveSignal } : {}),
  });
}

/**
 * Best-effort nudge of the Python ingestion worker with a 3s timeout and immediate body cancel
 * so keep-alive sockets are never held open.
 */
export function nudgeIngestionWorker(requestId = null) {
  ragFetch('/jobs/nudge', { method: 'POST', timeoutMs: 3000, requestId })
    .then((res) => res.body?.cancel?.().catch(() => {}))
    .catch(() => {});
}

/**
 * Best-effort cooperative cancellation of active ingestion/reindex jobs in Python.
 * Never throws if Python is offline so DB/Storage deletion remains authoritative.
 */
export async function cancelIngestionJobs({
  workspaceId,
  kbId = null,
  documentIds = [],
  jobIds = [],
  cancelWorkspace = false,
  requestId = null,
} = {}) {
  const cleanWorkspaceId = typeof workspaceId === 'string' ? workspaceId.trim() : '';
  const cleanKbId = typeof kbId === 'string' && kbId.trim() ? kbId.trim() : null;
  const cleanDocIds = [
    ...new Set((Array.isArray(documentIds) ? documentIds : []).map((id) => String(id || '').trim()).filter(Boolean)),
  ];
  const cleanJobIds = [
    ...new Set((Array.isArray(jobIds) ? jobIds : []).map((id) => String(id || '').trim()).filter(Boolean)),
  ];

  if (
    !cleanWorkspaceId ||
    (!cancelWorkspace && !cleanKbId && cleanDocIds.length === 0 && cleanJobIds.length === 0)
  ) {
    return null;
  }

  const payload = { workspace_id: cleanWorkspaceId };
  if (cleanKbId) payload.kb_id = cleanKbId;
  if (cleanDocIds.length > 0) payload.document_ids = cleanDocIds;
  if (cleanJobIds.length > 0) payload.job_ids = cleanJobIds;
  if (cancelWorkspace) payload.cancel_workspace = true;

  try {
    const resp = await ragFetch('/jobs/cancel', {
      method: 'POST',
      timeoutMs: 2500,
      requestId,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      await resp.body?.cancel?.().catch(() => {});
      return null;
    }
    return await resp.json().catch(() => null);
  } catch {
    return null;
  }
}
