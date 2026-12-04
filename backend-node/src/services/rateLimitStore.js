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
 * Single-node in-memory sliding-window rate limiter.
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
    /** @type {Map<string, number[]>} */
    this._buckets = new Map();
  }

  _evictExpiredBuckets(now, windowMs) {
    const cutoff = now - windowMs;
    for (const [bucketKey, timestamps] of this._buckets.entries()) {
      const active = timestamps.filter((ts) => ts > cutoff);
      if (active.length === 0) {
        this._buckets.delete(bucketKey);
      } else if (active.length !== timestamps.length) {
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
    const existing = this._buckets.get(bucketKey) || [];
    let firstValidIdx = 0;
    while (firstValidIdx < existing.length && existing[firstValidIdx] <= cutoff) {
      firstValidIdx += 1;
    }
    const active = firstValidIdx > 0 ? existing.slice(firstValidIdx) : existing;

    if (active.length >= limit) {
      this._buckets.set(bucketKey, active);
      const resetAtMs = active[0] + effectiveWindowMs;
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

    active.push(now);
    this._buckets.set(bucketKey, active);

    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - active.length),
      retryAfterSec: 0,
      resetAtMs: active[0] + effectiveWindowMs,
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
