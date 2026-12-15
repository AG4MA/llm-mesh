// Fixed-window, in-memory rate limiter. One process, no dependencies: counters reset on restart,
// which is acceptable for a single-host deployment. A multi-instance deployment needs a shared store.
export class RateLimiter {
  constructor({ limit, windowSeconds }, clock = Date.now) {
    this.limit = limit;
    this.windowMs = windowSeconds * 1000;
    this.clock = clock;
    this.entries = new Map();
  }

  current(key, timestamp) {
    const entry = this.entries.get(key);
    if (entry && entry.resetAt > timestamp) return entry;
    const fresh = { count: 0, resetAt: timestamp + this.windowMs };
    this.entries.set(key, fresh);
    if (this.entries.size > 10_000) this.sweep(timestamp);
    return fresh;
  }

  retryAfter(entry, timestamp) {
    return Math.max(1, Math.ceil((entry.resetAt - timestamp) / 1000));
  }

  // Counts one attempt and reports whether it is within the limit.
  consume(key) {
    const timestamp = this.clock();
    const entry = this.current(key, timestamp);
    entry.count += 1;
    return entry.count <= this.limit ? { allowed: true } : { allowed: false, retryAfterSeconds: this.retryAfter(entry, timestamp) };
  }

  // Reports whether the key is already over the limit without counting a new attempt.
  check(key) {
    const timestamp = this.clock();
    const entry = this.entries.get(key);
    if (!entry || entry.resetAt <= timestamp || entry.count < this.limit) return { allowed: true };
    return { allowed: false, retryAfterSeconds: this.retryAfter(entry, timestamp) };
  }

  reset(key) {
    this.entries.delete(key);
  }

  sweep(timestamp = this.clock()) {
    for (const [key, entry] of this.entries) {
      if (entry.resetAt <= timestamp) this.entries.delete(key);
    }
  }
}

export const DEFAULT_RATE_LIMITS = {
  loginPerIp: { limit: 30, windowSeconds: 900 },
  loginFailuresPerEmail: { limit: 5, windowSeconds: 900 },
  registerPerIp: { limit: 20, windowSeconds: 3600 },
  tokenPerIp: { limit: 60, windowSeconds: 60 },
  mcpPerIp: { limit: 600, windowSeconds: 60 },
  mcpPerUser: { limit: 300, windowSeconds: 60 },
};
