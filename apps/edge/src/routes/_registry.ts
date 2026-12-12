import { type Action, type ApiRoute, errorBody, type HttpMethod, PERMISSIONS, type Rule } from "@ether/shared";
import type { Context, Handler, Hono, MiddlewareHandler } from "hono";
import type { H } from "hono/types";
import { RATE_LIMITS, rateLimit } from "../lib/rate-limit";
import { type AppEnv, requireOrgRole, requireSession, requireWorkspaceAccess } from "../lib/rbac";
import { aiHandlers, type AiDeps } from "./ai";
import { aiKeyHandlers } from "./aikeys";
import { createGeminiProvider } from "../ai/gemini";
import { chatHandlers, type ChatDeps } from "./chats";
import { downloadFile, listFiles } from "./files";
import { authHandlers, defaultAuthDeps, me, updateProfile, type AuthDeps } from "./auth";
import { changeRole, createOrg, joinOrg, listKeys, listMembers, mintKey, readPublicWorkspace, removeMember, revokeKey, transferAdmin } from "./orgs";
import { createPersonal, listPersonal } from "./personal";
import { connectWs, listHistory, nameVersion, restoreVersion } from "./rooms";
import { uploadToPublicWorkspace } from "./uploads";

/**
 * THE route registry. The app mounts API routes only through `mountRoutes`, and `mountRoutes` builds
 * the guard chain from the route's Action (via the shared PERMISSIONS table). A handler cannot pick
 * its guards, so it cannot skip them. `test/routes.*.test.ts` fail if a route is mounted outside
 * this file, is missing here, or answers differently from can().
 */

/** Routes that are not part of the product API and therefore have no PERMISSIONS entry. */
export type InfraAction = "infra.public";
export type RegistryAction = Action | InfraAction;

export interface RouteDecl {
  readonly method: HttpMethod;
  readonly path: string;
  readonly action: RegistryAction;
  /** Present once the route is built. Absent = 501 stub (the guards still apply). */
  readonly handler?: Handler<AppEnv>;
  /** Budget from RATE_LIMITS. Public routes are keyed by IP, signed-in routes by user. */
  readonly rateLimit?: keyof typeof RATE_LIMITS;
}

const notImplemented: Handler<AppEnv> = (c) => c.json(errorBody("internal", "Not implemented"), 501);

/** The only routes allowed to exist without a product Action. Tests pin this list. */
export const INFRA_ROUTES = ["GET /api/health"] as const;

/** Routes with their handlers. `deps` lets tests inject a fake Google; production uses the defaults. */
export function buildRoutes(deps: Partial<AuthDeps> & Partial<AiDeps> & Partial<ChatDeps> = {}): readonly RouteDecl[] {
  const { aiProvider = (key: string) => createGeminiProvider(key), ...authDeps } = deps;
  const auth = authHandlers({ ...defaultAuthDeps(), ...authDeps });
  const ai = aiHandlers({ aiProvider });
  const aiKeys = aiKeyHandlers({ aiProvider });
  const chat = chatHandlers({ aiProvider });
  return [
  { method: "GET", path: "/api/health", action: "infra.public", handler: (c) => c.json({ ok: true }) },

  // Authentication
  { method: "GET", path: "/api/auth/google", action: "auth.start", rateLimit: "authStart", handler: auth.start },
  { method: "GET", path: "/api/auth/google/callback", action: "auth.callback", rateLimit: "authStart", handler: auth.callback },
  { method: "POST", path: "/api/auth/logout", action: "auth.logout", handler: auth.logout },
  { method: "GET", path: "/api/me", action: "me.read", handler: me },
  { method: "PATCH", path: "/api/profile", action: "profile.update", handler: updateProfile },

  // Organisations
  { method: "POST", path: "/api/orgs", action: "org.create", handler: createOrg },
  { method: "POST", path: "/api/orgs/join", action: "org.join", rateLimit: "orgJoin", handler: joinOrg },
  { method: "GET", path: "/api/orgs/:orgId/members", action: "members.list", handler: listMembers },
  { method: "DELETE", path: "/api/orgs/:orgId/members/:userId", action: "member.remove", handler: removeMember },
  { method: "PATCH", path: "/api/orgs/:orgId/members/:userId/role", action: "role.change", handler: changeRole },
  { method: "POST", path: "/api/orgs/:orgId/admin/transfer", action: "admin.transfer", handler: transferAdmin },
  { method: "GET", path: "/api/orgs/:orgId/keys", action: "key.list", handler: listKeys },
  { method: "POST", path: "/api/orgs/:orgId/keys", action: "key.mint", handler: mintKey },
  { method: "DELETE", path: "/api/orgs/:orgId/keys/:keyId", action: "key.revoke", handler: revokeKey },

  // Organisation Public Workspace
  { method: "GET", path: "/api/orgs/:orgId/public-workspace", action: "publicWorkspace.read", handler: readPublicWorkspace },
  { method: "POST", path: "/api/orgs/:orgId/public-workspace/uploads", action: "publicWorkspace.upload", handler: uploadToPublicWorkspace },

  // Personal workspaces
  { method: "GET", path: "/api/personal/workspaces", action: "personal.list", handler: listPersonal },
  { method: "POST", path: "/api/personal/workspaces", action: "personal.create", handler: createPersonal },

  // Live workspace, history, AI
  { method: "GET", path: "/api/ws/:workspaceId", action: "ws.connect", handler: connectWs },
  { method: "GET", path: "/api/workspaces/:workspaceId/history", action: "history.list", handler: listHistory },
  { method: "POST", path: "/api/workspaces/:workspaceId/history", action: "name-version", handler: nameVersion },
  { method: "POST", path: "/api/workspaces/:workspaceId/history/:snapshotId/restore", action: "restore", handler: restoreVersion },
  { method: "POST", path: "/api/ai/generate", action: "ai.run", rateLimit: "aiGenerate", handler: ai.generate },
  { method: "POST", path: "/api/ai/summarize", action: "ai.summarize", rateLimit: "aiGenerate", handler: ai.summarize },
  { method: "GET", path: "/api/ai/usage", action: "ai.usage", handler: ai.usage },

  // Saved AI chats: always the caller's own
  { method: "GET", path: "/api/chats", action: "chat.list", handler: chat.list },
  { method: "POST", path: "/api/chats", action: "chat.create", handler: chat.create },
  { method: "GET", path: "/api/chats/:chatId/messages", action: "chat.read", handler: chat.read },
  { method: "DELETE", path: "/api/chats/:chatId", action: "chat.delete", handler: chat.remove },
  { method: "POST", path: "/api/chats/:chatId/messages", action: "chat.send", rateLimit: "aiGenerate", handler: chat.send },

  // Files across the caller's organisations
  { method: "GET", path: "/api/files", action: "files.list", handler: listFiles },
  { method: "GET", path: "/api/files/:uploadId/download", action: "files.download", handler: downloadFile },

  // Organisation AI keys (admin, or an executive holding the delegation)
  { method: "GET", path: "/api/orgs/:orgId/ai-keys", action: "aikey.manage", handler: aiKeys.list },
  { method: "PUT", path: "/api/orgs/:orgId/ai-keys", action: "aikey.manage", handler: aiKeys.put },
  { method: "DELETE", path: "/api/orgs/:orgId/ai-keys", action: "aikey.manage", handler: aiKeys.remove },
  { method: "POST", path: "/api/orgs/:orgId/ai-keys/test", action: "aikey.manage", rateLimit: "aiKeyTest", handler: aiKeys.test },
];
}

