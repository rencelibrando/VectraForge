/**
 * Short-lived (60s) HMAC-SHA256 signed preview tokens for authenticated iframe document previews.
 * Prevents exposing long-lived Supabase JWTs in query parameters while keeping the documents bucket private.
 */

import crypto from 'crypto';

const DEFAULT_TTL_SECONDS = 60;

function getSigningSecret() {
  const secret = (
    process.env.INTERNAL_SERVICE_SECRET ||
    process.env.CREDENTIALS_ENCRYPTION_KEY ||
    ''
  ).trim();
  if (!secret) {
    throw new Error('Preview token signing secret (INTERNAL_SERVICE_SECRET) is not configured.');
  }
  return secret;
}

function signSegment(payloadB64, secret) {
  return crypto
    .createHmac('sha256', secret)
    .update(payloadB64)
    .digest('base64url');
}

export function signPreviewToken({ docId, userId, workspaceId = null, ttlSeconds = DEFAULT_TTL_SECONDS }) {
  if (!docId || !userId) {
    throw new Error('docId and userId are required to sign a preview token.');
  }
  const secret = getSigningSecret();
  const ttl = Math.max(1, Math.min(300, Number(ttlSeconds) || DEFAULT_TTL_SECONDS));
  const payload = {
    docId: String(docId),
    userId: String(userId),
    workspaceId: workspaceId ? String(workspaceId) : null,
    exp: Math.floor(Date.now() / 1000) + ttl,
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sigB64 = signSegment(payloadB64, secret);
  return `${payloadB64}.${sigB64}`;
}

export function verifyPreviewToken(token, expectedDocId) {
  if (!token || typeof token !== 'string') {
    return { valid: false, reason: 'MISSING_TOKEN' };
  }
  let secret;
  try {
    secret = getSigningSecret();
  } catch (_) {
    return { valid: false, reason: 'SIGNING_SECRET_UNCONFIGURED' };
  }

  const parts = token.split('.');
  if (parts.length !== 2) {
    return { valid: false, reason: 'MALFORMED_TOKEN' };
  }

  const [payloadB64, providedSigB64] = parts;
  const expectedSigB64 = signSegment(payloadB64, secret);

  const providedBuf = Buffer.from(providedSigB64, 'utf8');
  const expectedBuf = Buffer.from(expectedSigB64, 'utf8');
  if (providedBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(providedBuf, expectedBuf)) {
    return { valid: false, reason: 'INVALID_SIGNATURE' };
  }

  try {
    const payload = JSON.parse(Buffer.from(payloadB64, 'base64url').toString('utf8'));
    if (!payload || typeof payload !== 'object') {
      return { valid: false, reason: 'INVALID_PAYLOAD' };
    }
    if (typeof payload.exp !== 'number' || payload.exp <= Math.floor(Date.now() / 1000)) {
      return { valid: false, reason: 'TOKEN_EXPIRED' };
    }
    if (expectedDocId && String(payload.docId) !== String(expectedDocId)) {
      return { valid: false, reason: 'DOC_ID_MISMATCH' };
    }
    if (!payload.userId) {
      return { valid: false, reason: 'MISSING_SUBJECT' };
    }
    return { valid: true, payload };
  } catch (_) {
    return { valid: false, reason: 'INVALID_PAYLOAD' };
  }
}

function parseExplicitFrameAncestors(allowedOriginsRaw) {
  if (!allowedOriginsRaw || typeof allowedOriginsRaw !== 'string') return [];
  const valid = new Set();
  for (const part of allowedOriginsRaw.split(',')) {
    const candidate = part.trim();
    if (!candidate || candidate === '*') continue;
    try {
      const parsed = new URL(candidate);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
        valid.add(parsed.origin);
      }
    } catch (_) {
      // Ignore invalid origin entries
    }
  }
  return Array.from(valid);
}

/**
 * Computes framing headers so authorized inline PDF/image previews can embed inside
 * configured frontend origins without permitting wildcard third-party clickjacking.
 */
export function buildDocumentPreviewFramePolicy({ allowedOriginsRaw = '', isDownload = false } = {}) {
  const allowedOrigins = parseExplicitFrameAncestors(allowedOriginsRaw);
  if (!isDownload && allowedOrigins.length > 0) {
    return {
      removeXFrameOptions: true,
      xFrameOptions: null,
      contentSecurityPolicy: `frame-ancestors 'self' ${allowedOrigins.join(' ')}`,
    };
  }
  return {
    removeXFrameOptions: false,
    xFrameOptions: 'SAMEORIGIN',
    contentSecurityPolicy: "frame-ancestors 'self'",
  };
}

export function applyDocumentPreviewFrameHeaders(res, { isDownload = false } = {}) {
  const allowedOriginsRaw = [
    process.env.ALLOWED_ORIGINS,
    process.env.FRONTEND_URL,
    process.env.APP_URL,
    process.env.NEXT_PUBLIC_APP_URL,
  ]
    .filter(Boolean)
    .join(',');
  const policy = buildDocumentPreviewFramePolicy({ allowedOriginsRaw, isDownload });
  if (policy.removeXFrameOptions) {
    res.removeHeader('X-Frame-Options');
  } else if (policy.xFrameOptions) {
    res.setHeader('X-Frame-Options', policy.xFrameOptions);
  }
  res.setHeader('Content-Security-Policy', policy.contentSecurityPolicy);
  return policy;
}
