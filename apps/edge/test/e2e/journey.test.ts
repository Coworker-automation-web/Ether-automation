import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, sleep, until } from "../helpers/harness";
import { APP_ORIGIN } from "../helpers/world";
import { YClient } from "../helpers/yclient";

/**
 * One complete life of an organisation, over real workerd, with real Google-style sign-in (a fake provider),
 * real Durable Objects and the scripted fake AI. Every step is an HTTP or WebSocket call a browser makes.
 */
let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h.dispose();
});

interface Person { name: string; email: string; sub: string; cookie: string; userId: string }
const people: Record<string, Person> = {};

const cookieValue = (setCookie: string[], name: string): string | undefined => {
  const hit = setCookie.find((c) => c.startsWith(`${name}=`));
  return hit?.split(";")[0];
};

/** The whole sign-in dance: start, Google round trip (faked), callback, session cookie. */
async function signIn(key: string, name: string): Promise<Person> {
  const email = `${key}@example.com`;
  const start = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/auth/google?next=/app`, { redirect: "manual" });
  expect(start.status).toBe(302);
  const location = new URL(start.headers.get("location")!);
  expect(location.origin).toBe("https://accounts.google.com");
  const state = location.searchParams.get("state")!;
  const nonce = location.searchParams.get("nonce")!;
  const flow = cookieValue(start.headers.getSetCookie(), "__Host-ether_oauth")!;
  expect(flow).toBeTruthy();

  await h.mf.dispatchFetch(`${APP_ORIGIN}/__test/google/token`, {
    method: "POST",
    body: JSON.stringify({ sub: `sub-${key}`, email, name, nonce }),
  });
  const cb = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/auth/google/callback?code=abc&state=${state}`, { redirect: "manual", headers: { cookie: flow } });
  expect(cb.status).toBe(302);
  expect(new URL(cb.headers.get("location")!, APP_ORIGIN).pathname).toBe("/app");
  const cookie = cookieValue(cb.headers.getSetCookie(), "__Host-ether_session")!;
  expect(cookie).toBeTruthy();

  const me = await call({ cookie }, "GET", "/api/me");
  expect(me.status).toBe(200);
  const person = { name, email, sub: `sub-${key}`, cookie, userId: (me.json as { user: { id: string } }).user.id };
  people[key] = person;
  return person;
}

