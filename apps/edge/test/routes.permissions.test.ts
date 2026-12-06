import { PERMISSIONS, can } from "@ether/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { Handler } from "hono";
import type { AppEnv } from "../src/lib/rbac";
import { ROUTES, routeKey, ruleOf, workspaceSource, type RouteDecl } from "../src/routes/_registry";
import { createTestDb, type TestDb } from "./helpers/db";
import { type Principal, type World, buildWorld, callRoute, envFor, errorCodeOf, passStatus } from "./helpers/world";

/**
 * Live-route permission matrix: every registry entry, called through the real Hono app against a real
 * D1, as every role, a delegated executive, a removed member, a non-member and an unauthenticated
 * caller. Expected statuses are derived from can() in @ether/shared, never from the guards.
 *
 * Mapping of a can() denial to a status (decision recorded in docs/CONTRACTS.md):
 *   not signed in                       -> 401 unauthenticated
 *   active member, role too low         -> 403 forbidden
 *   not an (active) member of the org,
 *   or someone else's personal workspace -> 404 not_found   (no existence oracle)
 */

let t: TestDb;
let w: World;
/**
 * Real handlers answer with their own 400/404/409 for junk input, which would be indistinguishable from a
 * guard's 404. So the matrix swaps every built handler for a probe: the guards (derived by mountRoutes
 * from each route's Action) are the real thing, the probe only proves "the guards let this caller through".
 * Each handler's own behaviour is covered by its feature tests.
 */
const probe: Handler<AppEnv> = (c) => c.json({ probe: true });
const app = createApp(ROUTES.map((r) => (r.handler ? { ...r, handler: probe } : r)));

beforeAll(async () => {
  t = await createTestDb();
  w = await buildWorld(t);
}, 60_000);
afterAll(async () => {
  await t.dispose();
});

interface Case {
  label: string;
  cookie: string | undefined;
  workspaceId: string;
  expected: number;
  expectedCode: string | undefined;
}

const CODE_FOR: Record<number, string | undefined> = { 401: "unauthenticated", 403: "forbidden", 404: "not_found", 501: "internal" };
const tag = (n: number) => `${n}${CODE_FOR[n] ? ` ${CODE_FOR[n]}` : ""}`;

function casesFor(r: RouteDecl): Case[] {
  const rule = ruleOf(r.action);
  const pass = passStatus(r);
  const P = w.principals;
  const orgRows: Array<[string, Principal | undefined]> = [
    ["admin", P.admin],
    ["executive", P.executive],
    ["executive with AI-key delegation", P.delegatedExecutive],
    ["member", P.member],
    ["viewer", P.viewer],
    ["non-member (admin of another org)", P.nonMember],
    ["removed member", P.removed],
    ["unauthenticated", undefined],
  ];
  const cases: Case[] = [];
  const add = (label: string, p: Principal | undefined, workspaceId: string, expected: number) =>
    cases.push({ label, cookie: p?.cookie, workspaceId, expected, expectedCode: pass === expected && expected === 200 ? undefined : CODE_FOR[expected] });

  for (const [label, p] of orgRows) {
    if (rule.kind === "public") {
      add(label, p, w.publicWorkspaceId, pass);
    } else if (!p) {
      add(label, p, w.publicWorkspaceId, 401);
    } else if (rule.kind === "session" || rule.kind === "self") {
      // `self` is by construction: the route acts on the session's own user.
      expect(can(p.role, r.action as never, { signedIn: true, isSelf: true })).toBe(true);
      add(label, p, w.publicWorkspaceId, pass);
    } else if (rule.kind === "org") {
      if (p.role === null) {
        expect(can(null, r.action as never, { signedIn: true })).toBe(false);
        add(label, p, w.publicWorkspaceId, 404);
      } else {
        add(label, p, w.publicWorkspaceId, can(p.role, r.action as never, { aiKeyDelegated: p.aiKeyDelegated }) ? pass : 403);
      }
    } else {
      // workspace rule, organisation workspace
      if (p.role === null) {
        expect(can(null, r.action as never, { signedIn: true, workspaceScope: "organisation" })).toBe(false);
        add(label, p, w.publicWorkspaceId, 404);
      } else {
        add(label, p, w.publicWorkspaceId, can(p.role, r.action as never, { workspaceScope: "organisation", aiKeyDelegated: p.aiKeyDelegated }) ? pass : 403);
      }
    }
  }

  if (rule.kind === "workspace") {
    // Personal workspace owned by `member`: owner only, everyone else (even the org admin) gets 404.
    const personal = w.personalWorkspaceId;
    for (const [label, p] of [
      ["personal workspace: owner", P.member],
      ["personal workspace: org admin (not the owner)", P.admin],
      ["personal workspace: another member", P.executive],
      ["personal workspace: non-member", P.nonMember],
    ] as const) {
      const isOwner = p.key === "member";
      const allowed = can(null, r.action as never, { signedIn: true, workspaceScope: "personal", isOwner });
      add(label, p, personal, allowed ? pass : 404);
    }
    add("personal workspace: unauthenticated", undefined, personal, 401);
  }
  return cases;
}

