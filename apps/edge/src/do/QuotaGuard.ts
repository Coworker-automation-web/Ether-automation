import { DurableObject } from "cloudflare:workers";
import type { Env } from "../env";
import { nowSeconds } from "../lib/time";

export interface QuotaCheck {
  key: string;
  limit: number;
  /** Start a fresh window of this length when there is no live counter. */
  windowSeconds?: number;
  /** ...or a window that ends at this Unix second (e.g. 00:00 UTC). One of the two is required. */
  resetAt?: number;
}

export interface UsageRecord {
  day: string;
  orgId: string;
  userId: string;
  provider: string;
  model: string;
  tokensIn: number;
  tokensOut: number;
}

export interface QuotaTiming {
  usageFlushMs: number;
  cleanupMs: number;
}
const DEFAULT_TIMING: QuotaTiming = { usageFlushMs: 10 * 60 * 1000, cleanupMs: 6 * 60 * 60 * 1000 };
const D1_CHUNK = 40;

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const isCheck = (v: unknown): v is QuotaCheck => {
  if (typeof v !== "object" || v === null) return false;
  const c = v as Partial<QuotaCheck>;
  return (
    typeof c.key === "string" && c.key.length > 0 && c.key.length <= 200 &&
    typeof c.limit === "number" && Number.isInteger(c.limit) && c.limit >= 0 &&
    ((typeof c.windowSeconds === "number" && c.windowSeconds > 0) || (typeof c.resetAt === "number" && c.resetAt > 0))
  );
};

/**
 * One instance for the whole app (`idFromName("global")`), so a reservation across user, organisation and
 * platform counters is a single synchronous transaction: all counters move or none do. Counters are
 * fixed windows (minute budgets, or "until 00:00 UTC" for daily ones). Usage aggregates are flushed to D1
 * in batches, never per request.
 */
