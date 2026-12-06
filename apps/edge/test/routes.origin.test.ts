import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Handler } from "hono";
import { createApp } from "../src/app";
import type { AppEnv } from "../src/lib/rbac";
import { ROUTES, routeKey, type RouteDecl } from "../src/routes/_registry";
import { createTestDb, type TestDb } from "./helpers/db";
import { APP_ORIGIN, type World, buildWorld, callRoute, envFor, errorCodeOf } from "./helpers/world";

let t: TestDb;
let w: World;
// Probe handlers: this file tests the Origin gate, and real handlers have side effects (logout would end the admin's session).
const probe: Handler<AppEnv> = (c) => c.json({ probe: true });
const app = createApp(ROUTES.map((r) => (r.handler ? { ...r, handler: probe } : r)));

beforeAll(async () => {
  t = await createTestDb();
  w = await buildWorld(t);
}, 60_000);
afterAll(async () => {
  await t.dispose();
});

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** State-changing methods and the WebSocket upgrade: the requests the Origin check must guard. */
const guarded = ROUTES.filter((r) => UNSAFE.has(r.method) || r.action === "ws.connect");

const BAD_ORIGINS: Array<[string, string | null]> = [
  ["no Origin header", null],
  ["empty Origin", ""],
  ["a foreign site", "https://evil.example"],
  ["the literal string null (sandboxed iframe)", "null"],
  ["a look-alike suffix", "https://ether.test.evil.example"],
  ["a look-alike prefix", "https://evil-ether.test"],
  ["a sub-domain", "https://app.ether.test"],
  ["the wrong scheme", "http://ether.test"],
  ["the wrong port", "https://ether.test:8443"],
  ["not a URL", "ether.test"],
];

const send = (r: RouteDecl, origin: string | null, cookie?: string) =>
  callRoute(app, envFor(t), r, { cookie, workspaceId: w.publicWorkspaceId, orgId: w.orgId, origin });

describe("state-changing requests and WebSocket upgrades need the allowed Origin", () => {
  it("covers every unsafe route and the WebSocket route", () => {
    expect(guarded.some((r) => r.action === "ws.connect")).toBe(true);
    expect(guarded.length).toBeGreaterThanOrEqual(15);
  });

  for (const r of guarded) {
    it(`${routeKey(r)}`, async () => {
      const results = await Promise.all(
        BAD_ORIGINS.flatMap(([label, origin]) => [
          // Signed in as the admin so that auth is not the reason for a rejection...
          send(r, origin, w.principals.admin.cookie).then((res) => ({ label: `${label} (admin)`, res })),
          // ...and unauthenticated, to prove the Origin check runs before the session check.
          send(r, origin).then((res) => ({ label: `${label} (anonymous)`, res })),
        ]),
      );
      const wrong = results.filter(({ res }) => res.status !== 403 || errorCodeOf(res.json) !== "bad_origin").map(({ label, res }) => `${label}: ${res.status} ${errorCodeOf(res.json) ?? ""}`);
      expect(wrong).toEqual([]);

      const allowed = await send(r, APP_ORIGIN, w.principals.admin.cookie);
      expect(errorCodeOf(allowed.json)).not.toBe("bad_origin");
    }, 60_000);
  }
});

describe("the Origin check is exact", () => {
  const post = (path: string, origin: string | null, appOrigin = APP_ORIGIN) =>
    app.request(path, { method: "POST", headers: origin === null ? {} : { origin } }, envFor(t, appOrigin));

  it("rejects unsafe requests to paths that do not exist before answering 404 (no oracle)", async () => {
    const res = await post("/api/definitely/not/a/route", null);
    expect(res.status).toBe(403);
    expect(errorCodeOf(await res.json())).toBe("bad_origin");
  });

  it("accepts the configured origin whatever trailing slash or default port APP_ORIGIN was written with", async () => {
    for (const configured of ["https://ether.test", "https://ether.test/", "https://ether.test:443", "HTTPS://ETHER.TEST"]) {
      const res = await post("/api/auth/logout", "https://ether.test", configured);
      expect(errorCodeOf(await res.json()), configured).toBe("unauthenticated"); // past the origin gate, stopped by the session guard
    }
  });

  it("a misconfigured APP_ORIGIN fails closed", async () => {
    for (const configured of ["", "not a url"]) {
      const res = await post("/api/auth/logout", "https://ether.test", configured);
      expect(res.status, configured).toBe(403);
    }
  });

  it("does not apply to reads: GET without or with a foreign Origin reaches the session guard", async () => {
    const env = envFor(t);
    for (const headers of [{} as Record<string, string>, { origin: "https://evil.example" }]) {
      const res = await app.request("/api/me", { headers }, env);
      expect(res.status).toBe(401);
      expect(errorCodeOf(await res.json())).toBe("unauthenticated");
    }
    expect((await app.request("/api/health", {}, env)).status).toBe(200);
  });

  it("treats a GET with Upgrade: websocket as an upgrade, not a read", async () => {
    const res = await app.request(`/api/ws/${w.publicWorkspaceId}`, { headers: { upgrade: "websocket", cookie: w.principals.admin.cookie } }, envFor(t));
    expect(res.status).toBe(403);
    expect(errorCodeOf(await res.json())).toBe("bad_origin");
    const ok = await app.request(`/api/ws/${w.publicWorkspaceId}`, { headers: { upgrade: "WebSocket", origin: APP_ORIGIN, cookie: w.principals.admin.cookie } }, envFor(t));
    expect(ok.status).toBe(501); // past every guard; the room itself arrives in phase 3
  });

  it("security headers are present on rejections too", async () => {
    const res = await post("/api/orgs", "https://evil.example");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});