describe("every registered route answers exactly as can() says", () => {
  for (const r of ROUTES) {
    it(`${routeKey(r)}  [${r.action}]`, async () => {
      const env = envFor(t);
      const cases = casesFor(r);
      expect(cases.length).toBeGreaterThanOrEqual(8);
      const results = await Promise.all(
        cases.map(async (c) => ({ c, res: await callRoute(app, env, r, { cookie: c.cookie, workspaceId: c.workspaceId, orgId: w.orgId }) })),
      );
      const mismatches = results
        .filter(({ c, res }) => res.status !== c.expected || (c.expectedCode && errorCodeOf(res.json) !== c.expectedCode))
        .map(({ c, res }) => `${c.label}: expected ${tag(c.expected)}, got ${res.status} ${errorCodeOf(res.json) ?? ""}`);
      expect(mismatches).toEqual([]);
    }, 60_000);
  }
});

describe("matrix sanity", () => {
  it("pins the routes that are still 501 stubs (shrinks as steps land)", () => {
    const stubs = ROUTES.filter((r) => !r.handler).map(routeKey).sort();
    expect(stubs).toEqual(
      [
        "DELETE /api/orgs/:orgId/ai-keys",
        "GET /api/ai/usage",
        "GET /api/orgs/:orgId/ai-keys",
        "GET /api/workspaces/:workspaceId/history",
        "GET /api/ws/:workspaceId",
        "POST /api/ai/generate",
        "POST /api/ai/summarize",
        "POST /api/orgs/:orgId/ai-keys/test",
        "POST /api/workspaces/:workspaceId/history",
        "POST /api/workspaces/:workspaceId/history/:snapshotId/restore",
        "PUT /api/orgs/:orgId/ai-keys",
      ].sort(),
    );
  });

  it("covers every action in the shared table and every route kind", () => {
    const actions = new Set(ROUTES.map((r) => r.action));
    for (const a of Object.keys(PERMISSIONS)) expect(actions.has(a as never), `no route for ${a}`).toBe(true);
    const kinds = new Set(ROUTES.map((r) => ruleOf(r.action).kind));
    expect([...kinds].sort()).toEqual(["org", "public", "self", "session", "workspace"]);
  });

  it("exercises both workspace sources (path param and JSON body)", () => {
    const sources = new Set(ROUTES.filter((r) => ruleOf(r.action).kind === "workspace").map(workspaceSource));
    expect([...sources].sort()).toEqual(["body", "param"]);
  });

  it("a denied caller never reaches the handler (stub body is only seen on allowed requests)", async () => {
    const r = ROUTES.find((x) => x.action === "key.mint")!;
    const res = await callRoute(app, envFor(t), r, { cookie: w.principals.member.cookie, workspaceId: w.publicWorkspaceId, orgId: w.orgId });
    expect(res.status).toBe(403);
    expect(res.text).not.toContain("Not implemented");
  });
});
