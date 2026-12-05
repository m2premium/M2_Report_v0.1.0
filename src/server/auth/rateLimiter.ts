export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export class SlidingWindowRateLimiter {
  private readonly maxAttempts: number;
  private readonly windowMs: number;
  private readonly buckets = new Map<string, number[]>();

  constructor(options: { maxAttempts: number; windowMs: number }) {
    this.maxAttempts = options.maxAttempts;
    this.windowMs = options.windowMs;
  }

  public consume(key: string, nowMs = Date.now()): RateLimitResult {
    const windowStart = nowMs - this.windowMs;
    const existing = this.buckets.get(key) ?? [];
    const recent = existing.filter((ts) => ts > windowStart);

    if (recent.length >= this.maxAttempts) {
      const oldestInWindow = recent[0];
      const retryAfterMs = Math.max(1000, oldestInWindow + this.windowMs - nowMs);
      this.buckets.set(key, recent);
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds: Math.ceil(retryAfterMs / 1000),
      };
    }

    recent.push(nowMs);
    this.buckets.set(key, recent);

    if (this.buckets.size > 5000) {
      this.prune(nowMs);
    }

    return {
      allowed: true,
      remaining: Math.max(0, this.maxAttempts - recent.length),
      retryAfterSeconds: 0,
    };
  }

  public reset(key?: string): void {
    if (key) {
      this.buckets.delete(key);
    } else {
      this.buckets.clear();
    }
  }

  private prune(nowMs: number): void {
    const windowStart = nowMs - this.windowMs;
    for (const [k, timestamps] of this.buckets.entries()) {
      const recent = timestamps.filter((ts) => ts > windowStart);
      if (recent.length === 0) {
        this.buckets.delete(k);
      } else {
        this.buckets.set(k, recent);
      }
    }
  }
}
