import { MAX_UPLOAD_BYTES, ROLE_KEY_REGEX } from "@ether/shared";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { auditLog, memberships, roleKeys, uploadData, uploads, workspaces } from "../src/db/schema";
import { sha256Hex } from "../src/lib/crypto";
import { setRateLimiter, InMemoryRateLimiter } from "../src/lib/rate-limit";
import { notifyRoomSafely } from "../src/lib/room";
import { MAX_PERSONAL_WORKSPACES } from "../src/lib/limits";
import { SESSION_COOKIE, createSession } from "../src/lib/session";
import { nowSeconds } from "../src/lib/time";
import { createTestDb, seedUser, type TestDb } from "./helpers/db";
import { APP_ORIGIN, envFor } from "./helpers/world";

vi.mock("../src/lib/room", async (orig) => ({ ...(await orig<typeof import("../src/lib/room")>()), notifyRoomSafely: vi.fn(async () => {}) }));

let t: TestDb;
const app = createApp();
const notify = vi.mocked(notifyRoomSafely);

beforeAll(async () => {
  t = await createTestDb();
}, 60_000);
afterAll(async () => {
  await t.dispose();
});
beforeEach(() => {
  setRateLimiter(new InMemoryRateLimiter());
  notify.mockClear();
});

interface Person {
  id: string;
  cookie: string;
}
async function person(name = "P"): Promise<Person> {
  const id = await seedUser(t.db, name);
  return { id, cookie: `${SESSION_COOKIE}=${(await createSession(t.db, id, nowSeconds())).token}` };
}

async function api(p: Person | null, method: string, path: string, body?: unknown, extra: RequestInit = {}) {
  const headers = new Headers(extra.headers);
  if (p) headers.set("cookie", p.cookie);
  headers.set("origin", APP_ORIGIN);
  headers.set("cf-connecting-ip", `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}`);
  let payload: BodyInit | undefined = extra.body ?? undefined;
  if (body !== undefined) {
    headers.set("content-type", "application/json");
    payload = JSON.stringify(body);
  }
  const res = await app.request(path, { method, headers, body: payload }, envFor(t));
  const text = await res.text();
  let json: any;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text, res };
}

/** An org through the API: an Admin, plus one person per other role, each joined with a real key. */
async function orgWith(roles: Array<"member" | "viewer" | "executive"> = []) {
  const admin = await person("Admin");
  const created = await api(admin, "POST", "/api/orgs", { name: "Acme" });
  expect(created.status).toBe(201);
  const orgId: string = created.json.org.id;
  const people: Record<string, Person> = {};
  for (const role of roles) {
    const p = await person(role);
    const keyRole = role === "viewer" ? "viewer" : "member";
    const key = await api(admin, "POST", `/api/orgs/${orgId}/keys`, { role: keyRole });
    expect((await api(p, "POST", "/api/orgs/join", { roleKey: key.json.key })).status).toBe(200);
    if (role === "executive") expect((await api(admin, "PATCH", `/api/orgs/${orgId}/members/${p.id}/role`, { role: "executive" })).status).toBe(200);
    people[role] = p;
  }
  return { admin, orgId, publicWorkspaceId: created.json.org.publicWorkspaceId as string, ...people } as {
    admin: Person; orgId: string; publicWorkspaceId: string; member: Person; viewer: Person; executive: Person;
  };
}

const mint = async (o: { admin: Person; orgId: string }, body: object = {}) => (await api(o.admin, "POST", `/api/orgs/${o.orgId}/keys`, body)).json;
const memberRow = (orgId: string, userId: string) => t.db.select().from(memberships).where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId))).get();

describe("POST /api/orgs", () => {
  it("creates the org, its Admin and its Public Workspace together, with an audit row", async () => {
    const admin = await person();
    const { status, json } = await api(admin, "POST", "/api/orgs", { name: "  Lovelace Labs " });
    expect(status).toBe(201);
    expect(json.org).toMatchObject({ name: "Lovelace Labs" });
    const orgId = json.org.id;
    expect(await memberRow(orgId, admin.id)).toMatchObject({ role: "admin", status: "active", aiKeyDelegated: false });
    const ws = await t.db.select().from(workspaces).where(eq(workspaces.orgId, orgId));
    expect(ws).toHaveLength(1);
    expect(ws[0]).toMatchObject({ id: json.org.publicWorkspaceId, scope: "organisation", ownerUserId: null });
    expect((await t.db.select().from(auditLog).where(eq(auditLog.orgId, orgId))).map((a) => a.action)).toEqual(["org.create"]);
    const me = await api(admin, "GET", "/api/me");
    expect(me.json.memberships).toEqual([{ orgId, orgName: "Lovelace Labs", role: "admin", publicWorkspaceId: ws[0]!.id, aiKeyDelegated: false }]);
  });

  it("validates the name", async () => {
    const p = await person();
    for (const body of [{}, { name: "x" }, { name: "x".repeat(81) }, { name: 3 }]) expect((await api(p, "POST", "/api/orgs", body)).status).toBe(400);
  });

  it("rejects an oversized body with 413 before parsing it", async () => {
    const p = await person();
    expect((await api(p, "POST", "/api/orgs", { name: "x".repeat(40_000) })).status).toBe(413);
  });
});

