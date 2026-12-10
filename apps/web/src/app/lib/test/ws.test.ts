import { WS_CLOSE } from "@ether/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWebsocketCollab, MAX_BACKOFF_MS, PROBE_MIN_INTERVAL_MS } from "../collab/ws";
import type { AccessProbe, CollabClosedKind, CollabConnection, ConnectCollabOptions } from "../collab/types";
import type { RuntimeConfig } from "../config";

/**
 * The real transport (y-websocket) against a scripted socket. Every close code the room can send, the
 * reconnect backoff, the 4409 refresh-then-reconnect order and the handshake probe are exercised
 * through the same code path production uses; only the browser's WebSocket is replaced.
 */

class FakeSocket {
  static instances: FakeSocket[] = [];
  readonly OPEN = 1;
  readyState = 0;
  binaryType = "blob";
  onopen: (() => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: { data: ArrayBuffer }) => void) | null = null;
  readonly sent: Uint8Array[] = [];

  constructor(readonly url: string) {
    FakeSocket.instances.push(this);
  }

  send(data: Uint8Array): void {
    this.sent.push(data);
  }

  close(): void {
    this.readyState = 3;
  }

  // ---- scripting ----
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }

  /** The server finished the sync: SyncStep2 with an empty update. */
  syncDone(): void {
    this.onmessage?.({ data: Uint8Array.of(0, 1, 2, 0, 0).buffer });
  }

  /** The room (or the network) closes an open socket. */
  serverClose(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code, reason: "" });
  }

  /** What a browser reports when the upgrade is refused with an HTTP status: an error, then a bare 1006. */
  refuse(): void {
    this.readyState = 3;
    this.onerror?.({});
    this.onclose?.({ code: 1006, reason: "" });
  }
}

const config: RuntimeConfig = { mock: false, apiBase: "", wsBase: "ws://localhost:4321/api/ws" };
const connectWith = createWebsocketCollab({ WebSocketPolyfill: FakeSocket as unknown as typeof WebSocket });

const sockets = (): FakeSocket[] => FakeSocket.instances;
const last = (): FakeSocket => {
  const s = FakeSocket.instances.at(-1);
  if (!s) throw new Error("no socket was created");
  return s;
};

interface Harness {
  readonly conn: CollabConnection;
  readonly closed: CollabClosedKind[];
  readonly roleChanged: number[];
}

let live: CollabConnection | null = null;

async function start(options: Partial<Omit<ConnectCollabOptions, "config">> = {}): Promise<Harness> {
  const conn = await connectWith({ workspaceId: "ws1", config, ...options });
  live = conn;
  const closed: CollabClosedKind[] = [];
  const roleChanged: number[] = [];
  conn.onClosed((k) => closed.push(k));
  conn.onRoleChanged(() => roleChanged.push(1));
  return { conn, closed, roleChanged };
}

/** Opens the latest socket and completes the first sync. */
function connected(): FakeSocket {
  const s = last();
  s.open();
  s.syncDone();
  return s;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeSocket.instances = [];
});

afterEach(() => {
  live?.destroy();
  live = null;
  vi.useRealTimers();
});

describe("connecting", () => {
  it("opens GET /api/ws/:workspaceId with the id encoded as one path segment", async () => {
    await start();
    expect(sockets()).toHaveLength(1);
    expect(last().url).toBe("ws://localhost:4321/api/ws/ws1");

    live?.destroy();
    FakeSocket.instances = [];
    await connectWith({ workspaceId: "a/b c?x", config });
    expect(last().url).toBe("ws://localhost:4321/api/ws/a%2Fb%20c%3Fx");
  });

  it("reports connected and synced, and sends nothing the room has not asked for until it opens", async () => {
    const { conn } = await start();
    const statuses: string[] = [];
    let synced = 0;
    conn.onStatus((s) => statuses.push(s));
    conn.onSynced(() => (synced += 1));
    expect(last().sent).toHaveLength(0);
    connected();
    expect(statuses).toContain("connected");
    expect(synced).toBe(1);
    expect(conn.status()).toBe("connected");
    expect(last().sent.length).toBeGreaterThan(0); // sync step 1 goes out once open
  });
});

describe("terminal close codes: never reconnect", () => {
  const terminal: ReadonlyArray<readonly [string, number, CollabClosedKind]> = [
    ["4401 unauthenticated", WS_CLOSE.unauthenticated, "unauthenticated"],
    ["4403 forbidden", WS_CLOSE.forbidden, "forbidden"],
    ["4410 membership removed", WS_CLOSE.accessRevoked, "revoked"],
    ["4413 too large", WS_CLOSE.tooLarge, "tooLarge"],
  ];

  it.each(terminal)("%s", async (_name, code, kind) => {
    const probe = vi.fn<() => Promise<AccessProbe>>(() => Promise.resolve("ok"));
    const refresh = vi.fn(() => Promise.resolve());
    const { conn, closed, roleChanged } = await start({ probeAccess: probe, refreshAccess: refresh });
    connected();
    last().serverClose(code);

    await vi.advanceTimersByTimeAsync(10 * MAX_BACKOFF_MS);

    expect(sockets()).toHaveLength(1);
    expect(closed).toEqual([kind]);
    expect(conn.status()).toBe("disconnected");
    expect(probe).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(roleChanged).toHaveLength(0);
  });

  it("stays down even if the socket is told to close with a terminal code before it ever synced", async () => {
    const { closed } = await start();
    last().open();
    last().serverClose(WS_CLOSE.forbidden);
    await vi.advanceTimersByTimeAsync(10 * MAX_BACKOFF_MS);
    expect(sockets()).toHaveLength(1);
    expect(closed).toEqual(["forbidden"]);
  });
});

