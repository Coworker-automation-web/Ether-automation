import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { nextUtcMidnight, utcDay } from "../src/lib/quota";
import { createHarness, ENCRYPTION_KEY, type Harness, sleep, until } from "./helpers/harness";
import { APP_ORIGIN } from "./helpers/world";
import { YClient } from "./helpers/yclient";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h.dispose();
});

const WS = () => h.world.publicWorkspaceId;
const body = (prompt: string, extra: Record<string, unknown> = {}) => ({ workspaceId: WS(), tool: "write", agent: "default", prompt, web: false, ...extra });

interface Parsed { events: Array<{ event: string; data: Record<string, unknown> }> }
function parseSse(text: string): Parsed {
  const events = text
    .split("\n\n")
    .filter(Boolean)
    .map((block) => {
      const [e, d] = block.split("\n");
      expect(e).toMatch(/^event: /);
      expect(d).toMatch(/^data: /);
      return { event: e!.slice(7), data: JSON.parse(d!.slice(6)) as Record<string, unknown> };
    });
  return { events };
}
/** The grammar: text* then exactly one terminal done|error, and nothing after it. */
function assertGrammar(p: Parsed): "done" | "error" {
  const last = p.events[p.events.length - 1]!;
  expect(["done", "error"]).toContain(last.event);
  expect(p.events.slice(0, -1).every((e) => e.event === "text")).toBe(true);
  return last.event as "done" | "error";
}

describe("AI generate: SSE", () => {
  it("streams text events then exactly one done, with route and usage", async () => {
    const res = await h.api("member", "POST", "/api/ai/generate", body("say hi"));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const p = parseSse(res.text);
    expect(assertGrammar(p)).toBe("done");
    expect(p.events.filter((e) => e.event === "text").map((e) => e.data.text).join("")).toBe("Hello world");
    expect(p.events.at(-1)!.data).toMatchObject({ route: "default", usage: { tokensIn: 11, tokensOut: 7 } });
    expect(res.text).not.toContain("say hi"); // the prompt is never echoed
  });

  it("a failure after the first chunk is an error event, not a done", async () => {
    const res = await h.api("member", "POST", "/api/ai/generate", body("[[err:mid]] go"));
    expect(res.status).toBe(200);
    const p = parseSse(res.text);
    expect(assertGrammar(p)).toBe("error");
    expect(p.events[0]).toMatchObject({ event: "text" });
    expect(p.events.at(-1)!.data).toMatchObject({ error: { code: "internal" } });
  });

  it("a viewer, a non-member and a bad body are refused before anything is reserved", async () => {
    expect((await h.api("viewer", "POST", "/api/ai/generate", body("x"))).status).toBe(403);
    expect((await h.api("nonMember", "POST", "/api/ai/generate", body("x"))).status).toBe(404);
    expect((await h.api("member", "POST", "/api/ai/generate", body("x", { agent: "gpt-9" }))).status).toBe(400);
    expect((await h.api(null, "POST", "/api/ai/generate", body("x"))).status).toBe(401);
  });

  it("uses the agent's configured model (a named route, never a client-supplied id)", async () => {
    await h.api("admin", "POST", "/api/ai/generate", body("hi", { agent: "fast" }));
    expect((await h.aiStats()).lastModel).toBe("gemini-3.5-flash-lite");
  });
});

