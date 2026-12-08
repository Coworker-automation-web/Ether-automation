import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, sleep, until } from "./helpers/harness";
import { YClient } from "./helpers/yclient";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h.dispose();
});

const WS = () => h.world.publicWorkspaceId;
const histPath = (ws = WS()) => `/api/workspaces/${ws}/history`;

interface Snap { id: string; kind: string; title: string | null; summary_status: string; bytes: number; created_at: number }
const list = async (query = "", ws = WS()) => {
  const res = await h.api("member", "GET", `${histPath(ws)}${query}`);
  return res.json as { snapshots: Snap[]; nextCursor?: string | null };
};

async function client(who: "admin" | "member" | "viewer", ws = WS()): Promise<YClient> {
  const r = await h.connect(who, ws);
  const c = new YClient(r.webSocket!);
  await until(() => c.synced);
  return c;
}

describe("history: named versions and listing", () => {
  it("names a version, lists newest first with paging, and enforces roles", async () => {
    const c = await client("member");
    c.setOnly("draft one");
    await sleep(200);

    const a = await h.api("member", "POST", histPath(), { title: "First" });
    expect(a.status).toBe(201);
    const first = (a.json as { snapshot: Snap }).snapshot;
    expect(first).toMatchObject({ kind: "named", title: "First", summary_status: "none" });
    expect(first.bytes).toBeGreaterThan(0);

    const b = await h.api("member", "POST", histPath(), { title: "Second" });
    expect(b.status).toBe(201);

    const all = await list();
    expect(all.snapshots.map((s) => s.title).slice(0, 2)).toEqual(["Second", "First"]);

    const p1 = await list("?limit=1");
    expect(p1.snapshots).toHaveLength(1);
    expect(p1.nextCursor).toBeTruthy();
    const p2 = await list(`?limit=1&before=${encodeURIComponent(p1.nextCursor!)}`);
    expect(p2.snapshots[0]!.id).not.toBe(p1.snapshots[0]!.id);

    expect((await h.api("member", "GET", `${histPath()}?before=bogus`)).status).toBe(400);
    expect((await h.api("viewer", "GET", histPath())).status).toBe(200);
    expect((await h.api("viewer", "POST", histPath(), { title: "No" })).status).toBe(403);
    expect((await h.api("nonMember", "GET", histPath())).status).toBe(404);
    expect((await h.api("member", "POST", histPath(), { title: "" })).status).toBe(400);
    c.close();
  });

  it("writes an audit row for a named version and for nothing it must not record", async () => {
    const rows = await h.t.d1.prepare(`SELECT action, meta FROM audit_log WHERE action IN ('snapshot.name')`).all<{ action: string; meta: string }>();
    expect(rows.results.length).toBeGreaterThan(0);
    for (const r of rows.results) expect(r.meta).not.toMatch(/First|Second/); // titles are content
  });
});

describe("history: restore", () => {
  it("round-trips: pre_restore is taken first, the live doc is replaced over the socket, and the safety copy restores too", async () => {
    const ws = h.world.personalWorkspaceId; // owner: member
    const c = await client("member", ws);
    c.setOnly("version A");
    await sleep(200);
    const named = await h.api("member", "POST", histPath(ws), { title: "A" });
    const aId = (named.json as { snapshot: Snap }).snapshot.id;

    const watcher = await client("member", ws); // a second tab of the same user
    c.setOnly("version B");
    await until(() => watcher.text().includes("version B"));

    const res = await h.api("member", "POST", `${histPath(ws)}/${aId}/restore`);
    expect(res.status).toBe(200);
    const { restoredSnapshotId, preRestoreSnapshotId } = res.json as { restoredSnapshotId: string; preRestoreSnapshotId: string };
    expect(restoredSnapshotId).toBe(aId);

    await until(() => c.text().includes("version A") && watcher.text().includes("version A"));
    expect(c.text()).not.toContain("version B");

    const snaps = (await list("", ws)).snapshots;
    const pre = snaps.find((s) => s.id === preRestoreSnapshotId);
    expect(pre?.kind).toBe("pre_restore");

    // The safety copy holds what was live (B); restoring it brings B back.
    const back = await h.api("member", "POST", `${histPath(ws)}/${preRestoreSnapshotId}/restore`);
    expect(back.status).toBe(200);
    await until(() => c.text().includes("version B"));

    const audit = await h.t.d1.prepare(`SELECT action FROM audit_log WHERE actor_id = ?1 AND action IN ('snapshot.restore','snapshot.pre_restore')`).bind(h.world.principals.member.userId).all<{ action: string }>();
    expect(audit.results.map((r) => r.action)).toEqual(expect.arrayContaining(["snapshot.restore", "snapshot.pre_restore"]));
    c.close();
    watcher.close();
  });

  it("refuses a snapshot of another workspace (404), a viewer (403) and an outsider (404)", async () => {
    const other = (await list("", h.world.personalWorkspaceId)).snapshots[0]!;
    expect((await h.api("member", "POST", `${histPath(WS())}/${other.id}/restore`)).status).toBe(404);
    const pub = (await list()).snapshots[0]!;
    expect((await h.api("viewer", "POST", `${histPath()}/${pub.id}/restore`)).status).toBe(403);
    expect((await h.api("nonMember", "POST", `${histPath()}/${pub.id}/restore`)).status).toBe(404);
  });
});

describe("history: automatic snapshots (room timing scaled down: min 2 s, quiet 0.4 s)", () => {
  const autos = async (ws: string) =>
    (await h.t.d1.prepare(`SELECT id FROM snapshots WHERE workspace_id = ?1 AND kind = 'auto'`).bind(ws).all<{ id: string }>()).results.length;

  it("writes nothing while typing, one snapshot after the quiet period, none when unchanged, another only after the minimum interval", async () => {
    const ws = h.world.personalWorkspaceId;
    const c = await client("member", ws);
    const before = await autos(ws);
    for (let i = 0; i < 25; i += 1) {
      c.addParagraph(`k${i}`);
      await sleep(10);
    }
    expect(await autos(ws)).toBe(before); // no per-keystroke D1 writes
    await until(async () => (await autos(ws)) === before + 1, 8000);

    await sleep(3000); // idle: the state is unchanged, so no second snapshot
    expect(await autos(ws)).toBe(before + 1);

    c.addParagraph("again");
    await until(async () => (await autos(ws)) === before + 2, 8000);
    c.close();
  }, 30_000);
});

describe("history: size limit", () => {
  it("skips an auto snapshot and answers 413 for a named one when the compressed state exceeds the blob cap", async () => {
    const small = await createHarness({ maxBlob: 400 });
    try {
      const ws = small.world.personalWorkspaceId;
      const r = await small.connect("member", ws);
      const c = new YClient(r.webSocket!);
      await until(() => c.synced);
      c.addParagraph(Buffer.from(crypto.getRandomValues(new Uint8Array(2000))).toString("base64"));
      await sleep(200);
      const res = await small.api("member", "POST", `/api/workspaces/${ws}/history`, { title: "big" });
      expect(res.status).toBe(413);
      await sleep(3500); // an auto snapshot would have fired by now
      const n = await small.t.d1.prepare(`SELECT COUNT(*) AS n FROM snapshots WHERE workspace_id = ?1`).bind(ws).first<{ n: number }>();
      expect(n?.n).toBe(0);
      c.close();
    } finally {
      await small.dispose();
    }
  }, 30_000);
});
