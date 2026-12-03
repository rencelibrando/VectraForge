import { createClient } from '@supabase/supabase-js';
import dotenv from 'dotenv';
import { PresenceService } from '../services/presence.js';
dotenv.config({ quiet: true });

const supabaseUrl = process.env.SUPABASE_URL;
const supabaseAnonKey = process.env.SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn("[AuthMiddleware] WARNING: Supabase credentials are missing from .env");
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

// Short-lived token cache to eliminate remote auth round-trips on rapid requests
const tokenCache = new Map();
const TOKEN_CACHE_TTL_MS = 45000;

function getCachedUser(token) {
  const cached = tokenCache.get(token);
  if (!cached) return null;
  if (Date.now() > cached.expiresAt) {
    tokenCache.delete(token);
    return null;
  }
  return cached.user;
}

function setCachedUser(token, user) {
  if (tokenCache.size > 1000) {
    const now = Date.now();
    for (const [k, v] of tokenCache.entries()) {
      if (now > v.expiresAt) tokenCache.delete(k);
    }
  }
  tokenCache.set(token, { user, expiresAt: Date.now() + TOKEN_CACHE_TTL_MS });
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
        message: 'A valid Bearer authentication token is required to access this resource.'
      });
    }

    const token = authHeader.substring(7).trim();
    if (!token) {
      return res.status(401).json({
        error: 'Unauthorized',
        code: 'EMPTY_BEARER_TOKEN',
        message: 'Bearer token string cannot be empty.'
      });
    }

    let user = getCachedUser(token);
    if (!user) {
      const { data: { user: fetchedUser }, error } = await defaultClient.auth.getUser(token);

      if (error || !fetchedUser) {
        return res.status(401).json({
          error: 'Unauthorized',
          code: 'INVALID_OR_EXPIRED_TOKEN',
          message: 'Session token is invalid, expired, or revoked.',
          details: error?.message
        });
      }
      user = fetchedUser;
      setCachedUser(token, user);
    }

    // Create a request-scoped authenticated client for RLS
    req.supabase = createClient(
      supabaseUrl || 'http://localhost:54421',
      supabaseAnonKey || 'dummy',
      {
        auth: {
          persistSession: false,
          autoRefreshToken: false,
        },
        global: { headers: { Authorization: authHeader } }
      }
    );

    req.user = user;
    try {
      PresenceService.touch(user, req);
    } catch (_) {}
    next();
  } catch (err) {
    console.error('[AuthMiddleware] Verification exception:', err);
    return res.status(500).json({
      error: 'Internal Server Error',
      message: 'An error occurred while validating authentication credentials.'
    });
  }
};
