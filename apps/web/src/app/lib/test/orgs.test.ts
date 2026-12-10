import { MAX_UPLOAD_BYTES, ROLE_KEY_REGEX } from "@ether/shared";
import { describe, expect, it, vi } from "vitest";
import { createHttpApi } from "../client/http";
import { ApiError } from "../errors";
import { MOCK_JOIN_KEYS } from "../fake/orgs";
import { createMockFetch } from "../mock";

const NOW = 1_800_000_000;

function setup(options: Parameters<typeof createMockFetch>[0] = {}) {
  const onUnauthorized = vi.fn();
  const fetchImpl = createMockFetch({ now: () => NOW, delayMs: 0, streamDelayMs: 0, ...options });
  return { api: createHttpApi({ fetchImpl, onUnauthorized }), onUnauthorized };
}

async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (err) {
    if (err instanceof ApiError) return err.code;
    throw err;
  }
  return "no error";
}

describe("organisations over the wire (mock backend, real client)", () => {
  it("creates an organisation and becomes its admin", async () => {
    const { api } = setup();
    const org = await api.createOrg("  Acme Labs ");
    expect(org.name).toBe("Acme Labs");
    const me = await api.getMe();
    expect(me.memberships.find((m) => m.orgId === org.id)).toMatchObject({ role: "admin", publicWorkspaceId: org.publicWorkspaceId });
  });

  it("rejects a too-short organisation name before it is sent", async () => {
    expect(await code(setup().api.createOrg("A"))).toBe("validation");
  });

  it("joins with a role key, normalising spaces and case, and then reports already_member", async () => {
    const { api } = setup();
    const messy = ` ${MOCK_JOIN_KEYS.member.toLowerCase().replace(/-/g, " - ")} `;
    const joined = await api.joinOrg(messy);
    expect(joined.role).toBe("member");
    expect(joined.org.name).toBe("Design Guild");
    expect((await api.getMe()).memberships.map((m) => m.orgId)).toContain(joined.org.id);
    expect(await code(api.joinOrg(MOCK_JOIN_KEYS.member))).toBe("already_member");
  });

  it("a viewer key joins as viewer", async () => {
    expect((await setup().api.joinOrg(MOCK_JOIN_KEYS.viewer)).role).toBe("viewer");
  });

  it.each([
    [MOCK_JOIN_KEYS.expired, "key_expired"],
    [MOCK_JOIN_KEYS.exhausted, "key_exhausted"],
    [MOCK_JOIN_KEYS.alreadyMember, "already_member"],
    ["ETH-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ", "key_invalid"],
    ["not a key", "key_invalid"],
  ])("join %s -> %s", async (key, expected) => {
    expect(await code(setup().api.joinOrg(key))).toBe(expected);
  });

  it("an organisation the caller is not in answers 404, not 403", async () => {
    const { api } = setup();
    expect(await code(api.listMembers("org-other"))).toBe("not_found");
    expect(await code(api.getPublicWorkspace("org-other"))).toBe("not_found");
    expect(await code(api.listRoleKeys("org-other"))).toBe("not_found");
  });
});

describe("members", () => {
  it("lists members with roles and the executive's delegation flag", async () => {
    const members = await setup().api.listMembers("org-demo");
    expect(members.map((m) => m.role).sort()).toEqual(["admin", "executive", "executive", "member", "viewer"]);
    expect(members.find((m) => m.userId === "user-arjun")?.aiKeyDelegated).toBe(true);
  });

  it("changes a role, and delegation only sticks on executives", async () => {
    const { api } = setup();
    const promoted = await api.changeRole("org-demo", "user-meera", { role: "executive", aiKeyDelegated: true });
    expect(promoted).toMatchObject({ role: "executive", aiKeyDelegated: true });
    const demoted = await api.changeRole("org-demo", "user-meera", { role: "viewer" });
    expect(demoted.role).toBe("viewer");
    expect(demoted.aiKeyDelegated).toBeUndefined();
  });

  it("never changes or removes the admin (last_admin), and admin is not assignable", async () => {
    const { api } = setup({ role: "member" });
    // As a member the caller may not manage anyone at all.
    expect(await code(api.changeRole("org-demo", "user-dev", { role: "member" }))).toBe("forbidden");
    expect(await code(api.removeMember("org-demo", "user-dev"))).toBe("forbidden");

    const admin = setup().api;
    expect(await code(admin.removeMember("org-demo", "user-demo"))).toBe("last_admin");
    expect(await code(admin.changeRole("org-demo", "user-demo", { role: "member" }))).toBe("last_admin");
    expect(await code(admin.changeRole("org-demo", "user-dev", { role: "admin" as never }))).toBe("validation");
  });

  it("removes a member", async () => {
    const { api } = setup();
    await api.removeMember("org-demo", "user-dev");
    expect((await api.listMembers("org-demo")).map((m) => m.userId)).not.toContain("user-dev");
    expect(await code(api.removeMember("org-demo", "user-dev"))).toBe("not_found");
  });

  it("transfers admin only to an executive, and the caller becomes an executive", async () => {
    const { api } = setup();
    expect(await code(api.transferAdmin("org-demo", "user-meera"))).toBe("invalid_transfer_target");
    expect(await api.transferAdmin("org-demo", "user-arjun")).toBe("user-arjun");
    const me = await api.getMe();
    expect(me.memberships[0]?.role).toBe("executive");
    // No longer admin: management calls are refused.
    expect(await code(api.removeMember("org-demo", "user-dev"))).toBe("forbidden");
    expect(await code(api.listRoleKeys("org-demo"))).toBe("forbidden");
  });

  it("viewers and members can read the member list", async () => {
    expect((await setup({ role: "viewer" }).api.listMembers("org-demo")).length).toBeGreaterThan(0);
  });
});