describe("role keys", () => {
  it("mints ETH-XXXX-... once, stores only the hash, defaults to member / 7 days / 1 use", async () => {
    const o = await orgWith();
    const before = nowSeconds();
    const res = await api(o.admin, "POST", `/api/orgs/${o.orgId}/keys`, {});
    expect(res.status).toBe(201);
    expect(res.res.headers.get("cache-control")).toBe("no-store");
    const k = res.json;
    expect(k.key).toMatch(ROLE_KEY_REGEX);
    expect(k).toMatchObject({ role: "member", maxUses: 1, label: "" });
    expect(k.expiresAt - before).toBeGreaterThanOrEqual(7 * 86400 - 5);
    expect(k.expiresAt - before).toBeLessThanOrEqual(7 * 86400 + 5);

    const row = await t.db.select().from(roleKeys).where(eq(roleKeys.id, k.id)).get();
    expect(row!.keyHash).toBe(await sha256Hex(k.key));
    expect(JSON.stringify(row)).not.toContain(k.key);
  });

  it("keys are unique and never grant admin or executive", async () => {
    const o = await orgWith();
    const keys = await Promise.all(Array.from({ length: 5 }, () => mint(o)));
    expect(new Set(keys.map((k) => k.key)).size).toBe(5);
    for (const role of ["admin", "executive", "owner"]) expect((await api(o.admin, "POST", `/api/orgs/${o.orgId}/keys`, { role })).status).toBe(400);
    for (const bad of [{ maxUses: 0 }, { maxUses: 101 }, { expiresInHours: 0 }, { expiresInHours: 24 * 31 }]) {
      expect((await api(o.admin, "POST", `/api/orgs/${o.orgId}/keys`, bad)).status).toBe(400);
    }
  });

  it("list never contains hashes or plaintext", async () => {
    const o = await orgWith();
    const k = await mint(o, { label: "design team", role: "viewer", maxUses: 3 });
    const list = await api(o.admin, "GET", `/api/orgs/${o.orgId}/keys`);
    expect(list.status).toBe(200);
    expect(list.json.keys).toEqual([{ id: k.id, role: "viewer", label: "design team", expiresAt: k.expiresAt, maxUses: 3, uses: 0, revokedAt: null, createdAt: k.createdAt }]);
    const hash = await sha256Hex(k.key);
    expect(list.text).not.toContain(k.key);
    expect(list.text).not.toContain(hash);
    expect(list.text).not.toMatch(/hash/i);
  });

  it("revoke is idempotent, org-scoped, and audited", async () => {
    const o = await orgWith();
    const other = await orgWith();
    const k = await mint(o);
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/keys/${k.id}`)).status).toBe(204);
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/keys/${k.id}`)).status).toBe(204);
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/keys/NOPE`)).status).toBe(404);
    const foreign = await mint(other);
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/keys/${foreign.id}`)).status).toBe(404); // another org's key id
    expect((await t.db.select().from(roleKeys).where(eq(roleKeys.id, foreign.id)).get())!.revokedAt).toBeNull();
    const audits = (await t.db.select().from(auditLog).where(eq(auditLog.orgId, o.orgId))).map((a) => a.action);
    expect(audits.filter((a) => a === "key.revoke")).toHaveLength(1);
  });
});

