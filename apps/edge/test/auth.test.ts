import { meResponseSchema } from "@ether/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { auditLog, sessions, users } from "../src/db/schema";
import { buildRoutes } from "../src/routes/_registry";
import { FLOW_COOKIE, safeNext } from "../src/routes/auth";
import { SESSION_COOKIE } from "../src/lib/session";
import { InMemoryRateLimiter, setRateLimiter } from "../src/lib/rate-limit";
import { createTestDb, seedOrg, seedUser, type TestDb } from "./helpers/db";
import { CLIENT_ID, CLIENT_SECRET, cookieHeader, cookiesFrom, createFakeGoogle, type FakeGoogle } from "./helpers/google";
import { APP_ORIGIN } from "./helpers/world";

let t: TestDb;
let google: FakeGoogle;
let app: ReturnType<typeof createApp>;

const env = (over: Record<string, unknown> = {}) =>
  ({ DB: t.d1, APP_ORIGIN, GOOGLE_CLIENT_ID: CLIENT_ID, GOOGLE_CLIENT_SECRET: CLIENT_SECRET, ...over }) as never;

beforeAll(async () => {
  t = await createTestDb();
  google = await createFakeGoogle();
  app = createApp(buildRoutes({ fetch: google.fetch, purgeProbability: 0 }));
}, 60_000);
afterAll(async () => {
  await t.dispose();
});
beforeEach(() => {
  setRateLimiter(new InMemoryRateLimiter());
  google.nextToken = null;
  google.failToken = false;
  google.tokenRequests.length = 0;
});

interface Started {
  flow: Record<string, string>;
  state: string;
  nonce: string;
  location: URL;
}

async function start(next?: string): Promise<Started> {
  const res = await app.request(`/api/auth/google${next === undefined ? "" : `?next=${encodeURIComponent(next)}`}`, {}, env());
  expect(res.status).toBe(302);
  const location = new URL(res.headers.get("location")!);
  return { flow: cookiesFrom(res), state: location.searchParams.get("state")!, nonce: location.searchParams.get("nonce")!, location };
}

async function callback(s: Started, params: Record<string, string> = {}, e = env()) {
  const q = new URLSearchParams({ code: "auth-code", state: s.state, ...params });
  return app.request(`/api/auth/google/callback?${q}`, { headers: { cookie: cookieHeader(s.flow) } }, e);
}

async function signIn(claims: Record<string, unknown> = {}, next?: string) {
  const s = await start(next);
  google.nextToken = await google.idToken({ nonce: s.nonce, ...claims });
  const res = await callback(s);
  return { res, s, cookies: cookiesFrom(res) };
}
const errorOf = (res: Response) => new URL(res.headers.get("location")!).searchParams.get("error");

describe("GET /api/auth/google", () => {
  it("redirects to Google with PKCE S256, state, nonce and a __Host- flow cookie", async () => {
    const s = await start();
    expect(s.location.origin + s.location.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    const q = s.location.searchParams;
    expect(q.get("client_id")).toBe(CLIENT_ID);
    expect(q.get("redirect_uri")).toBe(`${APP_ORIGIN}/api/auth/google/callback`);
    expect(q.get("response_type")).toBe("code");
    expect(q.get("scope")).toBe("openid email profile");
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.get("state")!.length).toBeGreaterThanOrEqual(20);
    expect(Object.keys(s.flow)).toEqual([FLOW_COOKIE]);

    const raw = (await app.request("/api/auth/google", {}, env())).headers.getSetCookie()[0]!;
    for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/", "Max-Age=600"]) expect(raw).toContain(attr);
    expect(raw).not.toContain("Domain");
  });

  it("uses a fresh state, nonce and verifier every time", async () => {
    const a = await start();
    const b = await start();
    expect(a.state).not.toBe(b.state);
    expect(a.nonce).not.toBe(b.nonce);
  });

  it("is a typed 500 when GOOGLE_* secrets are missing", async () => {
    for (const e of [env({ GOOGLE_CLIENT_ID: undefined }), env({ GOOGLE_CLIENT_SECRET: undefined })]) {
      const res = await app.request("/api/auth/google", {}, e);
      expect(res.status).toBe(500);
      expect(await res.json()).toEqual({ error: { code: "internal", message: "Sign-in is not available" } });
    }
  });
});

