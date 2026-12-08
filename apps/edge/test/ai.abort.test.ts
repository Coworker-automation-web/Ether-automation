import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createApp } from "../src/app";
import { AiProviderError, type AiEvent, type AiProvider } from "../src/ai/provider";
import type { Env } from "../src/env";
import { buildRoutes } from "../src/routes/_registry";
import { createTestDb, type TestDb } from "./helpers/db";
import { APP_ORIGIN, buildWorld, type World } from "./helpers/world";

/**
 * The disconnect rule is tested at the handler, not through workerd: a fetch client under Miniflare does not
 * propagate a dropped connection, but cancelling the response body (what workerd does when the client goes
 * away) is exactly what the handler's `cancel()` receives.
 */
let t: TestDb;
let w: World;
beforeAll(async () => {
  t = await createTestDb();
  w = await buildWorld(t);
});
afterAll(() => t.dispose());

/** Counters that always allow, so the handler's own behaviour is what is under test. */
const quota = {
  idFromName: () => "global",
  get: () => ({
    fetch: async (req: Request) => {
      const path = new URL(req.url).pathname;
      return Response.json(path === "/reserve" ? { ok: true, resetAt: 1, remaining: 1 } : { ok: true });
    },
  }),
} as unknown as DurableObjectNamespace;

function run(provider: AiProvider, prompt = "stream") {
  const app = createApp(buildRoutes({ aiProvider: () => provider }));
  const env = { DB: t.d1, APP_ORIGIN, GEMINI_API_KEY: "platform-key-xxxxxxxxxxxx", QUOTA_GUARD: quota } as unknown as Env;
  return app.request(
    "/api/ai/generate",
    {
      method: "POST",
      headers: { origin: APP_ORIGIN, cookie: w.principals.member.cookie, "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: w.publicWorkspaceId, tool: "write", prompt }),
    },
    env,
  );
}

describe("AI generate: client disconnect", () => {
  it("aborts the upstream request and stops reading it when the response body is cancelled", async () => {
    let signal: AbortSignal | undefined;
    let produced = 0;
    let finished = false;
    const provider: AiProvider = {
      id: "gemini",
      supportsWeb: true,
      async *stream(req): AsyncGenerator<AiEvent> {
        signal = req.signal;
        try {
          for (;;) {
            if (req.signal.aborted) throw new AiProviderError("unavailable");
            produced += 1;
            yield { type: "text", text: "x" };
            await new Promise((r) => setTimeout(r, 10));
          }
        } finally {
          finished = true;
        }
      },
      testKey: async () => true,
    };
    const res = await run(provider);
    expect(res.status).toBe(200);
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((r) => setTimeout(r, 100));
    expect(signal?.aborted).toBe(true);
    expect(finished).toBe(true);
    const at = produced;
    await new Promise((r) => setTimeout(r, 100));
    expect(produced).toBe(at); // nothing is generated for a reader that left
  });
});

describe("AI: nothing sensitive reaches the logs", () => {
  it("a provider failure logs no prompt, document text or key", async () => {
    const spies = (["log", "error", "warn", "info"] as const).map((m) => vi.spyOn(console, m).mockImplementation(() => undefined));
    const provider: AiProvider = {
      id: "gemini",
      supportsWeb: true,
      // eslint-disable-next-line require-yield
      async *stream(): AsyncGenerator<AiEvent> {
        throw new AiProviderError("unavailable");
      },
      testKey: async () => true,
    };
    const res = await run(provider, "SECRET-PROMPT-TEXT");
    await res.text();
    const logged = spies.flatMap((s) => s.mock.calls.flat().map(String)).join("\n");
    spies.forEach((s) => s.mockRestore());
    expect(logged).not.toContain("SECRET-PROMPT-TEXT");
    expect(logged).not.toContain("platform-key-xxxxxxxxxxxx");
    expect(res.status).toBe(500);
  });
});
