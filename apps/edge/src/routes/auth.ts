import { updateProfileResponseSchema, updateProfileSchema, meResponseSchema } from "@ether/shared";
import { and, eq } from "drizzle-orm";
import type { Context, Handler } from "hono";
import { createDb } from "../db";
import { memberships, orgs, users, workspaces } from "../db/schema";
import { auditInsert } from "../lib/audit";
import { fromBase64Url, randomSecret, timingSafeEqual, toBase64Url } from "../lib/crypto";
import {
  buildAuthUrl,
  exchangeCode,
  GoogleError,
  newPkceVerifier,
  pkceChallenge,
  verifyIdToken,
  type GoogleDeps,
} from "../lib/google";
import { errorResponse } from "../lib/http";
import { ulid } from "../lib/ids";
import { parseJson } from "../lib/validate";
import type { AppEnv } from "../lib/rbac";
import {
  clearSessionCookie,
  createSession,
  purgeExpiredSessions,
  readSessionToken,
  revokeSession,
  sessionCookie,
} from "../lib/session";
import { nowSeconds } from "../lib/time";

export interface AuthDeps extends GoogleDeps {
  /** Chance (0..1) that a successful login also purges expired sessions. */
  purgeProbability: number;
}

export const defaultAuthDeps = (): AuthDeps => ({ fetch: (...a) => fetch(...a), now: nowSeconds, purgeProbability: 0.01 });

/** Short-lived __Host- cookie carrying the PKCE verifier, state, nonce and the post-login path. */
export const FLOW_COOKIE = "__Host-ether_oauth";
const FLOW_TTL_SECONDS = 600;

/** Failure codes the login page may receive in /login?error=<code>. Never provider text. */
export type LoginErrorCode = "access_denied" | "invalid_state" | "auth_failed" | "email_unverified";

interface Flow {
  s: string;
  v: string;
  n: string;
  x: string;
}

const flowCookie = (f: Flow): string =>
  `${FLOW_COOKIE}=${toBase64Url(new TextEncoder().encode(JSON.stringify(f)))}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${FLOW_TTL_SECONDS}`;
const clearFlowCookie = (): string => `${FLOW_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`;

function readFlow(cookieHeader: string | undefined): Flow | null {
  const raw = cookieHeader
    ?.split(";")
    .map((p) => p.trim())
    .find((p) => p.startsWith(`${FLOW_COOKIE}=`))
    ?.slice(FLOW_COOKIE.length + 1);
  if (!raw || raw.length > 1024) return null;
  try {
    const f: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(raw)));
    if (typeof f !== "object" || f === null) return null;
    const { s, v, n, x } = f as Record<string, unknown>;
    return typeof s === "string" && typeof v === "string" && typeof n === "string" && typeof x === "string" ? { s, v, n, x } : null;
  } catch {
    return null;
  }
}

/** Same-site paths only. Anything else (absolute URLs, //host, backslashes, control chars) becomes /app. */
export function safeNext(next: string | undefined | null): string {
  const fallback = "/app";
  if (!next || next.length > 200 || !next.startsWith("/") || next.startsWith("//")) return fallback;
  // eslint-disable-next-line no-control-regex
  if (/[\\\u0000-\u001f\u007f]/.test(next)) return fallback;
  try {
    const u = new URL(next, "https://placeholder.invalid");
    if (u.origin !== "https://placeholder.invalid" || u.pathname.startsWith("/api/")) return fallback;
    return u.pathname + u.search;
  } catch {
    return fallback;
  }
}

const siteOrigin = (appOrigin: string): string => new URL(appOrigin).origin;

function config(c: Context<AppEnv>): { clientId: string; clientSecret: string; origin: string; redirectUri: string } | null {
  const { GOOGLE_CLIENT_ID: clientId, GOOGLE_CLIENT_SECRET: clientSecret, APP_ORIGIN } = c.env;
  if (!clientId || !clientSecret) return null;
  let origin: string;
  try {
    origin = siteOrigin(APP_ORIGIN);
  } catch {
    return null;
  }
  return { clientId, clientSecret, origin, redirectUri: `${origin}/api/auth/google/callback` };
}

const notConfigured = (c: Context<AppEnv>): Response => errorResponse(c, "internal", "Sign-in is not available");

function fail(c: Context<AppEnv>, origin: string, code: LoginErrorCode): Response {
  c.header("Set-Cookie", clearFlowCookie(), { append: true });
  c.header("Cache-Control", "no-store");
  return c.redirect(`${origin}/login?error=${code}`, 302);
}