describe("POST /api/orgs/join", () => {
  it("joins with the key's role, consumes one use, audits, and the new member can act at once", async () => {
    const o = await orgWith();
    const k = await mint(o, { role: "viewer" });
    const p = await person();
    const res = await api(p, "POST", "/api/orgs/join", { roleKey: ` ${k.key.toLowerCase()} ` }); // normalised
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ role: "viewer", org: { id: o.orgId, name: "Acme", publicWorkspaceId: o.publicWorkspaceId } });
    expect((await t.db.select().from(roleKeys).where(eq(roleKeys.id, k.id)).get())!.uses).toBe(1);
    expect((await api(p, "GET", `/api/orgs/${o.orgId}/members`)).status).toBe(200);
    const audit = (await t.db.select().from(auditLog).where(eq(auditLog.action, "org.join"))).filter((a) => a.orgId === o.orgId);
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: p.id, target: k.id });
    expect(JSON.stringify(audit)).not.toContain(k.key);
  });

  it("unknown, malformed and revoked keys all answer the same key_invalid", async () => {
    const o = await orgWith();
    const revoked = await mint(o);
    await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/keys/${revoked.id}`);
    const p = await person();
    const answers = await Promise.all(
      ["ETH-0000-0000-0000-0000-0000", "garbage", "x".repeat(60), "ETH-AAAA", revoked.key, " "].map((roleKey) => api(p, "POST", "/api/orgs/join", { roleKey })),
    );
    for (const a of answers.slice(0, 5)) {
      expect(a.status).toBe(400);
      expect(a.json).toEqual({ error: { code: "key_invalid", message: "That key is not valid" } });
    }
    expect((await api(p, "POST", "/api/orgs/join", {})).status).toBe(400); // missing field: validation
  });

  it("expired -> key_expired (410); used up -> key_exhausted (410)", async () => {
    const o = await orgWith();
    const expired = await mint(o);
    await t.db.update(roleKeys).set({ expiresAt: nowSeconds() - 1 }).where(eq(roleKeys.id, expired.id));
    const p = await person();
    const e = await api(p, "POST", "/api/orgs/join", { roleKey: expired.key });
    expect([e.status, e.json.error.code]).toEqual([410, "key_expired"]);

    const once = await mint(o);
    expect((await api(await person(), "POST", "/api/orgs/join", { roleKey: once.key })).status).toBe(200);
    const x = await api(p, "POST", "/api/orgs/join", { roleKey: once.key });
    expect([x.status, x.json.error.code]).toEqual([410, "key_exhausted"]);
  });

  it("an existing member gets already_member and the key is NOT consumed", async () => {
    const o = await orgWith(["member"]);
    const k = await mint(o, { maxUses: 2 });
    const res = await api(o.member, "POST", "/api/orgs/join", { roleKey: k.key });
    expect([res.status, res.json.error.code]).toEqual([409, "already_member"]);
    expect((await t.db.select().from(roleKeys).where(eq(roleKeys.id, k.id)).get())!.uses).toBe(0);
    // Even the Admin cannot be demoted by joining their own org with a member key.
    const admin = await api(o.admin, "POST", "/api/orgs/join", { roleKey: k.key });
    expect(admin.json.error.code).toBe("already_member");
    expect((await memberRow(o.orgId, o.admin.id))!.role).toBe("admin");
  });

  it("concurrent joins on a 1-use key: exactly one wins", async () => {
    const o = await orgWith();
    const k = await mint(o);
    const people = await Promise.all(Array.from({ length: 6 }, () => person()));
    const results = await Promise.all(people.map((p) => api(p, "POST", "/api/orgs/join", { roleKey: k.key })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 200).every((r) => r.json.error.code === "key_exhausted")).toBe(true);
    expect((await t.db.select().from(roleKeys).where(eq(roleKeys.id, k.id)).get())!.uses).toBe(1);
    const joined = await t.db.select().from(memberships).where(eq(memberships.orgId, o.orgId));
    expect(joined).toHaveLength(2); // the Admin and the one winner
  });

  it("concurrent joins on a 3-use key admit exactly three", async () => {
    const o = await orgWith();
    const k = await mint(o, { maxUses: 3 });
    const people = await Promise.all(Array.from({ length: 8 }, () => person()));
    const results = await Promise.all(people.map((p) => api(p, "POST", "/api/orgs/join", { roleKey: k.key })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(3);
    expect((await t.db.select().from(roleKeys).where(eq(roleKeys.id, k.id)).get())!.uses).toBe(3);
  });

  it("the same person racing with themselves consumes one use and is a member once", async () => {
    const o = await orgWith();
    const k = await mint(o, { maxUses: 5 });
    const p = await person();
    const results = await Promise.all(Array.from({ length: 4 }, () => api(p, "POST", "/api/orgs/join", { roleKey: k.key })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status !== 200).every((r) => r.json.error.code === "already_member")).toBe(true);
    expect((await t.db.select().from(roleKeys).where(eq(roleKeys.id, k.id)).get())!.uses).toBe(1);
  });

  it("a removed member can rejoin with a fresh key (and comes back with the key's role, no delegation)", async () => {
    const o = await orgWith(["executive"]);
    await api(o.admin, "PATCH", `/api/orgs/${o.orgId}/members/${o.executive.id}/role`, { role: "executive", aiKeyDelegated: true });
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/${o.executive.id}`)).status).toBe(204);
    expect((await api(o.executive, "GET", `/api/orgs/${o.orgId}/members`)).status).toBe(404);
    const k = await mint(o, { role: "viewer" });
    const back = await api(o.executive, "POST", "/api/orgs/join", { roleKey: k.key });
    expect([back.status, back.json.role]).toEqual([200, "viewer"]);
    expect(await memberRow(o.orgId, o.executive.id)).toMatchObject({ role: "viewer", status: "active", aiKeyDelegated: false });
  });

  it("is rate limited per user (11th attempt in the window)", async () => {
    const p = await person();
    const statuses: number[] = [];
    for (let i = 0; i < 11; i++) statuses.push((await api(p, "POST", "/api/orgs/join", { roleKey: "garbage" })).status);
    expect(statuses.slice(0, 10).every((s) => s === 400)).toBe(true);
    expect(statuses[10]).toBe(429);
  });
});

