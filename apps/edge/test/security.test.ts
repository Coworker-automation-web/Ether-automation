import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { Env } from "../src/env";
import { createHarness, type Harness } from "./helpers/harness";
import { cookieValue, type Person, signInThroughGoogle } from "./helpers/signin";
import { APP_ORIGIN } from "./helpers/world";
import { YClient } from "./helpers/yclient";

let h: Harness;
let ada: Person;
let sessionLine = "";
let flowLine = "";
let callbackRes: { headers: { getSetCookie(): string[] } };
let orgId = "";
let wsId = "";
const SECRETS = { prompt: "ZZ-PROMPT-CANARY-91", doc: "ZZ-DOCUMENT-CANARY-77", orgKey: "good-org-key-CANARY-0123456789", roleKey: "" };

beforeAll(async () => {
  h = await createHarness();
  const s = await signInThroughGoogle(h, "ada", "Ada Lovelace");
  ada = s.person;
  sessionLine = s.sessionLine;
  flowLine = s.flowLine;
  callbackRes = s.callback;
}, 60_000);
afterAll(async () => {
  await h.dispose();
});

const call = async (method: string, path: string, opts: { body?: unknown; headers?: Record<string, string>; cookie?: string | null; manual?: boolean } = {}) => {
  const headers: Record<string, string> = { origin: APP_ORIGIN, ...(opts.headers ?? {}) };
  if (opts.cookie !== null) headers.cookie = opts.cookie ?? ada.cookie;
  if (opts.body !== undefined) headers["content-type"] = "application/json";
  const res = await h.mf.dispatchFetch(`${APP_ORIGIN}${path}`, { method, headers, ...(opts.manual ? { redirect: "manual" as const } : {}), ...(opts.body !== undefined ? { body: typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body) } : {}) });
  const text = await res.text();
  return { res: res as unknown as Response, text, status: res.status };
};