describe("AI keys and key resolution", () => {
  const KEY = "good-org-key-0123456789ZZ99";
  const keyUrl = () => `/api/orgs/${h.world.orgId}/ai-keys`;

  it("never returns the key; stores ciphertext and iv only; audits without it", async () => {
    const put = await h.api("admin", "PUT", keyUrl(), { provider: "gemini", apiKey: KEY });
    expect(put.status).toBe(200);
    expect(put.json).toEqual({ keys: [{ provider: "gemini", last4: "ZZ99" }] });
    const got = await h.api("admin", "GET", keyUrl());
    expect(got.json).toEqual({ keys: [{ provider: "gemini", last4: "ZZ99" }] });
    for (const r of [put, got]) {
      expect(r.text).not.toContain(KEY);
      expect(r.text).not.toContain(KEY.slice(0, 12));
    }
    const row = await h.t.d1.prepare(`SELECT * FROM ai_keys WHERE org_id = ?1`).bind(h.world.orgId).first<Record<string, unknown>>();
    expect(Object.keys(row!).sort()).toEqual(["ciphertext", "iv", "last4", "org_id", "provider"]);
    expect(JSON.stringify(row)).not.toContain(KEY);
    const audit = await h.t.d1.prepare(`SELECT meta, target FROM audit_log WHERE action LIKE 'aikey.%'`).all<{ meta: string; target: string }>();
    expect(audit.results.length).toBeGreaterThan(0);
    expect(JSON.stringify(audit.results)).not.toContain(KEY.slice(0, 10));
    expect(ENCRYPTION_KEY).toBeTruthy();
  });

  it("is managed by an admin or a delegated executive only; the typed key is tested without being stored", async () => {
    expect((await h.api("member", "GET", keyUrl())).status).toBe(403);
    expect((await h.api("executive", "GET", keyUrl())).status).toBe(403);
    expect((await h.api("delegatedExecutive", "GET", keyUrl())).status).toBe(200);
    expect((await h.api("nonMember", "GET", keyUrl())).status).toBe(404);
    expect((await h.api("admin", "PUT", keyUrl(), { provider: "gemini", apiKey: "short" })).status).toBe(400);

    const bad = await h.api("admin", "POST", `${keyUrl()}/test`, { provider: "gemini", apiKey: "bad-key-0123456789012345" });
    expect(bad.json).toMatchObject({ ok: false });
    const good = await h.api("admin", "POST", `${keyUrl()}/test`, { provider: "gemini", apiKey: "good-typed-key-0123456789" });
    expect(good.json).toMatchObject({ ok: true });
    expect(((await h.api("admin", "GET", keyUrl())).json as { keys: Array<{ last4: string }> }).keys[0]!.last4).toBe("ZZ99"); // unchanged
    const stored = await h.api("admin", "POST", `${keyUrl()}/test`, {});
    expect(stored.json).toMatchObject({ ok: true });
  });

  it("the organisation's key is used when present, the platform key otherwise", async () => {
    await h.api("member", "POST", "/api/ai/generate", body("which key"));
    expect((await h.aiStats()).lastKeyTail).toBe("ZZ99");
    expect((await h.api("admin", "DELETE", keyUrl())).status).toBe(204);
    expect((await h.api("admin", "DELETE", keyUrl())).status).toBe(204); // idempotent
    await h.api("member", "POST", "/api/ai/generate", body("which key"));
    expect((await h.aiStats()).lastKeyTail).toBe("PLAT");
  });

  it("ai_region_blocked applies to the platform key only", async () => {
    const blocked = await h.api("member", "POST", "/api/ai/generate", body("hi"), { cf: { country: "DE" } });
    expect(blocked.status).toBe(403);
    expect(blocked.json).toMatchObject({ error: { code: "ai_region_blocked" } });
    expect((await h.api("member", "POST", "/api/ai/generate", body("hi"), { cf: { country: "US" } })).status).toBe(200);

    await h.api("admin", "PUT", keyUrl(), { provider: "gemini", apiKey: KEY });
    expect((await h.api("member", "POST", "/api/ai/generate", body("hi"), { cf: { country: "DE" } })).status).toBe(200);
    await h.api("admin", "DELETE", keyUrl());
  });
});