async function call(who: { cookie: string }, method: string, path: string, body?: unknown) {
  const res = await h.mf.dispatchFetch(`${APP_ORIGIN}${path}`, {
    method,
    headers: { origin: APP_ORIGIN, cookie: who.cookie, ...(body !== undefined ? { "content-type": "application/json" } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json: unknown;
  try { json = JSON.parse(text); } catch { json = undefined; }
  return { status: res.status, json, text };
}

async function room(who: { cookie: string }, workspaceId: string): Promise<YClient> {
  const res = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/ws/${workspaceId}`, { headers: { origin: APP_ORIGIN, upgrade: "websocket", cookie: who.cookie } });
  if (!res.webSocket) throw new Error(`ws refused: ${res.status}`);
  res.webSocket.accept();
  const c = new YClient(res.webSocket);
  await until(() => c.synced);
  return c;
}

let orgId = "";
let wsId = "";

describe("the whole journey", () => {
  it("1. sign in with Google and create an organisation", async () => {
    const ada = await signIn("ada", "Ada Lovelace");
    expect(((await call(ada, "GET", "/api/me")).json as { memberships: unknown[] }).memberships).toEqual([]);
    const created = await call(ada, "POST", "/api/orgs", { name: "Analytical Engines" });
    expect(created.status).toBe(201);
    const org = (created.json as { org: { id: string; publicWorkspaceId: string } }).org;
    orgId = org.id;
    wsId = org.publicWorkspaceId;
    const me = (await call(ada, "GET", "/api/me")).json as { memberships: Array<{ role: string; orgId: string }> };
    expect(me.memberships).toMatchObject([{ role: "admin", orgId }]);
  });

  it("2. the admin mints keys; a second person signs in and joins with one", async () => {
    const ada = people.ada!;
    const minted = await call(ada, "POST", `/api/orgs/${orgId}/keys`, { role: "member", label: "Grace" });
    expect(minted.status).toBe(201);
    const key = (minted.json as { key: string }).key;

    const grace = await signIn("grace", "Grace Hopper");
    const joined = await call(grace, "POST", "/api/orgs/join", { roleKey: key });
    expect(joined.status).toBe(200);
    expect(joined.json).toMatchObject({ role: "member", org: { id: orgId } });
    // The key was single use.
    const again = await signIn("grace2", "Someone Else");
    expect((await call(again, "POST", "/api/orgs/join", { roleKey: key })).json).toMatchObject({ error: { code: "key_exhausted" } });
    const listed = await call(ada, "GET", `/api/orgs/${orgId}/keys`);
    expect(listed.text).not.toContain(key);
  });

  it("3. a viewer key works too; both write roles edit the same document live, the viewer only reads", async () => {
    const ada = people.ada!;
    const grace = people.grace!;
    const vk = (await call(ada, "POST", `/api/orgs/${orgId}/keys`, { role: "viewer" })).json as { key: string };
    const alan = await signIn("alan", "Alan Turing");
    expect((await call(alan, "POST", "/api/orgs/join", { roleKey: vk.key })).status).toBe(200);

    const a = await room(ada, wsId);
    const g = await room(grace, wsId);
    const v = await room(alan, wsId);
    a.addParagraph("Notes on the engine");
    g.addParagraph("Reviewed by Grace");
    await until(() => a.text().includes("Reviewed by Grace") && g.text().includes("Notes on the engine") && v.text().includes("Notes on the engine"));
    expect(a.text()).toBe(g.text());
    expect(v.text()).toBe(a.text());

    v.addParagraph("VIEWER SNEAKS IN");
    await sleep(500);
    expect(a.text()).not.toContain("VIEWER SNEAKS IN");
    expect((await call(alan, "POST", `/api/workspaces/${wsId}/history`, { title: "nope" })).status).toBe(403);
    [a, g, v].forEach((c) => c.close());
  });

  it("4. AI generation streams and is counted", async () => {
    const grace = people.grace!;
    const res = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/ai/generate`, {
      method: "POST",
      headers: { origin: APP_ORIGIN, cookie: grace.cookie, "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: wsId, tool: "write", agent: "default", prompt: "Draft an intro", web: false }),
    });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.trim().split("\n\n").at(-1)).toMatch(/^event: done/);
    const usage = (await call(grace, "GET", `/api/ai/usage?orgId=${orgId}`)).json as { generations: { used: number } };
    expect(usage.generations.used).toBe(1);
  });

  it("5. name a version, change the document, restore: everyone sees the old text, and a safety copy exists", async () => {
    const ada = people.ada!;
    const grace = people.grace!;
    const a = await room(ada, wsId);
    const g = await room(grace, wsId);
    await until(() => a.text().includes("Notes on the engine"));
    const named = await call(ada, "POST", `/api/workspaces/${wsId}/history`, { title: "Before the rewrite" });
    expect(named.status).toBe(201);
    const v1 = (named.json as { snapshot: { id: string } }).snapshot.id;

    a.setOnly("A completely different document");
    await until(() => g.text().includes("A completely different document"));

    const restored = await call(ada, "POST", `/api/workspaces/${wsId}/history/${v1}/restore`);
    expect(restored.status).toBe(200);
    const { preRestoreSnapshotId } = restored.json as { preRestoreSnapshotId: string };
    await until(() => g.text().includes("Notes on the engine") && a.text().includes("Reviewed by Grace"));
    expect(g.text()).not.toContain("completely different");

    const hist = (await call(grace, "GET", `/api/workspaces/${wsId}/history`)).json as { snapshots: Array<{ id: string; kind: string }> };
    expect(hist.snapshots.find((s) => s.id === preRestoreSnapshotId)?.kind).toBe("pre_restore");
    a.close();
    g.close();
  });

  it("6. removing a member closes their socket with 4410 and their next request is 404", async () => {
    const ada = people.ada!;
    const grace = people.grace!;
    const g = await room(grace, wsId);
    expect((await call(ada, "DELETE", `/api/orgs/${orgId}/members/${grace.userId}`)).status).toBe(204);
    await until(() => g.closeCode !== null);
    expect(g.closeCode).toBe(4410);
    expect((await call(grace, "GET", `/api/orgs/${orgId}/members`)).status).toBe(404);
    expect((await call(grace, "GET", `/api/workspaces/${wsId}/history`)).status).toBe(404);
    expect((await call(grace, "GET", "/api/me")).json).toMatchObject({ memberships: [] });
  });

  it("7. admin transfer: promote, hand over, and the old admin loses admin powers", async () => {
    const ada = people.ada!;
    const alan = people.alan!;
    expect((await call(ada, "PATCH", `/api/orgs/${orgId}/members/${alan.userId}/role`, { role: "executive" })).status).toBe(200);
    expect((await call(ada, "POST", `/api/orgs/${orgId}/admin/transfer`, { toUserId: alan.userId })).status).toBe(200);

    const members = (await call(alan, "GET", `/api/orgs/${orgId}/members`)).json as { members: Array<{ userId: string; role: string }> };
    expect(members.members.filter((m) => m.role === "admin")).toHaveLength(1);
    expect(members.members.find((m) => m.userId === alan.userId)?.role).toBe("admin");
    expect(members.members.find((m) => m.userId === ada.userId)?.role).toBe("executive");
    expect((await call(ada, "POST", `/api/orgs/${orgId}/keys`, { role: "member" })).status).toBe(403);
    expect((await call(alan, "POST", `/api/orgs/${orgId}/keys`, { role: "member" })).status).toBe(201);
  });

  it("8. sign out ends the session", async () => {
    const ada = people.ada!;
    expect((await call(ada, "POST", "/api/auth/logout")).status).toBe(204);
    expect((await call(ada, "GET", "/api/me")).status).toBe(401);
  });
});
