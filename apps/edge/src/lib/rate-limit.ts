import type { Context, Env as HonoEnv, MiddlewareHandler } from "hono";
import { errorResponse } from "./http";
import { hitQuota } from "./quota";
import { nowSeconds } from "./time";

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  /** Unix seconds when the current window ends. */
  resetAt: number;
}

export interface RateLimiter {
  hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}

/** Per-isolate fallback for tests and local use without the QuotaGuard binding. NOT a global limit. */
export class InMemoryRateLimiter implements RateLimiter {
  private readonly windows = new Map<string, { count: number; resetAt: number }>();

  constructor(private readonly clock: () => number = nowSeconds) {}

  async hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    const now = this.clock();
    if (this.windows.size > 10_000) {
      for (const [k, w] of this.windows) if (w.resetAt <= now) this.windows.delete(k);
    }
    let w = this.windows.get(key);
    if (!w || w.resetAt <= now) {
      w = { count: 0, resetAt: now + windowSeconds };
      this.windows.set(key, w);
    }
    w.count += 1;
    return { allowed: w.count <= limit, remaining: Math.max(0, limit - w.count), resetAt: w.resetAt };
  }
}

/** The production limiter: counters live in the QuotaGuard Durable Object, so the limit is global. */
export class QuotaGuardLimiter implements RateLimiter {
  constructor(private readonly ns: DurableObjectNamespace) {}
  hit(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult> {
    return hitQuota(this.ns, key, limit, windowSeconds);
  }
}

const fallback = new InMemoryRateLimiter();
let override: RateLimiter | null = null;
/** Tests inject a limiter here; it wins over the binding. Pass null to restore the default. */
export function setRateLimiter(next: RateLimiter | null): void {
  override = next;
}
const limiterFor = (env: { QUOTA_GUARD?: DurableObjectNamespace }): RateLimiter =>
  override ?? (env.QUOTA_GUARD ? new QuotaGuardLimiter(env.QUOTA_GUARD) : fallback);

/** Starting budgets; tune with real traffic. */
export const RATE_LIMITS = {
  authStart: { limit: 20, windowSeconds: 60 },
  orgJoin: { limit: 10, windowSeconds: 600 },
  aiGenerate: { limit: 30, windowSeconds: 60 },
  aiKeyTest: { limit: 10, windowSeconds: 60 },
} as const;

export function rateLimit<E extends HonoEnv = HonoEnv>(
  name: string,
  budget: { limit: number; windowSeconds: number },
  keyOf: (c: Context<E>) => string = (c) => c.req.header("cf-connecting-ip") ?? "unknown",
): MiddlewareHandler<E> {
  return async (c, next) => {
    let result: RateLimitResult;
    try {
      result = await limiterFor((c.env ?? {}) as { QUOTA_GUARD?: DurableObjectNamespace }).hit(`${name}:${keyOf(c)}`, budget.limit, budget.windowSeconds);
    } catch (err) {
      // A counter outage must not lock everyone out of sign-in; AI cost is protected separately (fail closed).
      console.error("rate limiter unavailable", err instanceof Error ? err.name : "unknown");
      return next();
    }
    if (!result.allowed) {
      c.header("Retry-After", String(Math.max(1, result.resetAt - nowSeconds())));
      return errorResponse(c, "rate_limited", "Too many requests, try again shortly", result.resetAt);
    }
    await next();
  };
}