describe("AI: disabled and provider failures", () => {
  it("ai_disabled when neither an organisation key nor a platform key exists", async () => {
    const bare = await createHarness({ platformKey: false });
    try {
      const res = await bare.api("member", "POST", "/api/ai/generate", { workspaceId: bare.world.publicWorkspaceId, tool: "write", prompt: "hi" });
      expect(res.status).toBe(403);
      expect(res.json).toMatchObject({ error: { code: "ai_disabled" } });
    } finally {
      await bare.dispose();
    }
  });

  it("a provider quota error on the platform key becomes daily_limit (503, resetAt 00:00 UTC) and closes the shared pool", async () => {
    const fresh = await createHarness();
    try {
      const ws = fresh.world.publicWorkspaceId;
      const send = (prompt: string) => fresh.api("member", "POST", "/api/ai/generate", { workspaceId: ws, tool: "write", prompt });
      const first = await send("[[err:rate_limited]]");
      expect(first.status).toBe(503);
      expect(first.json).toMatchObject({ error: { code: "daily_limit", resetAt: nextUtcMidnight() } });
      const calls = (await fresh.aiStats()).calls;
      const second = await fresh.api("admin", "POST", "/api/ai/generate", { workspaceId: ws, tool: "write", prompt: "normal" });
      expect(second.status).toBe(503); // nobody reaches the provider until the reset
      expect((await fresh.aiStats()).calls).toBe(calls);
    } finally {
      await fresh.dispose();
    }
  });

  it("a rejected organisation key is ai_key_invalid, and a failed start refunds the reservation", async () => {
    const fresh = await createHarness();
    try {
      const ws = fresh.world.publicWorkspaceId;
      await fresh.api("admin", "PUT", `/api/orgs/${fresh.world.orgId}/ai-keys`, { provider: "gemini", apiKey: "good-org-key-0123456789ZZ99" });
      const res = await fresh.api("member", "POST", "/api/ai/generate", { workspaceId: ws, tool: "write", prompt: "[[err:invalid_key]]" });
      expect(res.status).toBe(400);
      expect(res.json).toMatchObject({ error: { code: "ai_key_invalid" } });
      const usage = await fresh.api("member", "GET", "/api/ai/usage");
      expect((usage.json as { generations: { used: number } }).generations.used).toBe(0);
    } finally {
      await fresh.dispose();
    }
  });
});

describe("AI quotas", () => {
  it("per-user daily limit: 15 succeed, the 16th is 429 ai_limit_reached with resetAt at 00:00 UTC; usage reflects it", async () => {
    const fresh = await createHarness();
    try {
      const ws = fresh.world.publicWorkspaceId;
      for (let i = 0; i < 15; i += 1) {
        const r = await fresh.api("executive", "POST", "/api/ai/generate", { workspaceId: ws, tool: "plan", prompt: `p${i}` });
        expect(r.status, `request ${i}`).toBe(200);
      }
      const over = await fresh.api("executive", "POST", "/api/ai/generate", { workspaceId: ws, tool: "plan", prompt: "one more" });
      expect(over.status).toBe(429);
      expect(over.json).toMatchObject({ error: { code: "ai_limit_reached", resetAt: nextUtcMidnight() } });

      const usage = (await fresh.api("executive", "GET", `/api/ai/usage?orgId=${fresh.world.orgId}`)).json as {
        day: string; generations: { used: number; limit: number }; orgGenerations: { used: number; limit: number }; resetAt: number;
      };
      expect(usage).toMatchObject({ day: utcDay(), generations: { used: 15, limit: 15 }, orgGenerations: { used: 15, limit: 150 }, resetAt: nextUtcMidnight() });
      // Someone else in the same org is not affected by this user's limit.
      expect((await fresh.api("member", "POST", "/api/ai/generate", { workspaceId: ws, tool: "plan", prompt: "mine" })).status).toBe(200);
      // An org the caller does not belong to is not a usage scope.
      expect((await fresh.api("member", "GET", `/api/ai/usage?orgId=01NOTMYORG00000000000000A`)).status).toBe(404);
    } finally {
      await fresh.dispose();
    }
  }, 60_000);

  it("usage aggregates are flushed to D1 in the background, not per request", async () => {
    const fresh = await createHarness();
    try {
      await fresh.api("member", "POST", "/api/ai/generate", { workspaceId: fresh.world.publicWorkspaceId, tool: "write", prompt: "count me" });
      const row = await until(async () => fresh.t.d1.prepare(`SELECT requests, tokens_in, tokens_out, model FROM ai_usage WHERE user_id = ?1`).bind(fresh.world.principals.member.userId).first<{ requests: number; tokens_in: number; tokens_out: number }>(), 6000);
      expect(row).toMatchObject({ requests: 1, tokens_in: 11, tokens_out: 7 });
    } finally {
      await fresh.dispose();
    }
  });
});

