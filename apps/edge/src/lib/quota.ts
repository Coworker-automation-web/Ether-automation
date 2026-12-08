import type { Env } from "../env";
import type { QuotaCheck, UsageRecord } from "../do/QuotaGuard";
import { nowSeconds } from "./time";

export type { QuotaCheck, UsageRecord };

/** One global instance: reservations across user, organisation and platform counters are atomic. */
async function call(ns: DurableObjectNamespace, path: string, body: unknown): Promise<unknown> {
  const res = await ns.get(ns.idFromName("global")).fetch(
    new Request(`https://quota.internal${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  );
  if (!res.ok) throw new Error(`quota ${path} failed`);
  return res.json();
}

export type ReserveResult = { ok: true; resetAt: number; remaining: number } | { ok: false; key: string; resetAt: number };

export const reserveQuota = async (env: Env, checks: QuotaCheck[]): Promise<ReserveResult> => (await call(env.QUOTA_GUARD, "/reserve", { checks })) as ReserveResult;
export const refundQuota = async (env: Env, keys: string[]): Promise<void> => void (await call(env.QUOTA_GUARD, "/refund", { keys }));
export const exhaustQuota = async (env: Env, check: QuotaCheck): Promise<void> => void (await call(env.QUOTA_GUARD, "/exhaust", { check }));
export const recordUsage = async (env: Env, usage: UsageRecord): Promise<void> => void (await call(env.QUOTA_GUARD, "/usage", { usage }));
export async function peekQuota(env: Env, keys: string[]): Promise<Record<string, { count: number; resetAt: number | null }>> {
  return ((await call(env.QUOTA_GUARD, "/peek", { keys })) as { counts: Record<string, { count: number; resetAt: number | null }> }).counts;
}

/** Same contract as InMemoryRateLimiter, backed by the QuotaGuard Durable Object. */
export async function hitQuota(ns: DurableObjectNamespace, key: string, limit: number, windowSeconds: number) {
  const r = (await call(ns, "/reserve", { checks: [{ key: `rl:${key}`, limit, windowSeconds }] })) as ReserveResult;
  return { allowed: r.ok, remaining: r.ok ? r.remaining : 0, resetAt: r.resetAt };
}

// ---- UTC day helpers: daily counters reset at 00:00 UTC ----
export const utcDay = (now: number = nowSeconds()): string => new Date(now * 1000).toISOString().slice(0, 10);
export const nextUtcMidnight = (now: number = nowSeconds()): number => (Math.floor(now / 86400) + 1) * 86400;
