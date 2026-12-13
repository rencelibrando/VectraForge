/**
 * Pluggable sliding-window rate limiter store for external Developer API keys (/v1).
 *
 * Follows Ports and Adapters (Hexagonal): middleware depends only on the
 * BaseRateLimitStore contract. Single-node v1 uses InMemorySlidingWindowRateLimitStore;
 * v2 can plug in a Redis-backed adapter via createRateLimitStore() without touching
 * middleware or route code.
 */

const DEFAULT_WINDOW_MS = 60_000;
const DEFAULT_MAX_KEYS = 10_000;
const EVENT_LOG_THROTTLE_MS = 10_000;
const lastRateLimitLogByKey = new Map();

/**
 * Record a sampled/throttled 429 rate-limit breach into public.api_rate_limit_events
 * so the Platform Control Plane can detect over-limit users over configurable windows.
 */
export function recordRateLimitEvent({
  workspaceId = null,
  userId = null,
  apiKeyId = null,
  routeKey = 'unknown',
  limitRpm = 0,
  observedRpm = 0,
  ipAddress = null,
} = {}) {
  const dedupeKey = `${routeKey}:${apiKeyId || workspaceId || userId || ipAddress || 'anon'}`;
  const now = Date.now();
  const lastAt = lastRateLimitLogByKey.get(dedupeKey) || 0;
  if (now - lastAt < EVENT_LOG_THROTTLE_MS) return;
  if (lastRateLimitLogByKey.size > 2000) {
    lastRateLimitLogByKey.clear();
  }
  lastRateLimitLogByKey.set(dedupeKey, now);

  import('./db.js')
    .then(({ dbPool }) =>
      dbPool.query(
        `INSERT INTO public.api_rate_limit_events (
           workspace_id, user_id, api_key_id, route_key, limit_rpm, observed_rpm, ip_address
         )
         VALUES ($1::uuid, $2::uuid, $3::uuid, $4, $5, $6, $7)`,
        [
          workspaceId || null,
          userId || null,
          apiKeyId || null,
          String(routeKey || 'unknown').slice(0, 80),
          Math.max(0, Number(limitRpm) || 0),
          Math.max(0, Number(observedRpm) || 0),
          ipAddress ? String(ipAddress).slice(0, 80) : null,
        ]
      )
    )
    .catch(() => {});
}

/**
 * Abstract port for per-key request rate limiting.
 */
export class BaseRateLimitStore {
  /**
   * Check whether a request is allowed under the sliding window limit and record it if so.
   *
   * @param {string} _key
   * @param {number} _limitRpm
   * @param {number} [_windowMs=60000]
   * @returns {Promise<{
   *   allowed: boolean,
   *   limit: number,
   *   remaining: number,
   *   retryAfterSec: number,
   *   resetAtMs: number
   * }>}
   */
  async checkAndIncrement(_key, _limitRpm, _windowMs = DEFAULT_WINDOW_MS) {
    throw new Error('BaseRateLimitStore.checkAndIncrement must be implemented by subclasses.');
  }

  /**
   * Clear tracked request history for a key (or all keys when omitted).
   *
   * @param {string} [_key]
   * @returns {Promise<void>}
   */
  async reset(_key) {
    throw new Error('BaseRateLimitStore.reset must be implemented by subclasses.');
  }
}

/**
 * Single-node in-memory sliding-window rate limiter using O(1)-memory sub-buckets
 * (at most 60 1-second buckets per 60s window) and true LRU key eviction.
 */
export class InMemorySlidingWindowRateLimitStore extends BaseRateLimitStore {
  /**
   * @param {{ nowFn?: () => number, maxKeys?: number }} [options]
   */
  constructor(options = {}) {
    super();
    this._nowFn = typeof options.nowFn === 'function' ? options.nowFn : () => Date.now();
    this._maxKeys =
      Number.isInteger(options.maxKeys) && options.maxKeys > 0
        ? options.maxKeys
        : DEFAULT_MAX_KEYS;
    /** @type {Map<string, Array<{ idx: number, count: number, firstTs: number, lastTs: number }>>} */
    this._buckets = new Map();
  }

  _pruneEntry(subBuckets, cutoff) {
    let firstValidIdx = 0;
    while (firstValidIdx < subBuckets.length && subBuckets[firstValidIdx].lastTs <= cutoff) {
      firstValidIdx += 1;
    }
    return firstValidIdx > 0 ? subBuckets.slice(firstValidIdx) : subBuckets;
  }

  _evictExpiredBuckets(now, windowMs) {
    const cutoff = now - windowMs;
    for (const [bucketKey, subBuckets] of this._buckets.entries()) {
      const active = this._pruneEntry(subBuckets, cutoff);
      if (active.length === 0) {
        this._buckets.delete(bucketKey);
      } else if (active.length !== subBuckets.length) {
        this._buckets.set(bucketKey, active);
      }
    }
  }

  _enforceCapacity(now, windowMs) {
    if (this._buckets.size < this._maxKeys) {
      return;
    }
    this._evictExpiredBuckets(now, windowMs);
    while (this._buckets.size >= this._maxKeys) {
      const oldestKey = this._buckets.keys().next().value;
      if (oldestKey === undefined) break;
      this._buckets.delete(oldestKey);
    }
  }

