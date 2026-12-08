import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MAX_BLOB_BYTES, SNAPSHOT_RETENTION } from "../src/lib/limits";
import { insertSnapshot } from "../src/lib/snapshots";
import { createTestDb, seedOrg, seedUser, type TestDb } from "./helpers/db";

let t: TestDb;
let workspaceId: string;
beforeAll(async () => {
  t = await createTestDb();
  const admin = await seedUser(t.db);
  workspaceId = (await seedOrg(t.db, admin)).publicWorkspaceId;
});
afterAll(() => t.dispose());

const bytes = (n: number) => new Uint8Array(n).fill(7);
const count = async (kind: string) =>
  (await t.d1.prepare(`SELECT COUNT(*) n FROM snapshots WHERE workspace_id = ?1 AND kind = ?2`).bind(workspaceId, kind).first<{ n: number }>())!.n;

describe("insertSnapshot", () => {
  it("writes the index row, the bytes and the audit row in ONE batch", async () => {
    let batches = 0;
    let statements = 0;
    let singles = 0;
    const spy = new Proxy(t.d1, {
      get(target, prop, recv) {
        if (prop === "batch") return (s: unknown[]) => ((batches += 1), (statements += s.length), target.batch(s as D1PreparedStatement[]));
        if (prop === "exec") return () => (singles += 1);
        return Reflect.get(target, prop, recv) as unknown;
      },
    });
    const snap = await insertSnapshot(spy, { workspaceId, kind: "named", title: "t", data: bytes(100), createdAt: 1000, audit: { orgId: null, actorId: "u", action: "snapshot.name" } });
    expect(batches).toBe(1);
    expect(statements).toBe(3); // snapshots, snapshot_data, audit_log (named: no pruning)
    expect(singles).toBe(0);
    const stored = await t.d1.prepare(`SELECT length(data) n FROM snapshot_data WHERE snapshot_id = ?1`).bind(snap.id).first<{ n: number }>();
    expect(stored?.n).toBe(100);
    expect(snap.bytes).toBe(100);
  });

  it("keeps only the newest N auto snapshots, removes their bytes with them, and never prunes named ones", async () => {
    const named = await count("named");
    for (let i = 0; i < SNAPSHOT_RETENTION.auto + 6; i += 1) {
      await insertSnapshot(t.d1, { workspaceId, kind: "auto", title: null, data: bytes(10 + i), createdAt: 2000 + i });
    }
    expect(await count("auto")).toBe(SNAPSHOT_RETENTION.auto);
    expect(await count("named")).toBe(named);
    const oldest = await t.d1.prepare(`SELECT MIN(created_at) m FROM snapshots WHERE workspace_id = ?1 AND kind = 'auto'`).bind(workspaceId).first<{ m: number }>();
    expect(oldest?.m).toBe(2006); // the first six were dropped
    const orphans = await t.d1.prepare(`SELECT COUNT(*) n FROM snapshot_data WHERE snapshot_id NOT IN (SELECT id FROM snapshots)`).first<{ n: number }>();
    expect(orphans?.n).toBe(0);
  });

  it("prunes pre_restore copies on their own cap", async () => {
    for (let i = 0; i < SNAPSHOT_RETENTION.pre_restore + 3; i += 1) {
      await insertSnapshot(t.d1, { workspaceId, kind: "pre_restore", title: null, data: bytes(5), createdAt: 5000 + i });
    }
    expect(await count("pre_restore")).toBe(SNAPSHOT_RETENTION.pre_restore);
  });

  it("refuses more than MAX_BLOB_BYTES and writes nothing", async () => {
    const before = await count("named");
    await expect(insertSnapshot(t.d1, { workspaceId, kind: "named", title: "big", data: bytes(MAX_BLOB_BYTES + 1), createdAt: 9 })).rejects.toThrow(RangeError);
    expect(await count("named")).toBe(before);
  });
});
