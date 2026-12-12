import { and, eq } from "drizzle-orm";
import type { Role } from "@ether/shared";
import type { Hono } from "hono";
import { memberships } from "../../src/db/schema";
import type { Db } from "../../src/db";
import type { Env } from "../../src/env";
import type { AppEnv } from "../../src/lib/rbac";
import { SESSION_COOKIE, createSession } from "../../src/lib/session";
import { nowSeconds } from "../../src/lib/time";
import { isImplemented, workspaceSource, type RouteDecl } from "../../src/routes/_registry";
import { type TestDb, seedMember, seedOrg, seedPersonal, seedUser } from "./db";

export const APP_ORIGIN = "https://ether.test";

export type PrincipalKey = "admin" | "executive" | "delegatedExecutive" | "member" | "viewer" | "nonMember" | "removed";

export interface Principal {
  key: PrincipalKey;
  userId: string;
  cookie: string;
  /** Current role in the test org; null for a non-member or a removed member. */
  role: Role | null;
  aiKeyDelegated: boolean;
}

export interface World {
  orgId: string;
  publicWorkspaceId: string;
  /** A personal workspace owned by `principals.member`. */
  personalWorkspaceId: string;
  principals: Record<PrincipalKey, Principal>;
}

const cookieFor = async (db: Db, userId: string) => `${SESSION_COOKIE}=${(await createSession(db, userId, nowSeconds())).token}`;

/** One org with all four roles, a delegated executive, a removed member and an outsider from another org. */
export async function buildWorld(t: TestDb): Promise<World> {
  const { db } = t;
  const [adminId, execId, delegatedId, memberId, viewerId, outsiderId, removedId] = await Promise.all(
    Array.from({ length: 7 }, () => seedUser(db)),
  ) as [string, string, string, string, string, string, string];

  const { orgId, publicWorkspaceId } = await seedOrg(db, adminId);
  await seedOrg(db, outsiderId); // the outsider is an admin of a different org
  await seedMember(db, orgId, execId, "executive");
  await seedMember(db, orgId, delegatedId, "executive", { aiKeyDelegated: true });
  await seedMember(db, orgId, memberId, "member");
  await seedMember(db, orgId, viewerId, "viewer");
  await seedMember(db, orgId, removedId, "member");
  await db.update(memberships).set({ status: "removed" }).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, removedId)));
  const personalWorkspaceId = await seedPersonal(db, memberId);

  const mk = async (key: PrincipalKey, userId: string, role: Role | null, aiKeyDelegated = false): Promise<Principal> => ({
    key,
    userId,
    cookie: await cookieFor(db, userId),
    role,
    aiKeyDelegated,
  });
  const list = await Promise.all([
    mk("admin", adminId, "admin"),
    mk("executive", execId, "executive"),
    mk("delegatedExecutive", delegatedId, "executive", true),
    mk("member", memberId, "member"),
    mk("viewer", viewerId, "viewer"),
    mk("nonMember", outsiderId, null),
    mk("removed", removedId, null),
  ]);
  return {
    orgId,
    publicWorkspaceId,
    personalWorkspaceId,
    principals: Object.fromEntries(list.map((p) => [p.key, p])) as Record<PrincipalKey, Principal>,
  };
}

export const envFor = (t: TestDb, appOrigin = APP_ORIGIN) => ({ DB: t.d1, APP_ORIGIN: appOrigin }) as unknown as Env;

const UNSAFE = new Set(["POST", "PUT", "PATCH", "DELETE"]);
let ipCounter = 0;

export interface CallOptions {
  cookie?: string;
  /** Workspace the request targets (path param or body, as the route declares). */
  workspaceId: string;
  orgId: string;
  /** Origin header; undefined = none. Defaults to the allowed origin. */
  origin?: string | null;
  upgrade?: boolean;
}

/** Builds and sends a request for a registry entry through the real Hono app. */
export async function callRoute(app: Hono<AppEnv>, env: Env, r: RouteDecl, o: CallOptions) {
  const path = r.path
    .replace(":orgId", o.orgId)
    .replace(":workspaceId", o.workspaceId)
    .replace(":userId", "01TARGETUSER0000000000000A")
    .replace(":keyId", "01TARGETKEY00000000000000A")
    .replace(":snapshotId", "01TARGETSNAPSHOT00000000A")
    .replace(":chatId", "01TARGETCHAT0000000000000A")
    .replace(":uploadId", "01TARGETUPLOAD00000000000A");
  const headers = new Headers({ "cf-connecting-ip": `10.0.${Math.floor(ipCounter / 250)}.${(ipCounter++ % 250) + 1}` });
  if (o.cookie) headers.set("cookie", o.cookie);
  const origin = o.origin === undefined ? APP_ORIGIN : o.origin;
  if (origin !== null) headers.set("origin", origin);
  const isWs = r.action === "ws.connect" || o.upgrade === true;
  if (isWs) headers.set("upgrade", "websocket");

  let body: string | undefined;
  if (UNSAFE.has(r.method)) {
    headers.set("content-type", "application/json");
    body = JSON.stringify(workspaceSource(r) === "body" && r.path.startsWith("/api/ai/") ? { workspaceId: o.workspaceId } : {});
  }
  const res = await app.request(path, { method: r.method, headers, body }, env);
  const text = await res.text();
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, headers: res.headers, json, text };
}

export const errorCodeOf = (json: unknown): string | undefined =>
  typeof json === "object" && json !== null && "error" in json ? ((json as { error: { code?: string } }).error.code) : undefined;

/** Status a stub (501) or implemented (2xx) route returns once every guard has passed. */
export const passStatus = (r: RouteDecl): number => (isImplemented(r) ? 200 : 501);
