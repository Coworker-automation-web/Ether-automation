import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { createDb } from "../../src/db";
import { applyMigrations, type TestDb } from "./db";
import { CLIENT_ID, CLIENT_SECRET } from "./google";
import { APP_ORIGIN, buildWorld, type PrincipalKey, type World } from "./world";

let bundle: Promise<string> | undefined;

/** Bundles the test Worker once per test file process. Durable Object classes cannot run in plain Node. */
function bundleWorker(): Promise<string> {
  bundle ??= build({
    entryPoints: [join(import.meta.dirname, "../worker/entry.ts")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    conditions: ["workerd", "worker", "browser"],
    mainFields: ["module", "main"],
    external: ["cloudflare:*", "node:*"],
    write: false,
    logLevel: "silent",
  }).then((r) => r.outputFiles[0]!.text);
  return bundle;
}

export const PLATFORM_KEY = "platform-key-aaaaaaaaaaPLAT";
export const ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

export interface HarnessOptions {
  platformKey?: boolean;
  /** Persist D1 + Durable Object storage here (restart tests). */
  persistDir?: string;
  maxBlob?: number;
  /** Reuse a world from an earlier run over the same persisted database (restart tests). */
  world?: World;
}

export interface Harness {
  mf: Miniflare;
  t: TestDb;
  world: World;
  dispose(): Promise<void>;
  /** Plain request through the real Worker. Adds Origin and the principal's cookie. */
  api(who: PrincipalKey | null, method: string, path: string, body?: unknown, extra?: { headers?: Record<string, string>; cf?: Record<string, unknown>; world?: World }): Promise<{ status: number; headers: Headers; json: unknown; text: string }>;
  /** Opens a WebSocket to a room. Resolves with the raw socket when the upgrade succeeds, or the plain response. */
  connect(who: PrincipalKey, workspaceId: string, headers?: Record<string, string>): Promise<{ status: number; webSocket: import("miniflare").WebSocket | null; json: unknown }>;
  /** Everything the Worker and Durable Objects wrote to the console, in order. */
  logs: string[];
  aiStats(): Promise<{ calls: number; aborted: number; lastKeyTail: string; lastModel: string }>;
}

export async function createHarness(opts: HarnessOptions = {}): Promise<Harness> {
  const script = await bundleWorker();
  const persist = opts.persistDir;
  const logs: string[] = [];
  const mf = new Miniflare({
    handleStructuredLogs: (l: { message: string }) => void logs.push(l.message),
    modules: [{ type: "ESModule", path: "worker.mjs", contents: script }],
    compatibilityDate: "2025-11-01",
    compatibilityFlags: ["nodejs_compat"],
    d1Databases: { DB: "test-db" },
    durableObjects: {
      WORKSPACE_ROOM: { className: "WorkspaceRoom", useSQLite: true },
      QUOTA_GUARD: { className: "QuotaGuard", useSQLite: true },
    },
    bindings: {
      APP_ORIGIN,
      ENCRYPTION_KEY,
      GOOGLE_CLIENT_ID: CLIENT_ID,
      GOOGLE_CLIENT_SECRET: CLIENT_SECRET,
      ...(opts.platformKey === false ? {} : { GEMINI_API_KEY: PLATFORM_KEY }),
      ...(opts.maxBlob ? { TEST_MAX_BLOB: opts.maxBlob } : {}),
    },
    ...(persist ? { d1Persist: join(persist, "d1"), durableObjectsPersist: join(persist, "do") } : {}),
  });
  const d1 = (await mf.getD1Database("DB")) as unknown as D1Database;
  await applyMigrations(d1).catch(() => undefined); // a restart reuses the migrated persisted database
  const t: TestDb = { d1, db: createDb(d1), dispose: () => mf.dispose() };
  const world = opts.world ?? (await buildWorld(t));

  const cookieOf = (who: PrincipalKey | null, w: World) => (who ? w.principals[who].cookie : undefined);
  const harness: Harness = {
    mf,
    t,
    world,
    logs,
    dispose: () => mf.dispose(),
    async api(who, method, path, body, extra = {}) {
      const headers = new Headers({ origin: APP_ORIGIN, ...(extra.headers ?? {}) });
      const cookie = cookieOf(who, extra.world ?? world);
      if (cookie) headers.set("cookie", cookie);
      if (body !== undefined) headers.set("content-type", "application/json");
      const res = await mf.dispatchFetch(`${APP_ORIGIN}${path}`, {
        method,
        redirect: "manual",
        headers,
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(extra.cf ? { cf: extra.cf } : {}),
      } as never);
      const text = await res.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: res.status, headers: res.headers as unknown as Headers, json, text };
    },
    async connect(who, workspaceId, headers = {}) {
      const h = new Headers({ origin: APP_ORIGIN, upgrade: "websocket", cookie: world.principals[who].cookie, ...headers });
      const res = await mf.dispatchFetch(`${APP_ORIGIN}/api/ws/${workspaceId}`, { headers: h } as never);
      if (res.webSocket) {
        res.webSocket.accept();
        return { status: res.status, webSocket: res.webSocket, json: undefined };
      }
      const text = await res.text();
      let json: unknown;
      try {
        json = JSON.parse(text);
      } catch {
        json = undefined;
      }
      return { status: res.status, webSocket: null, json };
    },
    async aiStats() {
      return (await (await mf.dispatchFetch(`${APP_ORIGIN}/__test/ai-stats`)).json()) as never;
    },
  };
  return harness;
}

export const tempDir = (): { dir: string; cleanup: () => void } => {
  const dir = mkdtempSync(join(tmpdir(), "ether-test-"));
  return { dir, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
};

export const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export async function until<T>(fn: () => T | Promise<T>, ms = 8000, step = 50): Promise<NonNullable<T>> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v as NonNullable<T>;
    if (Date.now() > end) throw new Error("until: timed out");
    await sleep(step);
  }
}
