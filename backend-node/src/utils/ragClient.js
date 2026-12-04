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
