import { WS_CLOSE } from "@ether/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, sleep, tempDir, until } from "./helpers/harness";
import { YClient } from "./helpers/yclient";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h.dispose();
});

async function join(who: Parameters<Harness["connect"]>[0], ws = h.world.publicWorkspaceId): Promise<YClient> {
  const res = await h.connect(who, ws);
  if (!res.webSocket) throw new Error(`connect failed: ${res.status}`);
  const c = new YClient(res.webSocket);
  await until(() => c.synced);
  return c;
}

describe("rooms: Yjs sync", () => {
  it("two writers converge, and a late joiner receives the whole document", async () => {
    const a = await join("admin");
    const b = await join("member");
    a.addParagraph("from admin");
    b.addParagraph("from member");
    await until(() => a.text().includes("from member") && b.text().includes("from admin"));
    expect(a.text()).toBe(b.text());

    const late = await join("executive");
    await until(() => late.text() === a.text());
    expect(late.text()).toContain("from admin");
    [a, b, late].forEach((c) => c.close());
  });

  it("drops a viewer's document updates but lets the viewer read", async () => {
    const member = await join("member");
    const viewer = await join("viewer");
    member.addParagraph("members write");
    await until(() => viewer.text().includes("members write"));

    viewer.addParagraph("VIEWER WRITE");
    await sleep(400);
    expect(member.text()).not.toContain("VIEWER WRITE");
    const fresh = await join("admin");
    await until(() => fresh.text().includes("members write"));
    expect(fresh.text()).not.toContain("VIEWER WRITE");
    [member, viewer, fresh].forEach((c) => c.close());
  });

  it("relays presence from a viewer and echoes it to the sender", async () => {
    const member = await join("member");
    const viewer = await join("viewer");
    viewer.announce(4242, 1, { user: { name: "V" } });
    await until(() => member.awareness.some((m) => m.some(([id]) => id === 4242)));
    await until(() => viewer.awareness.some((m) => m.some(([id]) => id === 4242)));
    [member, viewer].forEach((c) => c.close());
  });

  it("refuses presence for an id another socket owns, and removes presence on close", async () => {
    const a = await join("admin");
    const b = await join("member");
    a.announce(111, 1, { n: "a" });
    await until(() => b.awareness.some((m) => m.some(([id]) => id === 111)));
    const before = b.awareness.length;
    b.announce(111, 99, { n: "hijack" }); // 111 belongs to a
    await sleep(300);
    expect(b.awareness.slice(before).flat().some(([, , s]) => s.includes("hijack"))).toBe(false);

    a.close();
    await until(() => b.awareness.flat().some(([id, , s]) => id === 111 && s === "null"));
    b.close();
  });

  it("a personal workspace is served to its owner only", async () => {
    const owner = await join("member", h.world.personalWorkspaceId);
    owner.addParagraph("private");
    await until(() => owner.text().includes("private"));
    owner.close();
    const other = await h.connect("admin", h.world.personalWorkspaceId);
    expect(other.status).toBe(404);
  });
});

describe("rooms: limits", () => {
  it("closes with 4413 when one message is too large", async () => {
    const a = await join("admin");
    a.sendRaw(new Uint8Array(1_100_000));
    await until(() => a.closeCode !== null);
    expect(a.closeCode).toBe(WS_CLOSE.tooLarge);
  });

  it("closes with 4413 when an update would push the document past its cap", async () => {
    const a = await join("admin");
    const noise = new Uint8Array(900_000);
    crypto.getRandomValues(noise.subarray(0, 65_536)); // getRandomValues is capped at 64 KiB per call
    for (let off = 65_536; off < noise.length; off += 65_536) crypto.getRandomValues(noise.subarray(off, Math.min(off + 65_536, noise.length)));
    const text = Buffer.from(noise).toString("base64");
    a.addParagraph(text.slice(0, 900_000));
    await sleep(300);
    a.addParagraph(text.slice(0, 900_000)); // second ~0.9 MB: total above 1.5 MB
    await until(() => a.closeCode !== null, 10_000);
    expect(a.closeCode).toBe(WS_CLOSE.tooLarge);
  }, 30_000);
});

describe("rooms: membership changes close sockets", () => {
  it("removal closes with 4410 and the next request is 404", async () => {
    const m = await join("executive");
    const res = await h.api("admin", "DELETE", `/api/orgs/${h.world.orgId}/members/${h.world.principals.executive.userId}`);
    expect(res.status).toBe(204);
    await until(() => m.closeCode !== null);
    expect(m.closeCode).toBe(WS_CLOSE.accessRevoked);
    expect((await h.api("executive", "GET", `/api/orgs/${h.world.orgId}/members`)).status).toBe(404);
    expect((await h.connect("executive", h.world.publicWorkspaceId)).status).toBe(404);
  });

  it("a role change closes with 4409; the reconnect carries the new role", async () => {
    const m = await join("member");
    const res = await h.api("admin", "PATCH", `/api/orgs/${h.world.orgId}/members/${h.world.principals.member.userId}/role`, { role: "viewer" });
    expect(res.status).toBe(200);
    await until(() => m.closeCode !== null);
    expect(m.closeCode).toBe(WS_CLOSE.roleChanged);

    const again = await join("member");
    again.addParagraph("now a viewer");
    await sleep(400);
    const reader = await join("admin");
    await sleep(300);
    expect(reader.text()).not.toContain("now a viewer");
    again.close();
    reader.close();
  });
});

describe("rooms: persistence", () => {
  it("survives a full restart (incremental rows, then compaction)", async () => {
    const dir = tempDir();
    let first: Harness | undefined;
    let second: Harness | undefined;
    try {
      first = await createHarness({ persistDir: dir.dir });
      const ws = first.world.publicWorkspaceId;
      const r1 = await first.connect("admin", ws);
      const c1 = new YClient(r1.webSocket!);
      await until(() => c1.synced);
      c1.addParagraph("kept across restart");
      await sleep(200);
      c1.close(); // the last collaborator leaving flushes at once
      await sleep(400);

      const r2 = await first.connect("admin", ws);
      const c2 = new YClient(r2.webSocket!);
      await until(() => c2.synced);
      const big = Buffer.from(crypto.getRandomValues(new Uint8Array(48_000))).toString("base64");
      for (let i = 0; i < 8; i += 1) c2.addParagraph(`${i}:${big}`); // > 256 KiB: triggers compaction
      await sleep(600);
      c2.close();
      await sleep(400);
      const expected = c2.text();

      const world = first.world;
      await first.dispose();
      first = undefined;

      second = await createHarness({ persistDir: dir.dir, world });
      const r3 = await second.connect("admin", ws);
      expect(r3.webSocket, `status ${r3.status}`).not.toBeNull();
      const c3 = new YClient(r3.webSocket!);
      await until(() => c3.synced);
      await until(() => c3.text() === expected);
      expect(c3.text()).toContain("kept across restart");
      c3.close();
    } finally {
      await first?.dispose();
      await second?.dispose();
      dir.cleanup();
    }
  }, 60_000);
});