export function authHandlers(deps: AuthDeps) {
  const start: Handler<AppEnv> = async (c) => {
    const cfg = config(c);
    if (!cfg) return notConfigured(c);
    const flow: Flow = { s: randomSecret(16), v: newPkceVerifier(), n: randomSecret(16), x: safeNext(c.req.query("next")) };
    c.header("Set-Cookie", flowCookie(flow), { append: true });
    c.header("Cache-Control", "no-store");
    return c.redirect(
      buildAuthUrl({ clientId: cfg.clientId, redirectUri: cfg.redirectUri, state: flow.s, nonce: flow.n, challenge: await pkceChallenge(flow.v) }),
      302,
    );
  };

  const callback: Handler<AppEnv> = async (c) => {
    const cfg = config(c);
    if (!cfg) {
      c.header("Set-Cookie", clearFlowCookie(), { append: true });
      return notConfigured(c);
    }
    const flow = readFlow(c.req.header("cookie"));
    const state = c.req.query("state");
    const code = c.req.query("code");

    if (c.req.query("error")) return fail(c, cfg.origin, "access_denied");
    if (!flow || !state || !timingSafeEqual(state, flow.s)) return fail(c, cfg.origin, "invalid_state");
    if (!code || code.length > 2048) return fail(c, cfg.origin, "auth_failed");

    let profile;
    try {
      const idToken = await exchangeCode(deps, { clientId: cfg.clientId, clientSecret: cfg.clientSecret, redirectUri: cfg.redirectUri, code, verifier: flow.v });
      profile = await verifyIdToken(deps, idToken, { clientId: cfg.clientId, nonce: flow.n });
    } catch (err) {
      // Log the reason code only (never tokens or provider bodies).
      console.error("google sign-in failed", err instanceof GoogleError ? err.reason : "unexpected");
      return fail(c, cfg.origin, "auth_failed");
    }
    if (!profile.emailVerified) return fail(c, cfg.origin, "email_unverified");

    const db = createDb(c.env.DB);
    let user = await db.select().from(users).where(eq(users.googleSub, profile.sub)).get();
    if (!user) {
      await db.insert(users).values({ id: ulid(), googleSub: profile.sub, email: profile.email, name: profile.name, picture: profile.picture }).onConflictDoNothing();
      user = await db.select().from(users).where(eq(users.googleSub, profile.sub)).get();
    } else if (user.email !== profile.email || user.name !== profile.name || user.picture !== profile.picture) {
      await db.update(users).set({ email: profile.email, name: profile.name, picture: profile.picture }).where(eq(users.id, user.id));
    }
    if (!user) return fail(c, cfg.origin, "auth_failed");

    const now = deps.now();
    const session = await createSession(db, user.id, now);
    await auditInsert(db, { actorId: user.id, action: "auth.login", target: user.id });
    if (Math.random() < deps.purgeProbability) {
      const purge = purgeExpiredSessions(db, now).catch(() => undefined);
      try {
        c.executionCtx.waitUntil(purge);
      } catch {
        await purge; // no execution context (tests): finish inline
      }
    }

    c.header("Set-Cookie", sessionCookie(session.token), { append: true });
    c.header("Set-Cookie", clearFlowCookie(), { append: true });
    c.header("Cache-Control", "no-store");
    return c.redirect(`${cfg.origin}${safeNext(flow.x)}`, 302);
  };

  const logout: Handler<AppEnv> = async (c) => {
    const db = createDb(c.env.DB);
    const token = readSessionToken(c.req.header("cookie"));
    if (token) await revokeSession(db, token);
    await auditInsert(db, { actorId: c.get("userId"), action: "auth.logout", target: c.get("userId") });
    c.header("Set-Cookie", clearSessionCookie(), { append: true });
    return c.body(null, 204);
  };

  return { start, callback, logout };
}

// ---- /api/me and /api/profile ----

export const me: Handler<AppEnv> = async (c) => {
  const db = createDb(c.env.DB);
  const userId = c.get("userId");
  // One round trip: the user row and every active membership with its org and Public Workspace.
  const [userRows, memberRows] = await db.batch([
    db.select({ id: users.id, email: users.email, name: users.name, picture: users.picture }).from(users).where(eq(users.id, userId)),
    db
      .select({
        orgId: memberships.orgId,
        orgName: orgs.name,
        role: memberships.role,
        publicWorkspaceId: workspaces.id,
        aiKeyDelegated: memberships.aiKeyDelegated,
      })
      .from(memberships)
      .innerJoin(orgs, eq(orgs.id, memberships.orgId))
      .innerJoin(workspaces, and(eq(workspaces.orgId, memberships.orgId), eq(workspaces.scope, "organisation")))
      .where(and(eq(memberships.userId, userId), eq(memberships.status, "active")))
      .orderBy(memberships.joinedAt),
  ]);
  const user = userRows[0];
  if (!user) return errorResponse(c, "unauthenticated", "Sign in required");
  return c.json(meResponseSchema.parse({ user, memberships: memberRows }));
};

export const updateProfile: Handler<AppEnv> = async (c) => {
  const body = await parseJson(c, updateProfileSchema);
  if (!body.ok) return body.res;
  const db = createDb(c.env.DB);
  const userId = c.get("userId"); // the session's user, never an id from the client
  const [updated] = await db.batch([
    db.update(users).set({ name: body.data.name }).where(eq(users.id, userId)).returning({ id: users.id, email: users.email, name: users.name, picture: users.picture }),
    auditInsert(db, { actorId: userId, action: "profile.update", target: userId }),
  ]);
  const user = updated[0];
  if (!user) return errorResponse(c, "unauthenticated", "Sign in required");
  return c.json(updateProfileResponseSchema.parse({ user }));
};
