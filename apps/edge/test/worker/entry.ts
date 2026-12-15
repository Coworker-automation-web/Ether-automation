/**
 * TEST-ONLY Worker entry, bundled with esbuild and run in workerd by Miniflare. It is the real app and the
 * real Durable Objects, with (1) a scripted fake AI provider and (2) scaled-down room/quota timing so
 * debounce rules can be observed in seconds. Nothing here ships.
 */
import { createApp } from "../../src/app";
import { WorkspaceRoom as RealRoom } from "../../src/do/WorkspaceRoom";
import { QuotaGuard as RealQuota } from "../../src/do/QuotaGuard";
import { AiProviderError, type AiEvent, type AiProvider } from "../../src/ai/provider";
import { DEFAULT_ROOM_CONFIG } from "../../src/lib/room-schedule";
import { buildRoutes } from "../../src/routes/_registry";
import type { Env } from "../../src/env";
import { createFakeGoogle, type FakeGoogle } from "../helpers/google";

const stats = { calls: 0, aborted: 0, lastKeyTail: "", lastModel: "", systems: [] as string[] };

/**
 * Markers in the user text script the fake: [[err:rate_limited]] fails on open, [[err:invalid_key]] too,
 * [[err:mid]] fails after one chunk, [[slow]] streams until aborted.
 */
function fakeProvider(apiKey: string): AiProvider {
  return {
    id: "gemini",
    supportsWeb: true,
    async *stream(req): AsyncGenerator<AiEvent> {
      stats.calls += 1;
      stats.lastKeyTail = apiKey.slice(-4);
      stats.lastModel = req.model;
      const marker = /\[\[(err:[a-z_]+|slow)\]\]/.exec(req.user)?.[1];
      if (marker === "err:rate_limited") throw new AiProviderError("rate_limited");
      if (marker === "err:invalid_key") throw new AiProviderError("invalid_key");
      req.signal.addEventListener("abort", () => (stats.aborted += 1), { once: true });
      if (marker === "slow") {
        for (let i = 0; i < 200 && !req.signal.aborted; i += 1) {
          yield { type: "text", text: `chunk${i} ` };
          await new Promise((r) => setTimeout(r, 25));
        }
        return;
      }
      if (req.system.includes("history list")) {
        yield { type: "text", text: "A short summary." };
        yield { type: "usage", tokensIn: 11, tokensOut: 7 };
        return;
      }
      yield { type: "text", text: "Hello" };
      if (marker === "err:mid") throw new AiProviderError("unavailable");
      yield { type: "text", text: " " };
      yield { type: "text", text: "world" };
      yield { type: "usage", tokensIn: 11, tokensOut: 7 };
    },
    async testKey() {
      return apiKey.startsWith("good");
    },
  };
}

/** A fake Google, created on first use (key generation is not allowed in the global scope). */
let googlePromise: Promise<FakeGoogle> | undefined;
const google = (): Promise<FakeGoogle> => (googlePromise ??= createFakeGoogle());

const app = createApp(
  buildRoutes({
    aiProvider: fakeProvider,
    fetch: async (input, init) => (await google()).fetch(input, init),
  }),
);

export class WorkspaceRoom extends RealRoom {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, {
      ...DEFAULT_ROOM_CONFIG,
      flushDelayMs: 150,
      snapshotMinIntervalSeconds: 2,
      snapshotQuietSeconds: 0.4,
      snapshotMaxAgeSeconds: 6,
      maxBlobBytes: Number((env as unknown as Record<string, unknown>).TEST_MAX_BLOB ?? DEFAULT_ROOM_CONFIG.maxBlobBytes),
    });
  }
}

export class QuotaGuard extends RealQuota {
  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env, { usageFlushMs: 300, cleanupMs: 60_000 });
  }
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/__test/ai-stats") return Response.json(stats);
    if (url.pathname === "/__test/google/token" && request.method === "POST") {
      return (async () => {
        const g = await google();
        const body = (await request.json()) as Record<string, unknown>;
        g.failToken = body.fail === true;
        g.nextToken = await g.idToken(body);
        return Response.json({ ok: true });
      })();
    }
    return app.fetch(request, env, ctx);
  },
};
