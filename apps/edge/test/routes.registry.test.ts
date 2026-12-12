import { API_ROUTES, PERMISSIONS } from "@ether/shared";
import { Hono } from "hono";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { InMemoryRateLimiter, setRateLimiter } from "../src/lib/rate-limit";
import type { AppEnv } from "../src/lib/rbac";
import { INFRA_ROUTES, ROUTES, assertRegistry, mountRoutes, routeKey, type RouteDecl } from "../src/routes/_registry";
import { createTestDb, type TestDb } from "./helpers/db";
import { unmountedRoutes, unregisteredRoutes } from "./helpers/routes";
import { type World, buildWorld, callRoute, envFor, errorCodeOf } from "./helpers/world";

let t: TestDb;
let w: World;
beforeAll(async () => {
  t = await createTestDb();
  w = await buildWorld(t);
}, 60_000);
afterAll(async () => {
  await t.dispose();
});

describe("registry vs the shared contract", () => {
  it("declares every route in API_ROUTES with the same action, and nothing else but infra routes", () => {
    const shared = new Map(API_ROUTES.map((r) => [routeKey(r), r.action]));
    const registry = new Map(ROUTES.map((r) => [routeKey(r), r.action]));
    const missing = [...shared.keys()].filter((k) => !registry.has(k));
    expect(missing, `routes in @ether/shared API_ROUTES but not in the registry`).toEqual([]);
    const extra = [...registry.keys()].filter((k) => !shared.has(k));
    expect(extra.sort(), "registry routes that are not in API_ROUTES must be allow-listed infra routes").toEqual([...INFRA_ROUTES].sort());
    for (const [k, action] of shared) expect(registry.get(k), k).toBe(action);
  });

  it("uses every action in the permission table", () => {
    const used = new Set(ROUTES.map((r) => r.action));
    for (const a of Object.keys(PERMISSIONS)) expect(used.has(a as never), `no route uses ${a}`).toBe(true);
  });

  it("is internally valid", () => {
    expect(() => assertRegistry(ROUTES)).not.toThrow();
  });
});

describe("the live app serves exactly the registry", () => {
  it("has no route mounted outside the registry, and every registry entry is mounted", () => {
    const app = createApp();
    expect(unregisteredRoutes(app)).toEqual([]);
    expect(unmountedRoutes(app)).toEqual([]);
  });

  it("the check fails when a route is bolted on outside the registry (any method, any path)", () => {
    const app = createApp();
    app.get("/api/debug", (c) => c.text("hi"));
    app.post("/api/orgs/:orgId/secret", (c) => c.text("hi"));
    app.get("/admin", (c) => c.text("hi"));
    expect(unregisteredRoutes(app).sort()).toEqual(["GET /admin", "GET /api/debug", "POST /api/orgs/:orgId/secret"]);
  });

  it("the check fails when a declared route is not mounted", () => {
    const app = new Hono<AppEnv>();
    expect(unmountedRoutes(app)).toHaveLength(ROUTES.length);
  });

  it("answers unknown API paths and methods with the same 404 whether or not you are signed in", async () => {
    const app = createApp();
    const env = envFor(t);
    const unauth = await app.request("/api/orgs/x/nothing", {}, env);
    const authed = await app.request("/api/orgs/x/nothing", { headers: { cookie: w.principals.admin.cookie } }, env);
    expect(unauth.status).toBe(404);
    expect(authed.status).toBe(404);
    expect(await unauth.json()).toEqual(await authed.json());
    const wrongMethod = await app.request("/api/me", { method: "OPTIONS", headers: { origin: "https://ether.test" } }, env);
    expect(wrongMethod.status).toBe(404);
  });
});

