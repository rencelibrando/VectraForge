/**
 * Centralized Node Gateway -> Python RAG Service HTTP client.
 * Always attaches X-Internal-Service-Key so service-rag-python can authenticate internal requests.
 */

export function getRagServiceUrl() {
  return (process.env.RAG_SERVICE_URL || 'http://127.0.0.1:8000').replace(/\/$/, '');
}

export function getInternalServiceSecret() {
  return (process.env.INTERNAL_SERVICE_SECRET || '').trim();
}

export function getRagAuthHeaders(extraHeaders = {}) {
  const headers = { ...extraHeaders };
  const secret = getInternalServiceSecret();
  if (secret) {
    headers['X-Internal-Service-Key'] = secret;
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
  const mergedHeaders = getRagAuthHeaders(options.headers || {});
  return fetch(url, {
    ...options,
    headers: mergedHeaders,
  });
}