  _touchLru(bucketKey, active) {
    if (this._buckets.has(bucketKey)) {
      this._buckets.delete(bucketKey);
    }
    this._buckets.set(bucketKey, active);
  }

  async checkAndIncrement(key, limitRpm, windowMs = DEFAULT_WINDOW_MS) {
    const bucketKey = String(key || '').trim();
    const limit = Number.isFinite(Number(limitRpm)) ? Math.floor(Number(limitRpm)) : 60;
    const effectiveWindowMs =
      Number.isFinite(Number(windowMs)) && Number(windowMs) > 0
        ? Number(windowMs)
        : DEFAULT_WINDOW_MS;
    const now = this._nowFn();

    if (limit <= 0) {
      return {
        allowed: false,
        limit: 0,
        remaining: 0,
        retryAfterSec: Math.max(1, Math.ceil(effectiveWindowMs / 1000)),
        resetAtMs: now + effectiveWindowMs,
      };
    }

    const cutoff = now - effectiveWindowMs;
    const subBucketWidthMs = Math.max(1, Math.floor(effectiveWindowMs / 60));
    const currentBucketIdx = Math.floor(now / subBucketWidthMs);

    const existing = this._buckets.get(bucketKey) || [];
    const active = this._pruneEntry(existing, cutoff);

    let totalCount = 0;
    for (const sb of active) {
      totalCount += sb.count;
    }

    if (totalCount >= limit) {
      this._touchLru(bucketKey, active);
      const resetAtMs = active[0].firstTs + effectiveWindowMs;
      const retryAfterSec = Math.max(1, Math.ceil((resetAtMs - now) / 1000));
      return {
        allowed: false,
        limit,
        remaining: 0,
        retryAfterSec,
        resetAtMs,
      };
    }

    if (!this._buckets.has(bucketKey)) {
      this._enforceCapacity(now, effectiveWindowMs);
    }

    const lastBucket = active[active.length - 1];
    if (lastBucket && lastBucket.idx === currentBucketIdx) {
      lastBucket.count += 1;
      lastBucket.lastTs = now;
    } else {
      active.push({ idx: currentBucketIdx, count: 1, firstTs: now, lastTs: now });
    }
    totalCount += 1;
    this._touchLru(bucketKey, active);

    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - totalCount),
      retryAfterSec: 0,
      resetAtMs: active[0].firstTs + effectiveWindowMs,
    };
  }

  async reset(key) {
    if (key === undefined || key === null) {
      this._buckets.clear();
      return;
    }
    this._buckets.delete(String(key).trim());
  }

  /** Number of currently tracked key buckets (diagnostic helper). */
  get size() {
    return this._buckets.size;
  }
}

/**
 * Create a lightweight Express rate-limiting middleware backed by BaseRateLimitStore
 * for protecting expensive internal `/api/*` endpoints per workspace/user.
 *
 * @param {{
 *   routeKey: string,
 *   limitRpm: number,
 *   windowMs?: number,
 *   store?: BaseRateLimitStore,
 * }} options
 */
export function createInternalRateLimiter({
  routeKey,
  limitRpm,
  windowMs = DEFAULT_WINDOW_MS,
  store = rateLimitStore,
}) {
  return async function internalRateLimitMiddleware(req, res, next) {
    try {
      const limit = Number(limitRpm);
      if (!Number.isFinite(limit) || limit <= 0) {
        return next();
      }
      const actorKey = req.workspaceId || req.user?.id || req.ip || 'anonymous';
      const bucketKey = `api:${routeKey}:${actorKey}`;
      const state = await store.checkAndIncrement(bucketKey, limit, windowMs);
      res.setHeader('X-RateLimit-Limit', String(state.limit));
      res.setHeader('X-RateLimit-Remaining', String(state.remaining));
      res.setHeader('X-RateLimit-Reset', String(Math.ceil(state.resetAtMs / 1000)));
      if (!state.allowed) {
        res.setHeader('Retry-After', String(state.retryAfterSec));
        recordRateLimitEvent({
          workspaceId: req.workspaceId || null,
          userId: req.user?.id || null,
          routeKey,
          limitRpm: state.limit,
          observedRpm: state.limit,
          ipAddress: req.ip || null,
        });
        return res.status(429).json({
          error: 'Too many requests for this endpoint. Please retry shortly.',
          code: 'RATE_LIMIT_EXCEEDED',
          retry_after_seconds: state.retryAfterSec,
        });
      }
      return next();
    } catch (err) {
      return next(err);
    }
  };
}

/**
 * Factory creating the configured rate limit store adapter.
 * Defaults to the single-node in-memory sliding-window adapter in v1.
 *
 * @param {{ backend?: string, nowFn?: () => number, maxKeys?: number }} [options]
 * @returns {BaseRateLimitStore}
 */
export function createRateLimitStore(options = {}) {
  const backend = String(options.backend || process.env.RATE_LIMIT_STORE || 'memory')
    .trim()
    .toLowerCase();

  if (backend === 'memory' || backend === 'in_memory' || backend === '') {
    return new InMemorySlidingWindowRateLimitStore({
      nowFn: options.nowFn,
      maxKeys: options.maxKeys,
    });
  }

  throw new Error(
    `Unsupported RATE_LIMIT_STORE '${backend}'. Only 'memory' is enabled in single-node v1.`
  );
}

export const rateLimitStore = createRateLimitStore();