export const ROUTES: readonly RouteDecl[] = buildRoutes();

// ---- derived facts (the tests use these too, so there is one definition) ----

export const routeKey = (r: Pick<ApiRoute, "method" | "path">): string => `${r.method} ${r.path}`;
export const isImplemented = (r: RouteDecl): boolean => r.handler !== undefined;

export function ruleOf(action: RegistryAction): Rule {
  return action === "infra.public" ? { kind: "public" } : PERMISSIONS[action];
}

function asAction(action: RegistryAction): Action {
  if (action === "infra.public") throw new Error("infra.public has no product Action");
  return action;
}

/** Workspace routes take the id from the path when it has one, otherwise from the JSON body. */
export const workspaceSource = (r: Pick<RouteDecl, "path">): "param" | "body" => (r.path.includes(":workspaceId") ? "param" : "body");

// ---- validation: a misdeclared route fails at startup (and in tests), never in production traffic ----

export function assertRegistry(routes: readonly RouteDecl[]): void {
  const seen = new Set<string>();
  for (const r of routes) {
    const key = routeKey(r);
    if (!r.path.startsWith("/api/")) throw new Error(`${key}: API routes must live under /api/`);
    if (seen.has(key)) throw new Error(`${key}: declared twice`);
    seen.add(key);

    if (r.action !== "infra.public" && !(r.action in PERMISSIONS)) throw new Error(`${key}: unknown action ${r.action}`);
    const rule = ruleOf(r.action);
    switch (rule.kind) {
      case "org":
        if (!r.path.includes(":orgId")) throw new Error(`${key}: org action ${r.action} needs :orgId in the path`);
        break;
      case "workspace":
        if (workspaceSource(r) === "body" && r.method === "GET") {
          throw new Error(`${key}: workspace action ${r.action} needs :workspaceId in the path (a GET has no body)`);
        }
        break;
      case "self":
        // "Self" is by construction: the route acts on the session's user, never on an id from the client.
        if (/:(userId|id)\b/.test(r.path)) throw new Error(`${key}: self action ${r.action} must not take a user id`);
        break;
      case "public":
      case "session":
        break;
    }
    if (r.action === "infra.public" && !(INFRA_ROUTES as readonly string[]).includes(key)) {
      throw new Error(`${key}: only ${INFRA_ROUTES.join(", ")} may be infra routes`);
    }
  }
}

const byUser = (c: Context<AppEnv>): string => c.get("userId");

/** Guard chain for a route. Order: session -> rate limit (cheap, keyed by user) -> role/workspace lookup. */
export function guardsFor(r: RouteDecl): MiddlewareHandler<AppEnv>[] {
  const rule = ruleOf(r.action);
  const budget = r.rateLimit ? RATE_LIMITS[r.rateLimit] : undefined;
  const limit = (keyOf?: (c: Context<AppEnv>) => string): MiddlewareHandler<AppEnv>[] =>
    r.rateLimit && budget ? [rateLimit<AppEnv>(r.rateLimit, budget, keyOf)] : [];

  switch (rule.kind) {
    case "public":
      return limit(); // keyed by IP: there is no user yet
    case "session":
    case "self":
      return [requireSession, ...limit(byUser)];
    case "org":
      return [requireSession, ...limit(byUser), requireOrgRole(asAction(r.action))];
    case "workspace":
      return [requireSession, ...limit(byUser), requireWorkspaceAccess(asAction(r.action), { source: workspaceSource(r) })];
  }
}

export function mountRoutes(app: Hono<AppEnv>, routes: readonly RouteDecl[] = ROUTES): void {
  assertRegistry(routes);
  for (const r of routes) {
    // Guards first, handler last; the handler can never run without them.
    const chain: [H<AppEnv>, ...H<AppEnv>[]] = [r.handler ?? notImplemented];
    chain.unshift(...guardsFor(r));
    app.on(r.method, r.path, ...chain);
  }
}