describe("4409 role changed: refetch /api/me, then reconnect", () => {
  it("keeps the socket down until the refresh settles, then reconnects at once", async () => {
    let finish: () => void = () => undefined;
    const refresh = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const { closed, roleChanged } = await start({ refreshAccess: refresh });
    connected();
    last().serverClose(WS_CLOSE.roleChanged);

    await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS * 3);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(sockets()).toHaveLength(1); // not reconnected while /api/me is in flight
    expect(roleChanged).toHaveLength(1);
    expect(closed).toEqual([]); // not terminal

    finish();
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets()).toHaveLength(2);
    expect(last().url).toBe(sockets()[0]?.url);
  });

  it("still reconnects when the refresh fails", async () => {
    const refresh = vi.fn(() => Promise.reject(new Error("offline")));
    await start({ refreshAccess: refresh });
    connected();
    last().serverClose(WS_CLOSE.roleChanged);
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(sockets()).toHaveLength(2);
  });

  it("reconnects without a host refresh hook", async () => {
    await start();
    connected();
    last().serverClose(WS_CLOSE.roleChanged);
    await vi.advanceTimersByTimeAsync(0);
    expect(sockets()).toHaveLength(2);
  });

  it("does not reconnect if the editor was closed while /api/me was loading", async () => {
    let finish: () => void = () => undefined;
    const { conn } = await start({
      refreshAccess: () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    });
    connected();
    last().serverClose(WS_CLOSE.roleChanged);
    await vi.advanceTimersByTimeAsync(0);
    conn.destroy();
    finish();
    await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS);
    expect(sockets()).toHaveLength(1);
  });

  it("can follow a second role change after the first reconnect", async () => {
    const refresh = vi.fn(() => Promise.resolve());
    const { roleChanged } = await start({ refreshAccess: refresh });
    connected();
    last().serverClose(WS_CLOSE.roleChanged);
    await vi.advanceTimersByTimeAsync(0);
    connected();
    last().serverClose(WS_CLOSE.roleChanged);
    await vi.advanceTimersByTimeAsync(0);
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(roleChanged).toHaveLength(2);
    expect(sockets()).toHaveLength(3);
  });
});

describe("ordinary drops reconnect with exponential backoff", () => {
  it("doubles from 200 ms up to the cap", async () => {
    await start();
    last().refuse();
    const delays: number[] = [];
    const expected = [200, 400, 800, 1600, 3200, 6400, MAX_BACKOFF_MS, MAX_BACKOFF_MS];
    for (const want of expected) {
      const before = sockets().length;
      await vi.advanceTimersByTimeAsync(want - 1);
      expect(sockets()).toHaveLength(before); // not a millisecond early
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets()).toHaveLength(before + 1);
      delays.push(want);
      last().refuse();
    }
    expect(delays).toEqual(expected);
  });

  it.each([1000, 1001, 1005, 1006, 1011, 1012, 4500, 4999])("close %i is transient", async (code) => {
    const { closed } = await start();
    connected();
    last().serverClose(code);
    await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS);
    expect(sockets()).toHaveLength(2);
    expect(closed).toEqual([]);
  });

  it("starts again from 200 ms once a connection has synced", async () => {
    await start();
    last().refuse();
    await vi.advanceTimersByTimeAsync(200);
    last().refuse();
    await vi.advanceTimersByTimeAsync(400);
    last().refuse();
    await vi.advanceTimersByTimeAsync(800);
    connected();
    last().serverClose(1006);
    const before = sockets().length;
    await vi.advanceTimersByTimeAsync(199);
    expect(sockets()).toHaveLength(before);
    await vi.advanceTimersByTimeAsync(1);
    expect(sockets()).toHaveLength(before + 1);
  });

  it("shows disconnected while offline and connected again after it syncs", async () => {
    const { conn } = await start();
    connected();
    last().serverClose(1006);
    expect(conn.status()).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(200);
    connected();
    expect(conn.status()).toBe("connected");
  });
});

