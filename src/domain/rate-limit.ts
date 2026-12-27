export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

interface BucketEntry {
  timestamps: number[];
}

/**
 * Lightweight sliding-window in-memory rate limiter for auth & token routes.
 * Note: on serverless platforms each warm isolate keeps its own window; documented
 * in README/ARCHITECTURE as a production tradeoff (swap for Redis in multi-region prod).
 */
const buckets = new Map<string, BucketEntry>();

export function checkRateLimit(
  key: string,
  options: { maxRequests: number; windowMs: number; now?: number },
): RateLimitResult {
  const now = options.now ?? Date.now();
  const cutoff = now - options.windowMs;
  const entry = buckets.get(key) ?? { timestamps: [] };
  entry.timestamps = entry.timestamps.filter((t) => t > cutoff);

  if (entry.timestamps.length >= options.maxRequests) {
    const oldest = entry.timestamps[0] ?? now;
    const retryAfterSeconds = Math.max(1, Math.ceil((oldest + options.windowMs - now) / 1000));
    buckets.set(key, entry);
    return { allowed: false, remaining: 0, retryAfterSeconds };
  }

  entry.timestamps.push(now);
  buckets.set(key, entry);

  // Simple periodic cleanup so map never grows unbounded
  if (buckets.size > 5000) {
    for (const [k, v] of buckets) {
      if (v.timestamps.every((t) => t <= cutoff)) {
        buckets.delete(k);
      }
    }
  }

  return {
    allowed: true,
    remaining: Math.max(0, options.maxRequests - entry.timestamps.length),
    retryAfterSeconds: 0,
  };
}
