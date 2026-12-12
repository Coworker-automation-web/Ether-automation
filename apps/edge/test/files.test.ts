import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness } from "./helpers/harness";
import { APP_ORIGIN } from "./helpers/world";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h.dispose();
});

const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

/** Builds the multipart body by hand: the test runtime's own FormData and the Worker's are different classes. */
async function upload(who: "member" | "admin", name: string, bytes: Uint8Array, type: string, visibility: "private" | "published") {
  const boundary = "----ether-test-boundary";
  const enc = new TextEncoder();
  const head = enc.encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="visibility"\r\n\r\n${visibility}\r\n` +
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replace(/"/g, "%22")}"\r\nContent-Type: ${type}\r\n\r\n`,
  );
  const tail = enc.encode(`\r\n--${boundary}--\r\n`);
  const body = new Uint8Array(head.length + bytes.length + tail.length);
  body.set(head, 0);
  body.set(bytes, head.length);
  body.set(tail, head.length + bytes.length);
  const res = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/orgs/${h.world.orgId}/public-workspace/uploads`, {
    method: "POST",
    headers: { origin: APP_ORIGIN, cookie: h.world.principals[who].cookie, "content-type": `multipart/form-data; boundary=${boundary}` },
    body,
  } as never);
  expect(res.status).toBe(201);
  return ((await res.json()) as { upload: { id: string } }).upload.id;
}
const list = async (who: Parameters<Harness["api"]>[0]) => (await h.api(who, "GET", "/api/files")).json as { files: Array<{ id: string; filename: string; mine: boolean; orgName: string; uploadedByName: string }> };

describe("files across your organisations", () => {
  it("shows published files to every active member, and private files only to the uploader", async () => {
    const pub = await upload("member", "published.png", PNG, "image/png", "published");
    const priv = await upload("member", "private.png", PNG, "image/png", "private");

    const mine = await list("member");
    expect(mine.files.map((f) => f.id)).toEqual(expect.arrayContaining([pub, priv]));
    expect(mine.files.find((f) => f.id === priv)?.mine).toBe(true);

    for (const who of ["viewer", "admin", "executive"] as const) {
      const ids = (await list(who)).files.map((f) => f.id);
      expect(ids, who).toContain(pub);
      expect(ids, who).not.toContain(priv);
    }
    expect(mine.files.find((f) => f.id === pub)).toMatchObject({ orgName: "Org" });
  });

  it("shows nothing to someone outside the org or removed from it, and 401 when signed out", async () => {
    await upload("admin", "only-members.png", PNG, "image/png", "published");
    expect((await list("nonMember")).files).toEqual([]);
    expect((await list("removed")).files).toEqual([]);
    expect((await h.api(null, "GET", "/api/files")).status).toBe(401);
  });
});

describe("downloading a file", () => {
  it("returns the exact bytes as an attachment with safe headers", async () => {
    const id = await upload("member", 'we"ird name.png', PNG, "image/png", "published");
    const res = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/files/${id}/download`, { headers: { cookie: h.world.principals.viewer.cookie } } as never);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    const disposition = res.headers.get("content-disposition") ?? "";
    expect(disposition.startsWith("attachment;")).toBe(true);
    expect(disposition).not.toMatch(/filename="[^"]*"[^;]*"/); // the quote in the name cannot break out
    expect(Array.from(new Uint8Array(await res.arrayBuffer()))).toEqual(Array.from(PNG));
  });

  it("a private file is a 404 for everyone but the uploader; so is any file for outsiders", async () => {
    const priv = await upload("member", "mine-only.png", PNG, "image/png", "private");
    const get = (who: Parameters<Harness["api"]>[0], id: string) => h.api(who, "GET", `/api/files/${id}/download`);
    expect((await get("member", priv)).status).toBe(200);
    expect((await get("admin", priv)).status).toBe(404);
    expect((await get("viewer", priv)).status).toBe(404);
    expect((await get("nonMember", priv)).status).toBe(404);
    expect((await get("removed", priv)).status).toBe(404);
    expect((await get(null, priv)).status).toBe(401);
    expect((await get("member", "01DOESNOTEXIST00000000000A")).status).toBe(404);
  });
});