describe("members: list and remove", () => {
  it("lists active members only, with roles and delegation", async () => {
    const o = await orgWith(["member", "viewer"]);
    await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/${o.viewer.id}`);
    const list = await api(o.member, "GET", `/api/orgs/${o.orgId}/members`);
    expect(list.status).toBe(200);
    expect(list.json.members.map((m: any) => [m.role, m.aiKeyDelegated])).toEqual([["admin", false], ["member", false]]);
    expect(list.text).not.toMatch(/google|hash|status/i);
  });

  it("removal takes effect on the very next request", async () => {
    const o = await orgWith(["member"]);
    expect((await api(o.member, "GET", `/api/orgs/${o.orgId}/members`)).status).toBe(200);
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/${o.member.id}`)).status).toBe(204);
    const after = await api(o.member, "GET", `/api/orgs/${o.orgId}/members`);
    expect([after.status, after.json.error.code]).toEqual([404, "not_found"]);
    expect((await api(o.member, "GET", `/api/orgs/${o.orgId}/public-workspace`)).status).toBe(404);
    expect((await api(o.member, "GET", "/api/me")).json.memberships).toEqual([]); // their account itself still works
    expect(notify).toHaveBeenCalledWith(expect.anything(), o.publicWorkspaceId, { type: "membership_removed", userId: o.member.id });
  });

  it("the Admin cannot be removed (last_admin), nor can unknown or foreign users", async () => {
    const o = await orgWith(["member"]);
    const other = await orgWith(["member"]);
    const self = await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/${o.admin.id}`);
    expect([self.status, self.json.error.code]).toEqual([409, "last_admin"]);
    expect((await memberRow(o.orgId, o.admin.id))!.status).toBe("active");
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/NOPE`)).status).toBe(404);
    expect((await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/${other.member.id}`)).status).toBe(404); // member of another org
    expect((await memberRow(other.orgId, other.member.id))!.status).toBe("active");
    expect(notify).not.toHaveBeenCalled();
  });

  it("only the Admin may remove; a removal is audited", async () => {
    const o = await orgWith(["member", "executive"]);
    expect((await api(o.executive, "DELETE", `/api/orgs/${o.orgId}/members/${o.member.id}`)).status).toBe(403);
    expect((await api(o.member, "DELETE", `/api/orgs/${o.orgId}/members/${o.executive.id}`)).status).toBe(403);
    await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/${o.member.id}`);
    const audit = (await t.db.select().from(auditLog).where(eq(auditLog.orgId, o.orgId))).filter((a) => a.action === "member.remove");
    expect(audit).toMatchObject([{ actorId: o.admin.id, target: o.member.id }]);
  });

  it("removing a delegated executive clears the delegation", async () => {
    const o = await orgWith(["executive"]);
    await api(o.admin, "PATCH", `/api/orgs/${o.orgId}/members/${o.executive.id}/role`, { role: "executive", aiKeyDelegated: true });
    await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/members/${o.executive.id}`);
    expect(await memberRow(o.orgId, o.executive.id)).toMatchObject({ status: "removed", aiKeyDelegated: false });
  });
});

describe("role changes", () => {
  it("changes a role, returns the member, audits, and tells the room", async () => {
    const o = await orgWith(["member"]);
    const res = await api(o.admin, "PATCH", `/api/orgs/${o.orgId}/members/${o.member.id}/role`, { role: "viewer" });
    expect(res.status).toBe(200);
    expect(res.json.member).toMatchObject({ userId: o.member.id, role: "viewer", aiKeyDelegated: false });
    expect(notify).toHaveBeenCalledWith(expect.anything(), o.publicWorkspaceId, { type: "role_changed", userId: o.member.id });
    const a = (await t.db.select().from(auditLog).where(eq(auditLog.orgId, o.orgId))).find((x) => x.action === "role.change")!;
    expect(JSON.parse(a.meta!)).toEqual({ from: "member", to: "viewer", aiKeyDelegated: false });
    // and the new role is enforced immediately
    expect((await api(o.member, "POST", `/api/orgs/${o.orgId}/public-workspace/uploads`, undefined, { body: new FormData() })).status).toBe(403);
  });

  it("AI-key delegation: only for executives, reset when the role changes, kept when omitted", async () => {
    const o = await orgWith(["member"]);
    const p = (body: object) => api(o.admin, "PATCH", `/api/orgs/${o.orgId}/members/${o.member.id}/role`, body);
    expect((await p({ role: "member", aiKeyDelegated: true })).status).toBe(400);
    expect((await p({ role: "executive", aiKeyDelegated: true })).json.member).toMatchObject({ role: "executive", aiKeyDelegated: true });
    expect((await p({ role: "executive" })).json.member.aiKeyDelegated).toBe(true); // omitted = keep
    notify.mockClear();
    expect((await p({ role: "executive", aiKeyDelegated: false })).json.member.aiKeyDelegated).toBe(false);
    expect(notify).not.toHaveBeenCalled(); // delegation alone does not close sockets
    await p({ role: "executive", aiKeyDelegated: true });
    expect((await p({ role: "member" })).json.member).toMatchObject({ role: "member", aiKeyDelegated: false });
    expect(await memberRow(o.orgId, o.member.id)).toMatchObject({ aiKeyDelegated: false });
  });

  it("a no-op change writes nothing", async () => {
    const o = await orgWith(["member"]);
    const count = async () => (await t.db.select().from(auditLog).where(eq(auditLog.orgId, o.orgId))).length;
    const before = await count();
    expect((await api(o.admin, "PATCH", `/api/orgs/${o.orgId}/members/${o.member.id}/role`, { role: "member" })).status).toBe(200);
    expect(await count()).toBe(before);
  });

  it("the Admin role is unreachable here, and the Admin cannot be changed", async () => {
    const o = await orgWith(["executive"]);
    const url = (id: string) => `/api/orgs/${o.orgId}/members/${id}/role`;
    expect((await api(o.admin, "PATCH", url(o.executive.id), { role: "admin" })).status).toBe(400);
    const self = await api(o.admin, "PATCH", url(o.admin.id), { role: "member" });
    expect([self.status, self.json.error.code]).toEqual([409, "last_admin"]);
    expect((await memberRow(o.orgId, o.admin.id))!.role).toBe("admin");
    expect((await api(o.admin, "PATCH", url("NOPE"), { role: "member" })).status).toBe(404);
  });

  it("only the Admin changes roles", async () => {
    const o = await orgWith(["member", "executive"]);
    expect((await api(o.executive, "PATCH", `/api/orgs/${o.orgId}/members/${o.member.id}/role`, { role: "viewer" })).status).toBe(403);
  });
});

describe("admin transfer", () => {
  it("hands the Admin role to an Executive; the old Admin becomes an Executive; exactly one admin remains", async () => {
    const o = await orgWith(["executive", "member"]);
    notify.mockClear(); // setup promoted the executive through the API
    const res = await api(o.admin, "POST", `/api/orgs/${o.orgId}/admin/transfer`, { toUserId: o.executive.id });
    expect(res.status).toBe(200);
    expect(res.json).toEqual({ adminUserId: o.executive.id });
    const rows = await t.db.select().from(memberships).where(eq(memberships.orgId, o.orgId));
    expect(rows.filter((r) => r.role === "admin" && r.status === "active").map((r) => r.userId)).toEqual([o.executive.id]);
    expect((await memberRow(o.orgId, o.admin.id))).toMatchObject({ role: "executive", status: "active" });
    // Powers moved with the role, immediately:
    expect((await api(o.admin, "POST", `/api/orgs/${o.orgId}/keys`, {})).status).toBe(403);
    expect((await api(o.executive, "POST", `/api/orgs/${o.orgId}/keys`, {})).status).toBe(201);
    expect((await api(o.admin, "POST", `/api/orgs/${o.orgId}/admin/transfer`, { toUserId: o.member.id })).status).toBe(403);
    expect((await t.db.select().from(auditLog).where(eq(auditLog.orgId, o.orgId))).some((a) => a.action === "admin.transfer")).toBe(true);
    expect(notify).toHaveBeenCalledTimes(2);
  });

  it("the target must be an active Executive other than yourself", async () => {
    const o = await orgWith(["executive", "member", "viewer"]);
    const other = await orgWith(["executive"]);
    const removedExec = await orgWith(["executive"]);
    await api(removedExec.admin, "DELETE", `/api/orgs/${removedExec.orgId}/members/${removedExec.executive.id}`);
    const go = (orgId: string, admin: Person, toUserId: string) => api(admin, "POST", `/api/orgs/${orgId}/admin/transfer`, { toUserId });
    for (const target of [o.member.id, o.viewer.id, o.admin.id, "NOPE", other.executive.id]) {
      const res = await go(o.orgId, o.admin, target);
      expect([res.status, res.json.error.code], target).toEqual([422, "invalid_transfer_target"]);
    }
    expect((await go(removedExec.orgId, removedExec.admin, removedExec.executive.id)).status).toBe(422);
    expect((await memberRow(o.orgId, o.admin.id))!.role).toBe("admin");
  });

  it("clears the new Admin's AI-key delegation (the DB would refuse it otherwise)", async () => {
    const o = await orgWith(["executive"]);
    await api(o.admin, "PATCH", `/api/orgs/${o.orgId}/members/${o.executive.id}/role`, { role: "executive", aiKeyDelegated: true });
    expect((await api(o.admin, "POST", `/api/orgs/${o.orgId}/admin/transfer`, { toUserId: o.executive.id })).status).toBe(200);
    expect(await memberRow(o.orgId, o.executive.id)).toMatchObject({ role: "admin", aiKeyDelegated: false });
  });

  it("two simultaneous transfers to different Executives leave exactly one admin", async () => {
    const o = await orgWith(["executive"]);
    const second = await person();
    const k = await mint(o);
    await api(second, "POST", "/api/orgs/join", { roleKey: k.key });
    await api(o.admin, "PATCH", `/api/orgs/${o.orgId}/members/${second.id}/role`, { role: "executive" });
    const results = await Promise.all([o.executive, second].map((to) => api(o.admin, "POST", `/api/orgs/${o.orgId}/admin/transfer`, { toUserId: to.id })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    const rows = await t.db.select().from(memberships).where(and(eq(memberships.orgId, o.orgId), eq(memberships.status, "active")));
    expect(rows.filter((r) => r.role === "admin")).toHaveLength(1);
  });
});

describe("Public Workspace", () => {
  it("any member reads it, with their own role", async () => {
    const o = await orgWith(["viewer"]);
    const res = await api(o.viewer, "GET", `/api/orgs/${o.orgId}/public-workspace`);
    expect(res.status).toBe(200);
    expect(res.json).toMatchObject({ role: "viewer", workspace: { id: o.publicWorkspaceId, scope: "organisation", orgId: o.orgId, ownerUserId: null } });
    const stranger = await person();
    expect((await api(stranger, "GET", `/api/orgs/${o.orgId}/public-workspace`)).status).toBe(404);
  });

  describe("uploads", () => {
    const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4, 5, 6, 7, 8]);
    const upload = (p: Person, orgId: string, file: File | null, fields: Record<string, string> = {}) => {
      const form = new FormData();
      if (file) form.append("file", file, file.name);
      for (const [k, v] of Object.entries(fields)) form.append(k, v);
      return api(p, "POST", `/api/orgs/${orgId}/public-workspace/uploads`, undefined, { body: form });
    };

    it("stores a PNG in D1 and answers with the upload; bytes round-trip; defaults to private", async () => {
      const o = await orgWith(["member"]);
      const res = await upload(o.member, o.orgId, new File([PNG], "logo.png", { type: "image/png" }));
      expect(res.status).toBe(201);
      expect(res.json.upload).toMatchObject({ workspaceId: o.publicWorkspaceId, filename: "logo.png", contentType: "image/png", size: PNG.length, visibility: "private" });
      const data = await t.db.select().from(uploadData).where(eq(uploadData.uploadId, res.json.upload.id)).get();
      expect([...new Uint8Array(data!.data)]).toEqual([...PNG]);
      const row = await t.db.select().from(uploads).where(eq(uploads.id, res.json.upload.id)).get();
      expect(row).toMatchObject({ uploadedBy: o.member.id, size: PNG.length });
    });

    it("honours visibility=published and rejects other values", async () => {
      const o = await orgWith(["member"]);
      expect((await upload(o.member, o.orgId, new File([PNG], "a.png", { type: "image/png" }), { visibility: "published" })).json.upload.visibility).toBe("published");
      expect((await upload(o.member, o.orgId, new File([PNG], "a.png", { type: "image/png" }), { visibility: "public" })).status).toBe(400);
    });

    it("accepts text, PDF, JPEG, GIF and WebP by their magic bytes", async () => {
      const o = await orgWith(["member"]);
      const ok: Array<[string, string, number[]]> = [
        ["a.pdf", "application/pdf", [0x25, 0x50, 0x44, 0x46, 0x2d, 0x31]],
        ["a.jpg", "image/jpeg", [0xff, 0xd8, 0xff, 0xe0, 0, 0]],
        ["a.gif", "image/gif", [0x47, 0x49, 0x46, 0x38, 0x39, 0x61]],
        ["a.webp", "image/webp", [0x52, 0x49, 0x46, 0x46, 0, 0, 0, 0, 0x57, 0x45, 0x42, 0x50]],
      ];
      for (const [name, type, bytes] of ok) expect((await upload(o.member, o.orgId, new File([Uint8Array.from(bytes)], name, { type }))).status, name).toBe(201);
      for (const type of ["text/plain", "text/markdown", "text/csv"]) expect((await upload(o.member, o.orgId, new File(["héllo, wörld\n"], "n.txt", { type }))).status, type).toBe(201);
    });

    it("rejects content that does not match its declared type, and types outside the allow-list", async () => {
      const o = await orgWith(["member"]);
      const bad: Array<[string, File]> = [
        ["exe as png", new File([Uint8Array.from([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0])], "x.png", { type: "image/png" })],
        ["jpeg bytes declared png", new File([Uint8Array.from([0xff, 0xd8, 0xff, 0xe0])], "x.png", { type: "image/png" })],
        ["svg", new File(["<svg onload=alert(1)/>"], "x.svg", { type: "image/svg+xml" })],
        ["html as text", new File(["<script>1</script>"], "x.html", { type: "text/html" })],
        ["binary as text", new File([Uint8Array.from([0x68, 0x69, 0x00, 0x01])], "x.txt", { type: "text/plain" })],
        ["invalid utf-8 as text", new File([Uint8Array.from([0xff, 0xfe, 0xfd])], "x.txt", { type: "text/plain" })],
        ["no declared type", new File([PNG], "x.png", { type: "" })],
        ["empty file", new File([], "x.png", { type: "image/png" })],
      ];
      for (const [label, f] of bad) expect((await upload(o.member, o.orgId, f)).status, label).toBe(400);
    });

    it("enforces MAX_UPLOAD_BYTES (413) and stores nothing", async () => {
      const o = await orgWith(["member"]);
      const big = new Uint8Array(MAX_UPLOAD_BYTES + 1);
      big.set(PNG);
      const res = await upload(o.member, o.orgId, new File([big], "big.png", { type: "image/png" }));
      expect([res.status, res.json.error.code]).toEqual([413, "payload_too_large"]);
      const exact = new Uint8Array(MAX_UPLOAD_BYTES);
      exact.set(PNG);
      expect((await upload(o.member, o.orgId, new File([exact], "max.png", { type: "image/png" }))).status).toBe(201);
      expect(await t.db.select().from(uploads).where(eq(uploads.workspaceId, o.publicWorkspaceId))).toHaveLength(1);
    });

    it("needs a multipart body with a file part", async () => {
      const o = await orgWith(["member"]);
      expect((await api(o.member, "POST", `/api/orgs/${o.orgId}/public-workspace/uploads`, {})).status).toBe(400);
      expect((await upload(o.member, o.orgId, null)).status).toBe(400);
      const form = new FormData();
      form.append("file", "just text, not a file");
      expect((await api(o.member, "POST", `/api/orgs/${o.orgId}/public-workspace/uploads`, undefined, { body: form })).status).toBe(400);
    });

    it("viewers and outsiders cannot upload", async () => {
      const o = await orgWith(["viewer"]);
      const f = () => new File([PNG], "a.png", { type: "image/png" });
      expect((await upload(o.viewer, o.orgId, f())).status).toBe(403);
      expect((await upload(await person(), o.orgId, f())).status).toBe(404);
    });

    it("stores only a sanitised display name and keeps names out of the audit log", async () => {
      const o = await orgWith(["member"]);
      const res = await upload(o.member, o.orgId, new File([PNG], "../../etc/pass<wd>.png", { type: "image/png" }));
      expect(res.json.upload.filename).toBe("passwd.png");
      const audit = (await t.db.select().from(auditLog).where(eq(auditLog.orgId, o.orgId))).filter((a) => a.action === "upload.create");
      expect(audit).toHaveLength(1);
      expect(JSON.stringify(audit)).not.toContain("passwd");
      expect(JSON.parse(audit[0]!.meta!)).toMatchObject({ size: PNG.length, contentType: "image/png", visibility: "private" });
    });
  });
});

describe("personal workspaces", () => {
  it("creates, lists only my own, defaults the title, and audits", async () => {
    const a = await person();
    const b = await person();
    const created = await api(a, "POST", "/api/personal/workspaces", {});
    expect(created.status).toBe(201);
    expect(created.json.workspace).toMatchObject({ scope: "personal", ownerUserId: a.id, orgId: null, title: "Untitled", kind: "draft" });
    await api(a, "POST", "/api/personal/workspaces", { title: "  Notes " });
    await api(b, "POST", "/api/personal/workspaces", { title: "Secret" });
    const list = await api(a, "GET", "/api/personal/workspaces");
    expect(list.json.workspaces.map((w: any) => w.title).sort()).toEqual(["Notes", "Untitled"]);
    expect(list.text).not.toContain("Secret");
    expect((await t.db.select().from(auditLog).where(eq(auditLog.actorId, a.id))).filter((x) => x.action === "personal.create")).toHaveLength(2);
    expect((await api(a, "POST", "/api/personal/workspaces", { title: "x".repeat(81) })).status).toBe(400);
  });

  it(`caps a user at ${MAX_PERSONAL_WORKSPACES} workspaces (409 conflict)`, async () => {
    const a = await person();
    await t.db.batch(
      Array.from({ length: MAX_PERSONAL_WORKSPACES }, (_, i) =>
        t.db.insert(workspaces).values({ id: `cap-${a.id}-${i}`, scope: "personal", ownerUserId: a.id, title: `w${i}` }),
      ) as never,
    );
    const res = await api(a, "POST", "/api/personal/workspaces", { title: "one too many" });
    expect([res.status, res.json.error.code]).toEqual([409, "conflict"]);
    expect((await api(await person(), "POST", "/api/personal/workspaces", {})).status).toBe(201); // other users unaffected
  });
});

describe("cross-org isolation and secrets in the audit log", () => {
  it("another org's admin cannot read, mint, remove, change, transfer or upload (404)", async () => {
    const a = await orgWith(["member", "executive"]);
    const b = await orgWith();
    const attempts: Array<[string, string, unknown?]> = [
      ["GET", `/api/orgs/${a.orgId}/members`],
      ["GET", `/api/orgs/${a.orgId}/keys`],
      ["POST", `/api/orgs/${a.orgId}/keys`, {}],
      ["DELETE", `/api/orgs/${a.orgId}/members/${a.member.id}`],
      ["PATCH", `/api/orgs/${a.orgId}/members/${a.member.id}/role`, { role: "viewer" }],
      ["POST", `/api/orgs/${a.orgId}/admin/transfer`, { toUserId: a.executive.id }],
      ["GET", `/api/orgs/${a.orgId}/public-workspace`],
    ];
    for (const [m, path, body] of attempts) expect((await api(b.admin, m, path, body)).status, `${m} ${path}`).toBe(404);
    expect((await memberRow(a.orgId, a.member.id))!.role).toBe("member");
  });

  it("no plaintext key or key hash ever reaches the audit log", async () => {
    const o = await orgWith(["member"]);
    const k = await mint(o);
    const p = await person();
    await api(p, "POST", "/api/orgs/join", { roleKey: k.key });
    await api(o.admin, "DELETE", `/api/orgs/${o.orgId}/keys/${k.id}`);
    const dump = JSON.stringify(await t.db.select().from(auditLog));
    expect(dump).not.toContain(k.key);
    expect(dump).not.toContain(await sha256Hex(k.key));
    expect(dump).not.toContain(SESSION_COOKIE);
  });
});
