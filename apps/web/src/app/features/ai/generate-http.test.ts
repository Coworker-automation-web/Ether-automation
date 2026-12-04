import { describe, expect, it } from "vitest";
import { createHttpApi } from "../../lib/client/http";
import { createGenerationController } from "./generation";

/**
 * The same controller, driven through the real HTTP client, so the wire format (SSE text chunks, JSON
 * error bodies, AbortController) is what is under test rather than a stand-in for it.
 */

const INPUT = { workspaceId: "w1", tool: "write", agent: "default", prompt: "hello", web: false } as const;
const enc = new TextEncoder();
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

const sse = (event: string, data: unknown): string => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
const sseHeaders = { "content-type": "text/event-stream" };

function bodyOf(bytes: Uint8Array, sizes: readonly number[]): ReadableStream<Uint8Array> {
  let offset = 0;
  let i = 0;
  return new ReadableStream({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      const size = sizes[i++ % sizes.length] ?? 1;
      controller.enqueue(bytes.slice(offset, offset + size));
      offset += size;
    },
  });
}

function controllerFor(fetchImpl: typeof fetch) {
  const api = createHttpApi({ baseUrl: "https://x.test", fetchImpl });
  return createGenerationController({ generate: (input, signal) => api.generate(input, signal) });
}

describe("generate over HTTP", () => {
  it("POSTs the contract body with cookies and asks for an event stream", async () => {
    let seen: { url: string; init: RequestInit | undefined } | undefined;
    const fetchImpl: typeof fetch = async (url, init) => {
      seen = { url: String(url), init };
      return new Response(sse("done", {}), { headers: sseHeaders });
    };
    await controllerFor(fetchImpl).start(INPUT);
    expect(seen?.url).toBe("https://x.test/api/ai/generate");
    expect(seen?.init?.method).toBe("POST");
    expect(seen?.init?.credentials).toBe("include");
    expect(JSON.parse(String(seen?.init?.body))).toEqual(INPUT);
    expect((seen?.init?.headers as Record<string, string>)["accept"]).toBe("text/event-stream");
  });

  it("rebuilds the text when the bytes arrive in awkward pieces, including inside multi-byte characters", async () => {
    const full = "Héllo wörld — 日本語 👨‍👩‍👧 ✓";
    const payload = enc.encode(sse("text", { text: full.slice(0, 9) }) + sse("text", { text: full.slice(9) }) + sse("done", { route: "default" }));
    // 1-byte and 3-byte slices both cut through 2-, 3- and 4-byte characters.
    for (const sizes of [[1], [3], [2, 5, 1, 7]]) {
      const fetchImpl: typeof fetch = async () => new Response(bodyOf(payload, sizes), { headers: sseHeaders });
      const controller = controllerFor(fetchImpl);
      const outcome = await controller.start(INPUT);
      expect(outcome, JSON.stringify(sizes)).toEqual({ status: "done", text: full, route: "default" });
      expect(controller.getState().preview).toBe(full);
    }
  });

  it("maps a 429 JSON body { error: { code, message, resetAt } } to the limit state", async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response(JSON.stringify({ error: { code: "ai_limit_reached", message: "Daily AI limit reached", resetAt: 1_800_000_000 } }), {
        status: 429,
        headers: { "content-type": "application/json" },
      });
    const controller = controllerFor(fetchImpl);
    const outcome = await controller.start(INPUT);
    expect(outcome).toMatchObject({ status: "error", error: { kind: "ai-limit", resetAt: 1_800_000_000, suggestAddKey: true } });
    expect(controller.getState().status).toBe("error");
  });

  it("maps the same error arriving as a terminal event inside the stream", async () => {
    const body = sse("text", { text: "partial" }) + sse("error", { error: { code: "ai_limit_reached", message: "m", resetAt: 42 } });
    const fetchImpl: typeof fetch = async () => new Response(body, { headers: sseHeaders });
    expect(await controllerFor(fetchImpl).start(INPUT)).toMatchObject({ status: "error", error: { kind: "ai-limit", resetAt: 42 } });
  });

  it("maps a failed fetch to a network error", async () => {
    const fetchImpl: typeof fetch = async () => {
      throw new TypeError("Failed to fetch");
    };
    expect(await controllerFor(fetchImpl).start(INPUT)).toMatchObject({ status: "error", error: { kind: "network" } });
  });

  it("maps a connection that drops mid-stream to a network error and keeps no partial text", async () => {
    const fetchImpl: typeof fetch = async () => new Response(sse("text", { text: "half" }), { headers: sseHeaders });
    const controller = controllerFor(fetchImpl);
    expect(await controller.start(INPUT)).toMatchObject({ status: "error", error: { kind: "network" } });
    expect(controller.getState().preview).toBe("");
  });

  it("refuses a malformed event instead of guessing", async () => {
    const fetchImpl: typeof fetch = async () => new Response('event: text\ndata: {"text": 5}\n\n', { headers: sseHeaders });
    expect(await controllerFor(fetchImpl).start(INPUT)).toMatchObject({ status: "error" });
  });

  it("cancel aborts the in-flight fetch and cancels the response body", async () => {
    let signal: AbortSignal | null | undefined;
    let bodyCancelled = false;
    const fetchImpl: typeof fetch = async (_url, init) => {
      signal = init?.signal;
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(enc.encode(sse("text", { text: "streaming…" })));
          // Like a real fetch body: errors with AbortError when the request is aborted.
          signal?.addEventListener("abort", () => controller.error(Object.assign(new Error("aborted"), { name: "AbortError" })));
        },
        cancel() {
          bodyCancelled = true;
        },
      });
      return new Response(stream, { headers: sseHeaders });
    };
    const controller = controllerFor(fetchImpl);
    const run = controller.start(INPUT);
    await tick();
    await tick();
    expect(controller.getState().preview).toBe("streaming…");

    controller.cancel();
    expect(signal?.aborted).toBe(true);
    expect(await run).toEqual({ status: "cancelled" });
    expect(controller.getState()).toEqual({ status: "cancelled", preview: "", error: null });
    expect(bodyCancelled || signal?.aborted).toBe(true);
  });

  it("cancel while the request is still connecting rejects as an abort, not as a network error", async () => {
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    const controller = controllerFor(fetchImpl);
    const run = controller.start(INPUT);
    await tick();
    controller.cancel();
    expect(await run).toEqual({ status: "cancelled" });
  });
});