describe("registration refuses misdeclared routes", () => {
  const ok: RouteDecl = { method: "GET", path: "/api/orgs/:orgId/members", action: "members.list" };
  const reject = (r: RouteDecl[], message: RegExp) => expect(() => mountRoutes(new Hono<AppEnv>(), r)).toThrow(message);

  it("org action without :orgId", () => reject([{ ...ok, path: "/api/orgs/members" }], /needs :orgId/));
  it("workspace action on a GET without :workspaceId", () => reject([{ method: "GET", path: "/api/x", action: "history.list" }], /:workspaceId/));
  it("self action that takes a user id", () => reject([{ method: "PATCH", path: "/api/profile/:userId", action: "profile.update" }], /must not take a user id/));
  it("duplicate routes", () => reject([ok, ok], /declared twice/));
  it("paths outside /api/", () => reject([{ ...ok, path: "/orgs/:orgId/members" }], /under \/api\//));
  it("unknown actions", () => reject([{ ...ok, action: "nope" as never }], /unknown action/));
  it("infra routes outside the allow-list", () => reject([{ method: "GET", path: "/api/debug", action: "infra.public" }], /may be infra routes/));
});

describe("guards come from the registry, not the handler", () => {
  it("a custom handler on a guarded route still sits behind its guards", async () => {
    let reached = 0;
    const app = createApp([
      { method: "POST", path: "/api/orgs/:orgId/keys", action: "key.mint", handler: (c) => (reached++, c.json({ ok: true })) },
    ]);
    const env = envFor(t);
    const send = (cookie?: string) =>
      app.request(`/api/orgs/${w.orgId}/keys`, { method: "POST", headers: { origin: "https://ether.test", ...(cookie ? { cookie } : {}) } }, env);
    expect((await send()).status).toBe(401);
    expect((await send(w.principals.member.cookie)).status).toBe(403);
    expect((await send(w.principals.nonMember.cookie)).status).toBe(404);
    expect(reached).toBe(0);
    expect((await send(w.principals.admin.cookie)).status).toBe(200);
    expect(reached).toBe(1);
  });

  it("an exception in a handler becomes a typed 500 with no message or stack", async () => {
    const app = createApp([
      { method: "GET", path: "/api/me", action: "me.read", handler: () => { throw new Error("db password is hunter2"); } },
    ]);
    const res = await app.request("/api/me", { headers: { cookie: w.principals.admin.cookie } }, envFor(t));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).not.toContain("hunter2");
    expect(JSON.parse(text)).toEqual({ error: { code: "internal", message: "Something went wrong" } });
  });
});

describe("rate limits are attached by the registry", () => {
  const find = (action: string) => ROUTES.find((r) => r.action === action)!;

  it("org.join is limited per user (10 per 10 minutes)", async () => {
    setRateLimiter(new InMemoryRateLimiter());
    const app = createApp();
    const env = envFor(t);
    const r = find("org.join");
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await callRoute(app, env, r, { cookie: w.principals.viewer.cookie, workspaceId: w.publicWorkspaceId, orgId: w.orgId })).status);
    expect(statuses.slice(0, 10).every((s) => s !== 429)).toBe(true); // the handler answers (key_invalid for an empty body)
    expect(statuses[10]).toBe(429);
    // Another user is unaffected.
    expect((await callRoute(app, env, r, { cookie: w.principals.member.cookie, workspaceId: w.publicWorkspaceId, orgId: w.orgId })).status).not.toBe(429);
  });

  it("auth.start is limited per IP and answers with a typed 429", async () => {
    setRateLimiter(new InMemoryRateLimiter());
    const app = createApp();
    const env = envFor(t);
    const hit = () => app.request("/api/auth/google", { headers: { "cf-connecting-ip": "203.0.113.9" } }, env);
    for (let i = 0; i < 20; i++) expect((await hit()).status).not.toBe(429);
    const res = await hit();
    expect(res.status).toBe(429);
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThanOrEqual(1);
    const body = await res.json();
    expect(errorCodeOf(body)).toBe("rate_limited");
    expect((body as { error: { resetAt: number } }).error.resetAt).toBeGreaterThan(0);
    const other = await app.request("/api/auth/google", { headers: { "cf-connecting-ip": "203.0.113.10" } }, env);
    expect(other.status).not.toBe(429);
  });

  it("every limited route is public-auth, join, AI or the AI-key test", () => {
    const limited = ROUTES.filter((r) => r.rateLimit).map((r) => r.action).sort();
    expect(limited).toEqual(["ai.run", "ai.summarize", "aikey.manage", "auth.callback", "auth.start", "chat.send", "org.join"]);
  });
});
