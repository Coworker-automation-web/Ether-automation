import { ROOM_HEADERS } from "@ether/shared";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import type { Env } from "../src/env";
import { createTestDb, type TestDb } from "./helpers/db";
import { APP_ORIGIN, buildWorld, type World } from "./helpers/world";

let t: TestDb;
let w: World;
beforeAll(async () => {
  t = await createTestDb();
  w = await buildWorld(t);
});
afterAll(() => t.dispose());

/** A room namespace that records exactly what the Worker forwards. */
function captureEnv() {
  const seen: Request[] = [];
  const ns = {
    idFromName: (name: string) => name,
    get: () => ({
      fetch: async (req: Request) => {
        seen.push(req);
        return new Response("room reached", { status: 200 });
      },
    }),
  } as unknown as DurableObjectNamespace;
  return { seen, env: { DB: t.d1, APP_ORIGIN, WORKSPACE_ROOM: ns } as unknown as Env };
}

const forged = {
  "x-ether-user-id": "someone-else",
  "X-Ether-Role": "admin",
  "x-ETHER-workspace-id": "another-workspace",
  "x-ether-anything": "1",
};

describe("ws.connect forwards only trusted headers", () => {
  it("strips every client x-ether-* header and sets ROOM_HEADERS from the guard", async () => {
    const { seen, env } = captureEnv();
    const res = await createApp().request(
      `/api/ws/${w.publicWorkspaceId}`,
      { headers: { upgrade: "websocket", origin: APP_ORIGIN, cookie: w.principals.viewer.cookie, authorization: "Bearer x", ...forged } },
      env,
    );
    expect(res.status).toBe(200);
    expect(seen).toHaveLength(1);
    const h = seen[0]!.headers;
    expect(h.get(ROOM_HEADERS.userId)).toBe(w.principals.viewer.userId);
    expect(h.get(ROOM_HEADERS.role)).toBe("viewer"); // not the forged "admin"
    expect(h.get(ROOM_HEADERS.workspaceId)).toBe(w.publicWorkspaceId);
    expect([...h.keys()].filter((k) => k.startsWith("x-ether-")).sort()).toEqual(Object.values(ROOM_HEADERS).sort());
    expect(h.get("cookie")).toBeNull();
    expect(h.get("authorization")).toBeNull();
    expect(new URL(seen[0]!.url).pathname).toBe("/ws"); // a client can never choose an internal path
  });

  it("a personal workspace reaches the room with role owner", async () => {
    const { seen, env } = captureEnv();
    await createApp().request(`/api/ws/${w.personalWorkspaceId}`, { headers: { upgrade: "websocket", origin: APP_ORIGIN, cookie: w.principals.member.cookie } }, env);
    expect(seen[0]!.headers.get(ROOM_HEADERS.role)).toBe("owner");
  });

  it("never reaches the room for a non-member, a removed member, a foreign personal workspace or without Origin or Upgrade", async () => {
    const { seen, env } = captureEnv();
    const app = createApp();
    const go = (path: string, headers: Record<string, string>) => app.request(path, { headers }, env);
    expect((await go(`/api/ws/${w.publicWorkspaceId}`, { upgrade: "websocket", origin: APP_ORIGIN, cookie: w.principals.nonMember.cookie })).status).toBe(404);
    expect((await go(`/api/ws/${w.publicWorkspaceId}`, { upgrade: "websocket", origin: APP_ORIGIN, cookie: w.principals.removed.cookie })).status).toBe(404);
    expect((await go(`/api/ws/${w.personalWorkspaceId}`, { upgrade: "websocket", origin: APP_ORIGIN, cookie: w.principals.admin.cookie })).status).toBe(404);
    expect((await go(`/api/ws/${w.publicWorkspaceId}`, { upgrade: "websocket", cookie: w.principals.admin.cookie })).status).toBe(403);
    expect((await go(`/api/ws/${w.publicWorkspaceId}`, { upgrade: "websocket", origin: "https://evil.example", cookie: w.principals.admin.cookie })).status).toBe(403);
    expect((await go(`/api/ws/${w.publicWorkspaceId}`, { upgrade: "websocket", origin: APP_ORIGIN })).status).toBe(401);
    expect((await go(`/api/ws/${w.publicWorkspaceId}`, { origin: APP_ORIGIN, cookie: w.principals.admin.cookie })).status).toBe(400); // not an upgrade
    expect(seen).toHaveLength(0);
  });
});
