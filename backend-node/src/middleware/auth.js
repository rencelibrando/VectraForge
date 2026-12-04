import crypto from 'crypto';
import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { PresenceService } from '../services/presence.js';
dotenv.config({ quiet: true });

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('[AuthMiddleware] WARNING: Supabase credentials are missing from .env');
}

const defaultClient = createClient(
  supabaseUrl || 'http://localhost:54421',
  supabaseAnonKey || 'dummy',
  {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  }
);

// Short-lived SHA-256 keyed LRU token cache to avoid remote auth round-trips
const tokenCache = new Map();
const TOKEN_CACHE_TTL_MS = 45000;
const MAX_TOKEN_CACHE_ENTRIES = 1000;

function hashToken(token) {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}

function getCachedUser(tokenKey) {
  const cached = tokenCache.get(tokenKey);
  if (!cached) return null;
  if (Date.now() > cached.expiresAt) {
    tokenCache.delete(tokenKey);
    return null;
  }
  // Refresh LRU recency
  tokenCache.delete(tokenKey);
  tokenCache.set(tokenKey, cached);
  return cached.user;
}

function setCachedUser(tokenKey, user) {
  const now = Date.now();
  if (tokenCache.has(tokenKey)) {
    tokenCache.delete(tokenKey);
  } else if (tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
    for (const [k, v] of tokenCache.entries()) {
      if (now > v.expiresAt) tokenCache.delete(k);
    }
    while (tokenCache.size >= MAX_TOKEN_CACHE_ENTRIES) {
      const oldestKey = tokenCache.keys().next().value;
      if (oldestKey === undefined) break;
      tokenCache.delete(oldestKey);
    }
  }
  tokenCache.set(tokenKey, { user, expiresAt: now + TOKEN_CACHE_TTL_MS });
}

export function clearTokenCache() {
  tokenCache.clear();
}

/**
 * Verify a Supabase JWT Bearer token using the bounded SHA-256 LRU cache.
 *
 * @param {string} token
 * @returns {Promise<{ user: any, error: any }>}
 */
export async function verifyBearerTokenCached(token) {
  const trimmed = typeof token === 'string' ? token.trim() : '';
  if (!trimmed) {
    return { user: null, error: { message: 'Empty bearer token' } };
  }
  const tokenKey = hashToken(trimmed);
  const cached = getCachedUser(tokenKey);
  if (cached) {
    return { user: cached, error: null };
  }
  const {
    data: { user: fetchedUser },
    error,
  } = await defaultClient.auth.getUser(trimmed);
  if (error || !fetchedUser) {
    return { user: null, error: error || { message: 'Invalid token' } };
  }
  setCachedUser(tokenKey, fetchedUser);
  return { user: fetchedUser, error: null };
}

export const requireAuth = async (req, res, next) => {
  // Prohibit browser and intermediary caching for all private authenticated endpoints
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  res.setHeader('Pragma', 'no-cache');
  res.setHeader('Expires', '0');
  res.setHeader('Surrogate-Control', 'no-store');

  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'MISSING_OR_INVALID_AUTH_HEADER',
        message: 'A valid Bearer authentication token is required to access this resource.',
      });
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'EMPTY_BEARER_TOKEN',
        message: 'Bearer token string cannot be empty.',
      });
    }

    const { user, error } = await verifyBearerTokenCached(token);
    if (error || !user) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'INVALID_OR_EXPIRED_TOKEN',
        message: 'Session token is invalid, expired, or revoked.',
        details: error?.message,
      });
    }

    // Lazily instantiate the request-scoped RLS client only when a route accesses req.supabase
    let scopedClient = null;
    Object.defineProperty(req, 'supabase', {
      configurable: true,
      enumerable: true,
      get() {
        if (!scopedClient) {
          scopedClient = createClient(
            supabaseUrl || 'http://localhost:54421',
            supabaseAnonKey || 'dummy',
            {
              auth: {
                persistSession: false,
                autoRefreshToken: false,
              },
              global: { headers: { Authorization: authHeader } },
            }
          );
        }
        return scopedClient;
      },
      set(val) {
        scopedClient = val;
      },
    });

    req.user = user;
    try {
      PresenceService.touch(user, req);
    } catch (_) {}
    next();
  } catch (err) {
    console.error('[AuthMiddleware] Verification exception:', err);
    return res.status(500).json({
      error: 'Internal Server Error',
      message: 'An error occurred while validating authentication credentials.',
    });
  }
};
