/**
 * Sliding-window Rate Limiter for Staff Login protection against brute-force attacks.
 */

export interface RateLimitCheckResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options?: { maxAttempts?: number; windowMs?: number }) {
    this.maxAttempts = options?.maxAttempts ?? 8;
    this.windowMs = options?.windowMs ?? 15 * 60 * 1000; // 15 minutes
  }

  private prune(key: string, now: number): number[] {
    const timestamps = this.buckets.get(key) ?? [];
    const cutoff = now - this.windowMs;
    const active = timestamps.filter((ts) => ts > cutoff);
    if (active.length === 0) {
      this.buckets.delete(key);
    } else {
      this.buckets.set(key, active);
    }
    return active;
  }

  check(key: string, now = Date.now()): RateLimitCheckResult {
    const active = this.prune(key, now);
    if (active.length >= this.maxAttempts) {
      const oldest = active[0];
      const retryAfterMs = Math.max(1000, oldest + this.windowMs - now);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }
    return {
      allowed: true,
      remaining: Math.max(0, this.maxAttempts - active.length),
      retryAfterSeconds: 0,
    };
  }

  recordFailure(key: string, now = Date.now()): RateLimitCheckResult {
    const active = this.prune(key, now);
    active.push(now);
    this.buckets.set(key, active);
    return this.check(key, now);
  }

  reset(key: string): void {
    this.buckets.delete(key);
  }
}