describe("safeNext (no open redirects)", () => {
  it.each([
    ["/app", "/app"],
    ["/app/workspace/abc?tab=history", "/app/workspace/abc?tab=history"],
    [undefined, "/app"],
    ["", "/app"],
    ["https://evil.example/", "/app"],
    ["//evil.example", "/app"],
    ["/\\evil.example", "/app"],
    ["\\\\evil.example", "/app"],
    ["/%0d%0aSet-Cookie:x=1", "/%0d%0aSet-Cookie:x=1"], // percent-encoded stays inert inside the path
    ["/app\r\nSet-Cookie: x=1", "/app"],
    ["javascript:alert(1)", "/app"],
    ["/api/auth/logout", "/app"],
    ["/" + "a".repeat(300), "/app"],
  ])("%j -> %j", (input, expected) => {
    expect(safeNext(input as string | undefined)).toBe(expected);
  });
});

describe("GET /api/auth/google/callback", () => {
  it("happy path: creates the user, a session (hash only) and redirects to /app", async () => {
    const { res, cookies } = await signIn();
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(`${APP_ORIGIN}/app`);
    expect(Object.keys(cookies)).toEqual([SESSION_COOKIE]); // the flow cookie was cleared
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${FLOW_COOKIE}=;`) && c.includes("Max-Age=0"))).toBe(true);
    const sessionLine = res.headers.getSetCookie().find((c) => c.startsWith(SESSION_COOKIE))!;
    for (const attr of ["HttpOnly", "Secure", "SameSite=Lax", "Path=/"]) expect(sessionLine).toContain(attr);

    const user = await t.db.select().from(users).where(eq(users.googleSub, "google-sub-1")).get();
    expect(user).toMatchObject({ email: "ada@example.com", name: "Ada Lovelace", picture: "https://lh3.googleusercontent.com/a/ada" });
    const rows = await t.db.select().from(sessions).where(eq(sessions.userId, user!.id));
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows)).not.toContain(cookies[SESSION_COOKIE]!);

    const audit = await t.db.select().from(auditLog).where(eq(auditLog.actorId, user!.id));
    expect(audit.map((a) => a.action)).toContain("auth.login");
    expect(JSON.stringify(audit)).not.toContain("ada@example.com");
  });

  it("sends the PKCE verifier and client secret to the token endpoint, never the id_token", async () => {
    await signIn();
    const posted = google.tokenRequests.at(-1)!;
    expect(posted.get("grant_type")).toBe("authorization_code");
    expect(posted.get("client_secret")).toBe(CLIENT_SECRET);
    expect(posted.get("redirect_uri")).toBe(`${APP_ORIGIN}/api/auth/google/callback`);
    expect(posted.get("code")).toBe("auth-code");
    expect(posted.get("code_verifier")!.length).toBeGreaterThanOrEqual(43);
  });

  it("signing in again reuses the user and updates changed profile fields only", async () => {
    await signIn({ name: "Ada L." });
    await signIn({ name: "Ada L." });
    const all = await t.db.select().from(users).where(eq(users.googleSub, "google-sub-1"));
    expect(all).toHaveLength(1);
    expect(all[0]!.name).toBe("Ada L.");
  });

  it("honours a same-site ?next= and ignores an external one", async () => {
    expect((await signIn({ sub: "s-next-1" }, "/app/workspace/abc")).res.headers.get("location")).toBe(`${APP_ORIGIN}/app/workspace/abc`);
    for (const evil of ["https://evil.example", "//evil.example", "/\\evil.example"]) {
      expect((await signIn({ sub: "s-next-2" }, evil)).res.headers.get("location")).toBe(`${APP_ORIGIN}/app`);
    }
  });

  it("rejects a wrong or missing state without calling Google", async () => {
    const s = await start();
    google.nextToken = await google.idToken({ nonce: s.nonce });
    const before = google.tokenRequests.length;
    const wrong = await callback(s, { state: "not-the-state" });
    expect(wrong.status).toBe(302);
    expect(errorOf(wrong)).toBe("invalid_state");
    const noCookie = await callback({ ...s, flow: {} });
    expect(errorOf(noCookie)).toBe("invalid_state");
    const noState = await app.request("/api/auth/google/callback?code=x", { headers: { cookie: cookieHeader(s.flow) } }, env());
    expect(errorOf(noState)).toBe("invalid_state");
    expect(google.tokenRequests.length).toBe(before);
  });

  it("a replayed callback fails: the flow cookie is single-use", async () => {
    const s = await start();
    google.nextToken = await google.idToken({ nonce: s.nonce, sub: "s-replay" });
    const first = await callback(s);
    expect(first.headers.get("location")).toBe(`${APP_ORIGIN}/app`);
    // The browser dropped the cleared cookie; replaying the URL has no flow cookie.
    expect(errorOf(await callback({ ...s, flow: cookiesFrom(first) }))).toBe("invalid_state");
  });

  it("answers a user-denied consent with access_denied", async () => {
    const s = await start();
    const res = await app.request(`/api/auth/google/callback?error=access_denied&state=${s.state}`, { headers: { cookie: cookieHeader(s.flow) } }, env());
    expect(errorOf(res)).toBe("access_denied");
  });

  it.each([
    ["wrong audience", { aud: "someone-else" }],
    ["wrong issuer", { iss: "https://evil.example" }],
    ["expired", { exp: Math.floor(Date.now() / 1000) - 3600 }],
    ["issued in the future", { iat: Math.floor(Date.now() / 1000) + 3600 }],
    ["wrong nonce", { nonce: "another-nonce" }],
    ["missing subject", { sub: "" }],
    ["missing email", { email: undefined }],
  ])("rejects an id_token with %s", async (_label, claims) => {
    const s = await start();
    google.nextToken = await google.idToken({ nonce: s.nonce, ...claims });
    const res = await callback(s);
    expect(errorOf(res)).toBe("auth_failed");
    expect(res.headers.getSetCookie().some((c) => c.startsWith(SESSION_COOKIE))).toBe(false);
  });

  it("rejects a forged signature, an unknown kid, and alg=none", async () => {
    const s = await start();
    const other = (await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign"])) as CryptoKeyPair;
    for (const token of [
      await google.idToken({ nonce: s.nonce }, { key: other.privateKey }),
      await google.idToken({ nonce: s.nonce }, { kid: "unknown-kid" }),
      await google.idToken({ nonce: s.nonce }, { alg: "none" }),
      "not.a.jwt.at.all",
      "x",
    ]) {
      google.nextToken = token;
      expect(errorOf(await callback(s))).toBe("auth_failed");
    }
  });

  it("rejects an unverified email", async () => {
    const s = await start();
    google.nextToken = await google.idToken({ nonce: s.nonce, email_verified: false, sub: "s-unverified" });
    expect(errorOf(await callback(s))).toBe("email_unverified");
    expect(await t.db.select().from(users).where(eq(users.googleSub, "s-unverified"))).toHaveLength(0);
  });

  it("never echoes provider text, even when Google's token endpoint fails", async () => {
    const s = await start();
    google.failToken = true;
    const res = await callback(s);
    expect(errorOf(res)).toBe("auth_failed");
    expect(res.headers.get("location")).not.toContain("secret");
    expect(await res.text()).not.toContain("secret provider text");
  });

  it("a typed 500 when secrets are missing", async () => {
    const s = await start();
    const res = await callback(s, {}, env({ GOOGLE_CLIENT_SECRET: undefined }));
    expect(res.status).toBe(500);
  });

  it("caches Google's keys: two sign-ins fetch the JWKS once", async () => {
    const g2 = await createFakeGoogle();
    const a2 = createApp(buildRoutes({ fetch: g2.fetch, purgeProbability: 0 }));
    for (const sub of ["c1", "c2"]) {
      const r = await a2.request("/api/auth/google", {}, env());
      const loc = new URL(r.headers.get("location")!);
      g2.nextToken = await g2.idToken({ nonce: loc.searchParams.get("nonce")!, sub });
      await a2.request(`/api/auth/google/callback?code=x&state=${loc.searchParams.get("state")}`, { headers: { cookie: cookieHeader(cookiesFrom(r)) } }, env());
    }
    expect(g2.jwksFetches).toBe(1);
  });

  it("opportunistically purges expired sessions", async () => {
    const u = await seedUser(t.db);
    await t.db.insert(sessions).values({ tokenHash: "stale-token-hash", userId: u, expiresAt: 1 });
    const purging = createApp(buildRoutes({ fetch: google.fetch, purgeProbability: 1 }));
    const r = await purging.request("/api/auth/google", {}, env());
    const loc = new URL(r.headers.get("location")!);
    google.nextToken = await google.idToken({ nonce: loc.searchParams.get("nonce")!, sub: "s-purge" });
    await purging.request(`/api/auth/google/callback?code=x&state=${loc.searchParams.get("state")}`, { headers: { cookie: cookieHeader(cookiesFrom(r)) } }, env());
    expect(await t.db.select().from(sessions).where(eq(sessions.tokenHash, "stale-token-hash"))).toHaveLength(0);
  });
});

describe("session routes after sign-in", () => {
  it("GET /api/me returns a payload that parses with meResponseSchema, memberships included", async () => {
    const { cookies } = await signIn({ sub: "s-me", email: "me@example.com", name: "Me" });
    const cookie = cookieHeader(cookies);
    const first = await app.request("/api/me", { headers: { cookie } }, env());
    expect(first.status).toBe(200);
    expect(meResponseSchema.parse(await first.json())).toMatchObject({ user: { email: "me@example.com", name: "Me" }, memberships: [] });

    const user = await t.db.select().from(users).where(eq(users.googleSub, "s-me")).get();
    const { orgId, publicWorkspaceId } = await seedOrg(t.db, user!.id);
    const second = meResponseSchema.parse(await (await app.request("/api/me", { headers: { cookie } }, env())).json());
    expect(second.memberships).toEqual([{ orgId, orgName: "Org", role: "admin", publicWorkspaceId, aiKeyDelegated: false }]);
  });

  it("POST /api/auth/logout revokes the session and clears the cookie", async () => {
    const { cookies } = await signIn({ sub: "s-logout" });
    const cookie = cookieHeader(cookies);
    const res = await app.request("/api/auth/logout", { method: "POST", headers: { cookie, origin: APP_ORIGIN } }, env());
    expect(res.status).toBe(204);
    expect(res.headers.getSetCookie().some((c) => c.startsWith(`${SESSION_COOKIE}=`) && c.includes("Max-Age=0"))).toBe(true);
    expect((await app.request("/api/me", { headers: { cookie } }, env())).status).toBe(401);
    const user = await t.db.select().from(users).where(eq(users.googleSub, "s-logout")).get();
    expect((await t.db.select().from(auditLog).where(eq(auditLog.actorId, user!.id))).map((a) => a.action)).toContain("auth.logout");
  });

  it("logging out one device leaves the user's other sessions alone", async () => {
    const a = await signIn({ sub: "s-two" });
    const b = await signIn({ sub: "s-two" });
    await app.request("/api/auth/logout", { method: "POST", headers: { cookie: cookieHeader(a.cookies), origin: APP_ORIGIN } }, env());
    expect((await app.request("/api/me", { headers: { cookie: cookieHeader(b.cookies) } }, env())).status).toBe(200);
  });

  it("PATCH /api/profile changes only the session user's name", async () => {
    const a = await signIn({ sub: "s-prof-a", email: "a@example.com" });
    const b = await signIn({ sub: "s-prof-b", email: "b@example.com", name: "Bee" });
    const patch = (cookie: string, body: unknown) =>
      app.request("/api/profile", { method: "PATCH", headers: { cookie, origin: APP_ORIGIN, "content-type": "application/json" }, body: JSON.stringify(body) }, env());

    const ok = await patch(cookieHeader(a.cookies), { name: "  New Name  ", userId: "someone-else", email: "evil@example.com" });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ user: { name: "New Name", email: "a@example.com" } });
    expect((await t.db.select().from(users).where(eq(users.googleSub, "s-prof-b")).get())!.name).toBe("Bee");
    expect(b).toBeDefined();

    for (const bad of [{}, { name: "" }, { name: "x".repeat(81) }, { name: 5 }]) {
      const res = await patch(cookieHeader(a.cookies), bad);
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: { code: "validation", message: "Invalid request body" } });
    }
    expect((await app.request("/api/profile", { method: "PATCH", headers: { cookie: cookieHeader(a.cookies), origin: APP_ORIGIN, "content-type": "application/json" }, body: "{oops" }, env())).status).toBe(400);
  });
});