describe("cookies", () => {
  const attrs = (line: string) => line.split(";").map((s) => s.trim());
  it("the session cookie is __Host-, HttpOnly, Secure, SameSite=Lax, Path=/, no Domain, 30 days at most", () => {
    const a = attrs(sessionLine);
    expect(a[0]).toMatch(/^__Host-ether_session=.{20,}$/);
    expect(a).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]));
    expect(a.some((x) => /^domain=/i.test(x))).toBe(false);
    const maxAge = Number(a.find((x) => x.startsWith("Max-Age="))!.split("=")[1]);
    expect(maxAge).toBeLessThanOrEqual(30 * 86400);
    expect(maxAge).toBeGreaterThan(0);
  });

  it("the OAuth flow cookie has the same protections and is cleared when the callback finishes", () => {
    const a = attrs(flowLine);
    expect(a[0]).toMatch(/^__Host-ether_oauth=/);
    expect(a).toEqual(expect.arrayContaining(["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]));
    expect(Number(a.find((x) => x.startsWith("Max-Age="))!.split("=")[1])).toBeLessThanOrEqual(600);
    const cleared = cookieValue(callbackRes.headers.getSetCookie(), "__Host-ether_oauth")!;
    expect(cleared).toMatch(/Max-Age=0/);
  });

  it("only a hash of the session token is stored", async () => {
    const rows = await h.t.d1.prepare(`SELECT * FROM sessions`).all<Record<string, unknown>>();
    expect(rows.results.length).toBeGreaterThan(0);
    expect(JSON.stringify(rows.results)).not.toContain(ada.token);
  });

  it("logout expires the cookie with the same attributes, and the old token stops working", async () => {
    const s = await signInThroughGoogle(h, "temp", "Temp User");
    const out = await call("POST", "/api/auth/logout", { cookie: s.person.cookie });
    expect(out.status).toBe(204);
    const line = cookieValue(out.res.headers.getSetCookie(), "__Host-ether_session")!;
    expect(line).toMatch(/Max-Age=0/);
    expect(line).toMatch(/HttpOnly/);
    expect((await call("GET", "/api/me", { cookie: s.person.cookie })).status).toBe(401);
  });
});

describe("security headers on every kind of response", () => {
  const required = (res: { headers: Headers }, path: string) => {
    expect(res.headers.get("strict-transport-security"), path).toMatch(/max-age=\d+/);
    expect(res.headers.get("x-content-type-options"), path).toBe("nosniff");
    expect(res.headers.get("x-frame-options"), path).toBe("DENY");
    expect(res.headers.get("content-security-policy"), path).toContain("default-src 'none'");
    expect(res.headers.get("referrer-policy"), path).toBeTruthy();
    expect(res.headers.get("cache-control"), path).toMatch(/no-store|no-cache/);
    expect(res.headers.get("access-control-allow-origin"), path).toBeNull(); // same-origin only: no CORS, ever
  };

  it("200, 400, 401, 403, 404 and 429 JSON responses, and the SSE stream", async () => {
    const ok = await call("GET", "/api/health", { cookie: null });
    const bad = await call("POST", "/api/orgs", { body: { name: "x" } }); // too short: 400
    const noSession = await call("GET", "/api/me", { cookie: null });
    const wrongOrigin = await call("POST", "/api/orgs", { body: { name: "Valid Name" }, headers: { origin: "https://evil.example" } });
    const missing = await call("GET", "/api/nope");
    expect([ok.status, bad.status, noSession.status, wrongOrigin.status, missing.status]).toEqual([200, 400, 401, 403, 404]);
    [ok, bad, noSession, wrongOrigin, missing].forEach((r, i) => required(r.res, `case ${i}`));

    const created = await call("POST", "/api/orgs", { body: { name: "Security Org" } });
    const org = (JSON.parse(created.text) as { org: { id: string; publicWorkspaceId: string } }).org;
    orgId = org.id;
    wsId = org.publicWorkspaceId;
    const sse = await call("POST", "/api/ai/generate", { body: { workspaceId: wsId, tool: "write", prompt: SECRETS.prompt } });
    expect(sse.res.headers.get("content-type")).toContain("text/event-stream");
    required(sse.res, "sse");

    let limited = { status: 0, res: undefined as unknown as Response };
    for (let i = 0; i < 25; i += 1) limited = await call("GET", "/api/auth/google", { cookie: null, headers: { "cf-connecting-ip": "198.51.100.77" }, manual: true }) as never;
    expect(limited.status).toBe(429);
    required(limited.res, "429");
  });

  it("a refused WebSocket upgrade carries them too", async () => {
    const res = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/ws/${wsId}`, { headers: { origin: APP_ORIGIN, upgrade: "websocket" } });
    expect(res.status).toBe(401);
    required(res as unknown as { headers: Headers }, "ws 401");
  });
});

describe("nothing outside the registry", () => {
  it("unknown API paths and methods are plain 404s with the standard error body", async () => {
    for (const [method, path] of [["GET", "/api/admin"], ["POST", "/api/me"], ["DELETE", "/api/orgs"], ["GET", "/api/../etc/passwd"], ["GET", "/internal/notify"], ["POST", "/internal/restore"], ["GET", "/ws"], ["GET", "/__test"]] as const) {
      const r = await call(method, path);
      expect(r.status, `${method} ${path}`).toBe(404);
      expect(JSON.parse(r.text)).toEqual({ error: { code: "not_found", message: "Not found" } });
    }
  });

  it("a cross-site preflight gets no CORS grant", async () => {
    const r = await call("OPTIONS", "/api/me", { cookie: null, headers: { origin: "https://evil.example", "access-control-request-method": "GET" } });
    expect(r.res.headers.get("access-control-allow-origin")).toBeNull();
    expect(r.res.headers.get("access-control-allow-methods")).toBeNull();
    expect([403, 404]).toContain(r.status);
  });
});

describe("limits", () => {
  it("an oversized JSON body is refused before parsing", async () => {
    const r = await call("POST", "/api/orgs", { body: JSON.stringify({ name: "a".repeat(200_000) }) });
    expect(r.status).toBe(413);
    expect(JSON.parse(r.text)).toMatchObject({ error: { code: "payload_too_large" } });
  });

  it("a prompt above the cap is a validation error", async () => {
    const r = await call("POST", "/api/ai/generate", { body: { workspaceId: wsId, tool: "write", prompt: "x".repeat(8001) } });
    expect(r.status).toBe(400);
  });

  it("guessing role keys is throttled: the 11th attempt in the window is 429", async () => {
    let last = 0;
    for (let i = 0; i < 11; i += 1) last = (await call("POST", "/api/orgs/join", { body: { roleKey: "ETH-AAAA-BBBB-CCCC-DDDD-EEEE" } })).status;
    expect(last).toBe(429);
  });
});

describe("errors reveal nothing", () => {
  it("a validation error does not echo the submitted value", async () => {
    const r = await call("POST", "/api/orgs", { body: { name: "canary-echo".repeat(40), extra: "canary-echo" } });
    expect(r.status).toBe(400);
    expect(r.text).not.toContain("canary-echo");
    const bad = await call("POST", "/api/orgs", { body: "{not json canary-echo" });
    expect(bad.status).toBe(400);
    expect(bad.text).not.toContain("canary-echo");
  });

  it("an unexpected exception is a fixed, generic 500 (no name, message or stack)", async () => {
    const app = createApp();
    const env = { APP_ORIGIN } as unknown as Env; // no DB binding: the session lookup throws
    const res = await app.request("/api/me", { headers: { origin: APP_ORIGIN, cookie: "__Host-ether_session=anything" } }, env);
    expect(res.status).toBe(500);
    const body = await res.text();
    expect(JSON.parse(body)).toEqual({ error: { code: "internal", message: "Something went wrong" } });
    expect(body).not.toMatch(/TypeError|undefined|prepare|stack|at \w+/);
  });
});

describe("secrets never reach logs, audit rows or the database in clear", () => {
  it("runs a full session of sensitive actions, then scans everything", async () => {
    // role key, AI key, a document, a prompt, a failing provider token with a revealing message
    const minted = JSON.parse((await call("POST", `/api/orgs/${orgId}/keys`, { body: { role: "member" } })).text) as { key: string };
    SECRETS.roleKey = minted.key;
    await call("PUT", `/api/orgs/${orgId}/ai-keys`, { body: { provider: "gemini", apiKey: SECRETS.orgKey } });
    const r = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/ws/${wsId}`, { headers: { origin: APP_ORIGIN, upgrade: "websocket", cookie: ada.cookie } });
    r.webSocket!.accept();
    const c = new YClient(r.webSocket!);
    await new Promise((res) => setTimeout(res, 300));
    c.addParagraph(SECRETS.doc);
    await new Promise((res) => setTimeout(res, 300));
    const named = JSON.parse((await call("POST", `/api/workspaces/${wsId}/history`, { body: { title: "Canary version" } })).text) as { snapshot: { id: string } };
    await call("POST", "/api/ai/summarize", { body: { workspaceId: wsId, snapshotId: named.snapshot.id } });
    await call("POST", "/api/ai/generate", { body: { workspaceId: wsId, tool: "write", prompt: `${SECRETS.prompt} [[err:mid]]` } });
    await call("POST", "/api/ai/generate", { body: { workspaceId: wsId, tool: "write", prompt: "[[err:invalid_key]]" } });
    c.close();
    // a sign-in whose provider exchange fails with a descriptive error body
    const start = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/auth/google`, { redirect: "manual" });
    const loc = new URL(start.headers.get("location")!);
    await h.mf.dispatchFetch(`${APP_ORIGIN}/__test/google/token`, { method: "POST", body: JSON.stringify({ sub: "x", email: "x@example.com", nonce: loc.searchParams.get("nonce"), fail: true }) });
    const fail = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/auth/google/callback?code=c&state=${loc.searchParams.get("state")}`, { redirect: "manual", headers: { cookie: cookieValue(start.headers.getSetCookie(), "__Host-ether_oauth")!.split(";")[0]! } });
    expect(fail.headers.get("location")).toMatch(/\/login\?error=auth_failed$/);
    expect(fail.headers.get("location")).not.toContain("provider");
    await new Promise((res) => setTimeout(res, 800));

    const logs = h.logs.join("\n");
    const audit = JSON.stringify((await h.t.d1.prepare(`SELECT * FROM audit_log`).all()).results);
    const usage = JSON.stringify((await h.t.d1.prepare(`SELECT * FROM ai_usage`).all()).results);
    const keys = JSON.stringify((await h.t.d1.prepare(`SELECT * FROM ai_keys`).all()).results);
    const roleKeys = JSON.stringify((await h.t.d1.prepare(`SELECT * FROM role_keys`).all()).results);
    const hay = { logs, audit, usage };
    const needles = [SECRETS.prompt, SECRETS.doc, SECRETS.orgKey, SECRETS.roleKey, ada.token, "secret provider text", "Canary version", "platform-key-aaaaaaaaaaPLAT"];
    for (const [where, text] of Object.entries(hay)) for (const n of needles) expect(text.includes(n), `${where} contains a secret`).toBe(false);
    for (const n of [SECRETS.orgKey, SECRETS.roleKey]) {
      expect(keys.includes(n)).toBe(false);
      expect(roleKeys.includes(n)).toBe(false);
    }
    // the snapshot bytes are gzip: the document text is not stored in clear anywhere queryable either
    expect(audit).not.toContain("canary");
  }, 30_000);
});