describe("QuotaGuard: counters", () => {
  const call = async (path: string, payload: unknown) => {
    const ns = await h.mf.getDurableObjectNamespace("QUOTA_GUARD");
    const res = await ns.get(ns.idFromName("global")).fetch(`https://quota.internal${path}`, { method: "POST", body: JSON.stringify(payload) });
    return (await res.json()) as Record<string, unknown>;
  };

  it("is atomic under concurrency: exactly `limit` of many parallel reservations succeed", async () => {
    const results = await Promise.all(Array.from({ length: 30 }, () => call("/reserve", { checks: [{ key: "t:conc", limit: 5, windowSeconds: 60 }] })));
    expect(results.filter((r) => r.ok === true)).toHaveLength(5);
  });

  it("is all-or-nothing across counters", async () => {
    await call("/reserve", { checks: [{ key: "t:full", limit: 1, windowSeconds: 60 }] });
    const denied = await call("/reserve", { checks: [{ key: "t:other", limit: 5, windowSeconds: 60 }, { key: "t:full", limit: 1, windowSeconds: 60 }] });
    expect(denied).toMatchObject({ ok: false, key: "t:full" });
    const peek = (await call("/peek", { keys: ["t:other"] })) as { counts: Record<string, { count: number }> };
    expect(peek.counts["t:other"]!.count).toBe(0);
  });

  it("resets when the window ends, and a refund gives the slot back", async () => {
    const check = { key: "t:reset", limit: 2, windowSeconds: 1 };
    expect((await call("/reserve", { checks: [check] })).ok).toBe(true);
    expect((await call("/reserve", { checks: [check] })).ok).toBe(true);
    const denied = await call("/reserve", { checks: [check] });
    expect(denied.ok).toBe(false);
    await sleep(1200);
    expect((await call("/reserve", { checks: [check] })).ok).toBe(true);

    const c2 = { key: "t:refund", limit: 1, windowSeconds: 60 };
    await call("/reserve", { checks: [c2] });
    await call("/refund", { keys: ["t:refund"] });
    expect((await call("/reserve", { checks: [c2] })).ok).toBe(true);
  });

  it("rejects malformed requests", async () => {
    const ns = await h.mf.getDurableObjectNamespace("QUOTA_GUARD");
    const res = await ns.get(ns.idFromName("global")).fetch("https://quota.internal/reserve", { method: "POST", body: JSON.stringify({ checks: [{ key: "x", limit: -1 }] }) });
    expect(res.status).toBe(400);
    expect((await ns.get(ns.idFromName("global")).fetch("https://quota.internal/reserve")).status).toBe(404);
  });

  it("backs the rate limiter: the 21st sign-in start from one address is a typed 429", async () => {
    let last = { status: 0, json: undefined as unknown, headers: new Headers() };
    for (let i = 0; i < 21; i += 1) last = await h.api(null, "GET", "/api/auth/google", undefined, { headers: { "cf-connecting-ip": "203.0.113.9" } });
    expect(last.status).toBe(429);
    expect(last.json).toMatchObject({ error: { code: "rate_limited" } });
    expect((last.json as { error: { resetAt: number } }).error.resetAt).toBeGreaterThan(Date.now() / 1000);
    expect(Number(last.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    // another address is unaffected
    expect((await h.api(null, "GET", "/api/auth/google", undefined, { headers: { "cf-connecting-ip": "203.0.113.10" } })).status).not.toBe(429);
  });
});

describe("AI summarize", () => {
  const sumUrl = "/api/ai/summarize";

  async function namedSnapshot(h2: Harness, ws: string, who: "member" | "admin", text: string): Promise<string> {
    const r = await h2.connect(who, ws);
    const c = new YClient(r.webSocket!);
    await until(() => c.synced);
    c.setOnly(text);
    await sleep(200);
    const res = await h2.api(who, "POST", `/api/workspaces/${ws}/history`, { title: "v" });
    c.close();
    return (res.json as { snapshot: { id: string } }).snapshot.id;
  }

  it("moves none -> pending -> done in the background, then answers from the stored summary without calling the provider", async () => {
    const fresh = await createHarness();
    try {
      const ws = fresh.world.publicWorkspaceId;
      const id = await namedSnapshot(fresh, ws, "member", "quarterly planning notes");
      const first = await fresh.api("member", "POST", sumUrl, { workspaceId: ws, snapshotId: id });
      expect(first.json).toEqual({ summary: "", summary_status: "pending" });

      const done = await until(async () => {
        const l = (await fresh.api("member", "GET", `/api/workspaces/${ws}/history`)).json as { snapshots: Array<{ id: string; summary: string | null; summary_status: string }> };
        return l.snapshots.find((s) => s.id === id && s.summary_status === "done");
      }, 6000);
      expect(done.summary).toBe("A short summary.");

      const calls = (await fresh.aiStats()).calls;
      const again = await fresh.api("admin", "POST", sumUrl, { workspaceId: ws, snapshotId: id });
      expect(again.json).toEqual({ summary: "A short summary.", summary_status: "done" });
      expect((await fresh.aiStats()).calls).toBe(calls);
    } finally {
      await fresh.dispose();
    }
  }, 30_000);

  it("a failed summary is marked failed (and may be retried); the document text is not logged or stored elsewhere", async () => {
    const fresh = await createHarness();
    try {
      const ws = fresh.world.publicWorkspaceId;
      const id = await namedSnapshot(fresh, ws, "member", "[[err:invalid_key]] secret plans");
      await fresh.api("member", "POST", sumUrl, { workspaceId: ws, snapshotId: id });
      await until(async () => (await fresh.t.d1.prepare(`SELECT summary_status s FROM snapshots WHERE id = ?1`).bind(id).first<{ s: string }>())?.s === "failed", 6000);
      const row = await fresh.t.d1.prepare(`SELECT summary FROM snapshots WHERE id = ?1`).bind(id).first<{ summary: string | null }>();
      expect(row?.summary).toBeNull();
      const retry = await fresh.api("member", "POST", sumUrl, { workspaceId: ws, snapshotId: id });
      expect(retry.json).toEqual({ summary: "", summary_status: "pending" });
    } finally {
      await fresh.dispose();
    }
  }, 30_000);

  it("denies a snapshot from another workspace or organisation", async () => {
    const fresh = await createHarness();
    try {
      const orgWs = fresh.world.publicWorkspaceId;
      const id = await namedSnapshot(fresh, orgWs, "member", "org secret");
      // The member's own personal workspace is authorised, but the snapshot does not belong to it.
      expect((await fresh.api("member", "POST", sumUrl, { workspaceId: fresh.world.personalWorkspaceId, snapshotId: id })).status).toBe(404);
      // The outsider (admin of another org) cannot reach the org workspace at all.
      expect((await fresh.api("nonMember", "POST", sumUrl, { workspaceId: orgWs, snapshotId: id })).status).toBe(404);
      // A viewer cannot start a summary (edit permission).
      expect((await fresh.api("viewer", "POST", sumUrl, { workspaceId: orgWs, snapshotId: id })).status).toBe(403);
      const status = await fresh.t.d1.prepare(`SELECT summary_status s FROM snapshots WHERE id = ?1`).bind(id).first<{ s: string }>();
      expect(status?.s).toBe("none");
    } finally {
      await fresh.dispose();
    }
  }, 30_000);
});