export class QuotaGuard extends DurableObject<Env> {
  constructor(ctx: DurableObjectState, env: Env, private readonly timing: QuotaTiming = DEFAULT_TIMING) {
    super(ctx, env);
    ctx.storage.sql.exec(`CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at INTEGER NOT NULL)`);
    ctx.storage.sql.exec(
      `CREATE TABLE IF NOT EXISTS usage_agg (day TEXT NOT NULL, org_id TEXT NOT NULL, user_id TEXT NOT NULL, provider TEXT NOT NULL, model TEXT NOT NULL,
        requests INTEGER NOT NULL, tokens_in INTEGER NOT NULL, tokens_out INTEGER NOT NULL, PRIMARY KEY (day, org_id, user_id, provider, model))`,
    );
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST" || request.headers.get("upgrade") !== null) return new Response("Not found", { status: 404 });
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "bad body" }, 400);
    }
    if (typeof body !== "object" || body === null) return json({ error: "bad body" }, 400);
    const b = body as Record<string, unknown>;

    switch (new URL(request.url).pathname) {
      case "/reserve": {
        if (!Array.isArray(b.checks) || b.checks.length === 0 || b.checks.length > 8 || !b.checks.every(isCheck)) return json({ error: "bad body" }, 400);
        const result = this.reserve(b.checks);
        await this.ensureAlarm(this.timing.cleanupMs);
        return json(result);
      }
      case "/refund": {
        if (!Array.isArray(b.keys) || !b.keys.every((k) => typeof k === "string")) return json({ error: "bad body" }, 400);
        this.refund(b.keys as string[]);
        return json({ ok: true });
      }
      case "/peek": {
        if (!Array.isArray(b.keys) || b.keys.length > 8 || !b.keys.every((k) => typeof k === "string")) return json({ error: "bad body" }, 400);
        return json({ counts: this.peek(b.keys as string[]) });
      }
      case "/exhaust": {
        if (!isCheck(b.check)) return json({ error: "bad body" }, 400);
        this.exhaust(b.check);
        return json({ ok: true });
      }
      case "/usage": {
        const u = b.usage as Partial<UsageRecord> | undefined;
        if (!u || typeof u.day !== "string" || typeof u.orgId !== "string" || typeof u.userId !== "string" || typeof u.provider !== "string" || typeof u.model !== "string") {
          return json({ error: "bad body" }, 400);
        }
        this.recordUsage({ ...u, tokensIn: Math.max(0, Math.floor(Number(u.tokensIn) || 0)), tokensOut: Math.max(0, Math.floor(Number(u.tokensOut) || 0)) } as UsageRecord);
        await this.ensureAlarm(this.timing.usageFlushMs);
        return json({ ok: true });
      }
      default:
        return new Response("Not found", { status: 404 });
    }
  }

  private live(key: string, now: number): { n: number; resetAt: number } | null {
    const row = this.ctx.storage.sql.exec<{ n: number; reset_at: number }>(`SELECT n, reset_at FROM counters WHERE k = ?`, key).toArray()[0];
    return row && row.reset_at > now ? { n: row.n, resetAt: row.reset_at } : null;
  }

  /** All-or-nothing: either every counter is incremented or none is. */
  private reserve(checks: QuotaCheck[]): { ok: true; resetAt: number; remaining: number } | { ok: false; key: string; resetAt: number } {
    const now = nowSeconds();
    return this.ctx.storage.transactionSync(() => {
      const plan: Array<{ key: string; n: number; resetAt: number; limit: number }> = [];
      for (const c of checks) {
        const cur = this.live(c.key, now);
        const resetAt = cur?.resetAt ?? c.resetAt ?? now + (c.windowSeconds ?? 60);
        if ((cur?.n ?? 0) + 1 > c.limit) return { ok: false as const, key: c.key, resetAt };
        plan.push({ key: c.key, n: (cur?.n ?? 0) + 1, resetAt, limit: c.limit });
      }
      for (const p of plan) {
        this.ctx.storage.sql.exec(`INSERT INTO counters (k, n, reset_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n, reset_at = excluded.reset_at`, p.key, p.n, p.resetAt);
      }
      const first = plan[0]!;
      return { ok: true as const, resetAt: first.resetAt, remaining: Math.max(0, first.limit - first.n) };
    });
  }

  private refund(keys: string[]): void {
    this.ctx.storage.transactionSync(() => {
      for (const k of keys) this.ctx.storage.sql.exec(`UPDATE counters SET n = MAX(0, n - 1) WHERE k = ? AND reset_at > ?`, k, nowSeconds());
    });
  }

  private peek(keys: string[]): Record<string, { count: number; resetAt: number | null }> {
    const now = nowSeconds();
    const out: Record<string, { count: number; resetAt: number | null }> = {};
    for (const k of keys) {
      const cur = this.live(k, now);
      out[k] = { count: cur?.n ?? 0, resetAt: cur?.resetAt ?? null };
    }
    return out;
  }

  /** Marks a counter full until its window ends (the provider told us the platform key is out of quota). */
  private exhaust(c: QuotaCheck): void {
    const now = nowSeconds();
    const resetAt = this.live(c.key, now)?.resetAt ?? c.resetAt ?? now + (c.windowSeconds ?? 60);
    this.ctx.storage.sql.exec(`INSERT INTO counters (k, n, reset_at) VALUES (?, ?, ?) ON CONFLICT(k) DO UPDATE SET n = excluded.n, reset_at = excluded.reset_at`, c.key, c.limit, resetAt);
  }

  private recordUsage(u: UsageRecord): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO usage_agg (day, org_id, user_id, provider, model, requests, tokens_in, tokens_out) VALUES (?, ?, ?, ?, ?, 1, ?, ?)
       ON CONFLICT(day, org_id, user_id, provider, model) DO UPDATE SET requests = requests + 1, tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out`,
      u.day, u.orgId, u.userId, u.provider, u.model, u.tokensIn, u.tokensOut,
    );
  }

  private async ensureAlarm(afterMs: number): Promise<void> {
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > Date.now() + afterMs) await this.ctx.storage.setAlarm(Date.now() + afterMs);
  }

  override async alarm(): Promise<void> {
    const sql = this.ctx.storage.sql;
    sql.exec(`DELETE FROM counters WHERE reset_at <= ?`, nowSeconds());
    type Row = { day: string; org_id: string; user_id: string; provider: string; model: string; requests: number; tokens_in: number; tokens_out: number };
    const rows = sql.exec<Row>(`SELECT * FROM usage_agg`).toArray();
    let failed = false;
    for (let i = 0; i < rows.length; i += D1_CHUNK) {
      const chunk = rows.slice(i, i + D1_CHUNK);
      try {
        await this.env.DB.batch(
          chunk.map((r) =>
            this.env.DB.prepare(
              `INSERT INTO ai_usage (day, org_id, user_id, provider, model, requests, tokens_in, tokens_out) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)
               ON CONFLICT(day, org_id, user_id, provider, model) DO UPDATE SET requests = requests + excluded.requests, tokens_in = tokens_in + excluded.tokens_in, tokens_out = tokens_out + excluded.tokens_out`,
            ).bind(r.day, r.org_id, r.user_id, r.provider, r.model, r.requests, r.tokens_in, r.tokens_out),
          ),
        );
        // Subtract what was flushed; increments that arrived meanwhile stay for the next flush.
        this.ctx.storage.transactionSync(() => {
          for (const r of chunk) {
            sql.exec(
              `UPDATE usage_agg SET requests = requests - ?, tokens_in = tokens_in - ?, tokens_out = tokens_out - ? WHERE day = ? AND org_id = ? AND user_id = ? AND provider = ? AND model = ?`,
              r.requests, r.tokens_in, r.tokens_out, r.day, r.org_id, r.user_id, r.provider, r.model,
            );
          }
          sql.exec(`DELETE FROM usage_agg WHERE requests <= 0`);
        });
      } catch (err) {
        console.error("usage flush failed", err instanceof Error ? err.name : "unknown");
        failed = true;
      }
    }
    const left = sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM usage_agg`).one().n;
    if (failed || left > 0) await this.ctx.storage.setAlarm(Date.now() + (failed ? 60_000 : this.timing.usageFlushMs));
    else if (sql.exec<{ n: number }>(`SELECT COUNT(*) AS n FROM counters`).one().n > 0) await this.ctx.storage.setAlarm(Date.now() + this.timing.cleanupMs);
  }
}