describe("refused handshake: the browser only sees 1006, so the API is asked", () => {
  it("stops for good when the session is gone (401)", async () => {
    const probe = vi.fn<() => Promise<AccessProbe>>(() => Promise.resolve("unauthenticated"));
    const { conn, closed } = await start({ probeAccess: probe });
    last().refuse();
    await vi.advanceTimersByTimeAsync(0);

    expect(probe).toHaveBeenCalledTimes(1);
    expect(closed).toEqual(["unauthenticated"]);
    expect(conn.status()).toBe("disconnected");
    await vi.advanceTimersByTimeAsync(10 * MAX_BACKOFF_MS);
    expect(sockets()).toHaveLength(1);
  });

  it("stops for good when access is gone (403 or 404)", async () => {
    const { closed } = await start({ probeAccess: () => Promise.resolve("forbidden") });
    last().refuse();
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toEqual(["forbidden"]);
    await vi.advanceTimersByTimeAsync(10 * MAX_BACKOFF_MS);
    expect(sockets()).toHaveLength(1);
  });

  it.each<AccessProbe>(["ok", "unknown"])("keeps retrying when the probe says %s", async (answer) => {
    const probe = vi.fn<() => Promise<AccessProbe>>(() => Promise.resolve(answer));
    const { closed } = await start({ probeAccess: probe });
    last().refuse();
    await vi.advanceTimersByTimeAsync(200);
    expect(sockets()).toHaveLength(2);
    expect(closed).toEqual([]);
  });

  it("keeps retrying when the probe itself fails (offline)", async () => {
    const probe = vi.fn<() => Promise<AccessProbe>>(() => Promise.reject(new Error("network")));
    const { closed } = await start({ probeAccess: probe });
    last().refuse();
    await vi.advanceTimersByTimeAsync(200);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(sockets()).toHaveLength(2);
    expect(closed).toEqual([]);
  });

  it("asks at most once per interval, however fast the retries fail", async () => {
    const probe = vi.fn<() => Promise<AccessProbe>>(() => Promise.resolve("ok"));
    await start({ probeAccess: probe });
    last().refuse();
    await vi.advanceTimersByTimeAsync(200);
    last().refuse(); // 200 ms after the first failure
    await vi.advanceTimersByTimeAsync(400);
    last().refuse();
    expect(probe).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(PROBE_MIN_INTERVAL_MS);
    last().refuse();
    expect(probe).toHaveBeenCalledTimes(2);
  });

  it("does not run a second probe while one is still in flight", async () => {
    let answer: (v: AccessProbe) => void = () => undefined;
    const probe = vi.fn(
      () =>
        new Promise<AccessProbe>((resolve) => {
          answer = resolve;
        }),
    );
    const { closed } = await start({ probeAccess: probe });
    last().refuse();
    await vi.advanceTimersByTimeAsync(PROBE_MIN_INTERVAL_MS + 200);
    last().refuse();
    expect(probe).toHaveBeenCalledTimes(1);
    answer("forbidden");
    await vi.advanceTimersByTimeAsync(0);
    expect(closed).toEqual(["forbidden"]);
  });

  it("also covers a reconnect that fails after an earlier successful session", async () => {
    const probe = vi.fn<() => Promise<AccessProbe>>(() => Promise.resolve("unauthenticated"));
    const { closed } = await start({ probeAccess: probe });
    connected();
    last().serverClose(1006); // dropped while open: nothing to probe yet
    expect(probe).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(200);
    last().refuse(); // the retry is refused
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).toHaveBeenCalledTimes(1);
    expect(closed).toEqual(["unauthenticated"]);
  });

  it("does not probe for a socket that was open, nor for 4409", async () => {
    const probe = vi.fn<() => Promise<AccessProbe>>(() => Promise.resolve("ok"));
    await start({ probeAccess: probe, refreshAccess: () => Promise.resolve() });
    connected();
    last().serverClose(1006);
    await vi.advanceTimersByTimeAsync(200);
    connected();
    last().serverClose(WS_CLOSE.roleChanged);
    await vi.advanceTimersByTimeAsync(0);
    expect(probe).not.toHaveBeenCalled();
  });

  it("ignores a late probe answer after the editor was closed", async () => {
    let answer: (v: AccessProbe) => void = () => undefined;
    const { conn, closed } = await start({
      probeAccess: () =>
        new Promise<AccessProbe>((resolve) => {
          answer = resolve;
        }),
    });
    last().refuse();
    conn.destroy();
    answer("unauthenticated");
    await vi.advanceTimersByTimeAsync(MAX_BACKOFF_MS);
    expect(closed).toEqual([]);
    expect(sockets()).toHaveLength(1);
  });
});

describe("destroy", () => {
  it("cancels a pending reconnect", async () => {
    const { conn } = await start();
    connected();
    last().serverClose(1006);
    conn.destroy();
    await vi.advanceTimersByTimeAsync(10 * MAX_BACKOFF_MS);
    expect(sockets()).toHaveLength(1);
  });

  it("is safe to call twice", async () => {
    const { conn } = await start();
    conn.destroy();
    expect(() => conn.destroy()).not.toThrow();
  });
});