describe("role keys", () => {
  it("returns the plaintext once, in the ETH-XXXX format, and never lists it", async () => {
    const { api } = setup();
    const minted = await api.mintRoleKey("org-demo", { role: "viewer", label: "Press", expiresInHours: 48, maxUses: 3 });
    expect(minted.key).toMatch(ROLE_KEY_REGEX);
    expect(minted).toMatchObject({ role: "viewer", label: "Press", maxUses: 3, expiresAt: NOW + 48 * 3600 });

    const listed = await api.listRoleKeys("org-demo");
    const entry = listed.find((k) => k.id === minted.id);
    expect(entry).toMatchObject({ uses: 0, revokedAt: null });
    expect(JSON.stringify(listed)).not.toContain(minted.key);
    expect(Object.keys(entry ?? {})).not.toContain("key");
  });

  it("applies the contract defaults (member, 7 days, one use)", async () => {
    const minted = await setup().api.mintRoleKey("org-demo", {});
    expect(minted).toMatchObject({ role: "member", label: "", maxUses: 1, expiresAt: NOW + 7 * 24 * 3600 });
  });

  it("only admins mint, list and revoke", async () => {
    const { api } = setup({ role: "executive" });
    expect(await code(api.mintRoleKey("org-demo", {}))).toBe("forbidden");
    expect(await code(api.listRoleKeys("org-demo"))).toBe("forbidden");
    expect(await code(api.revokeRoleKey("org-demo", "key-1"))).toBe("forbidden");
  });

  it("revokes, idempotently", async () => {
    const { api } = setup();
    await api.revokeRoleKey("org-demo", "key-1");
    await api.revokeRoleKey("org-demo", "key-1");
    expect((await api.listRoleKeys("org-demo")).find((k) => k.id === "key-1")?.revokedAt).toBe(NOW);
    expect(await code(api.revokeRoleKey("org-demo", "nope"))).toBe("not_found");
  });
});

describe("workspaces", () => {
  it("reads the Public Workspace with the caller's role", async () => {
    const r = await setup({ role: "viewer" }).api.getPublicWorkspace("org-demo");
    expect(r.role).toBe("viewer");
    expect(r.workspace).toMatchObject({ id: "ws-public-demo", scope: "organisation", orgId: "org-demo" });
  });

  it("creates and lists personal workspaces, newest first", async () => {
    const { api } = setup();
    const made = await api.createPersonalWorkspace("  Trip plan ");
    expect(made).toMatchObject({ scope: "personal", orgId: null, title: "Trip plan" });
    expect((await api.listPersonalWorkspaces())[0]?.id).toBe(made.id);
  });
});

describe("logout", () => {
  it("is a POST that answers 204", async () => {
    await expect(setup().api.logout()).resolves.toBeUndefined();
  });

  it("a 401 on any call goes to the sign-in handler once", async () => {
    const { api, onUnauthorized } = setup({ isSignedIn: () => false });
    expect(await code(api.getMe())).toBe("unauthenticated");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });
});

describe("probeWorkspace maps the guard's answer, never throws for an HTTP status", () => {
  const respond = (status: number, body: unknown = { error: { code: "internal", message: "x" } }): typeof fetch =>
    () => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } }));
  const probe = (fetchImpl: typeof fetch, onUnauthorized = vi.fn()) =>
    createHttpApi({ fetchImpl, onUnauthorized }).probeWorkspace("ws1");

  it("200 -> ok", async () => {
    expect(await probe(respond(200, { snapshots: [] }))).toBe("ok");
  });

  it("401 -> unauthenticated, and the sign-in handler runs", async () => {
    const onUnauthorized = vi.fn();
    expect(await probe(respond(401, { error: { code: "unauthenticated", message: "x" } }), onUnauthorized)).toBe("unauthenticated");
    expect(onUnauthorized).toHaveBeenCalledTimes(1);
  });

  it.each([
    [403, "forbidden"],
    [404, "not_found"],
  ])("%i -> forbidden (404 means no access, by design)", async (status, errorCode) => {
    expect(await probe(respond(status, { error: { code: errorCode, message: "x" } }))).toBe("forbidden");
  });

  it("429, 5xx and a network failure -> unknown (keep retrying)", async () => {
    expect(await probe(respond(429, { error: { code: "rate_limited", message: "x", resetAt: NOW + 5 } }))).toBe("unknown");
    expect(await probe(respond(500))).toBe("unknown");
    expect(await probe(() => Promise.reject(new TypeError("Failed to fetch")))).toBe("unknown");
  });

  it("asks for one snapshot at most (the cheap read behind the socket guard)", async () => {
    const seen: string[] = [];
    await probe((input) => {
      seen.push(String(input));
      return Promise.resolve(new Response(JSON.stringify({ snapshots: [] }), { status: 200 }));
    });
    expect(seen).toEqual(["/api/workspaces/ws1/history?limit=1"]);
  });
});

describe("upload size", () => {
  const file = (size: number) => new File([new Uint8Array(size)], "a.txt", { type: "text/plain" });

  it("rejects an oversized or empty file client-side, without a request", async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const api = createHttpApi({ fetchImpl });
    expect(await code(api.uploadToPublicWorkspace("org-demo", file(MAX_UPLOAD_BYTES + 1)))).toBe("payload_too_large");
    expect(await code(api.uploadToPublicWorkspace("org-demo", file(0)))).toBe("validation");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("accepts a file at exactly the limit", async () => {
    const upload = await setup().api.uploadToPublicWorkspace("org-demo", file(MAX_UPLOAD_BYTES));
    expect(upload.size).toBe(MAX_UPLOAD_BYTES);
  });
});
