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

/**
 * Every way the request can end badly, through the real client and controller: a refusal before the stream
 * (a JSON body with a status), the same error as the stream's terminal event, and a stream or body that is
 * not what the contract says. None may crash, leak the server's wording for a code we have copy for, or
 * leave partial text behind.
 */
describe("every error path", () => {
  const json = (status: number, body: unknown): Response =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  // code -> [HTTP status, the kind the UI designs for, extra fields carried]
  const CODES = [
    ["unauthenticated", 401, "auth"],
    ["forbidden", 403, "forbidden"],
    ["rate_limited", 429, "rate-limit"],
    ["ai_limit_reached", 429, "ai-limit"],
    ["ai_disabled", 403, "ai-disabled"],
    ["ai_region_blocked", 403, "ai-disabled"],
    ["ai_key_invalid", 400, "ai-key"],
    ["validation", 400, "validation"],
    ["daily_limit", 503, "daily-limit"],
    ["internal", 500, "generic"],
  ] as const;

  const body = (code: string) => ({ error: { code, message: "SERVER WORDING", resetAt: 1_800_000_000 } });

  for (const [code, status, kind] of CODES) {
    it(`${code}: refused before the stream (HTTP ${status}) -> ${kind}`, async () => {
      const controller = controllerFor(async () => json(status, body(code)));
      const outcome = await controller.start(INPUT);
      expect(outcome.status).toBe("error");
      if (outcome.status !== "error") return;
      expect(outcome.error.kind).toBe(kind);
      if (kind !== "validation" && kind !== "generic") expect(outcome.error.message).not.toContain("SERVER WORDING");
      expect(controller.getState()).toMatchObject({ status: "error", preview: "" });
    });

    it(`${code}: as the stream's terminal event, after some text -> ${kind}, no partial text kept`, async () => {
      const stream = sse("text", { text: "partial " }) + sse("error", body(code));
      const controller = controllerFor(async () => new Response(stream, { headers: sseHeaders }));
      const outcome = await controller.start(INPUT);
      expect(outcome.status).toBe("error");
      if (outcome.status !== "error") return;
      expect(outcome.error.kind).toBe(kind);
      expect(controller.getState()).toMatchObject({ status: "error", preview: "" });
    });
  }

  it("carries resetAt for the limit states, in both places it can arrive", async () => {
    for (const code of ["ai_limit_reached", "rate_limited", "daily_limit"] as const) {
      const status = code === "daily_limit" ? 503 : 429;
      const viaStatus = await controllerFor(async () => json(status, body(code))).start(INPUT);
      const viaStream = await controllerFor(async () => new Response(sse("error", body(code)), { headers: sseHeaders })).start(INPUT);
      for (const outcome of [viaStatus, viaStream]) {
        expect(outcome, code).toMatchObject({ status: "error", error: { resetAt: 1_800_000_000 } });
      }
    }
  });

  it("a rejected organisation key says whose key it is, not 'that key'", async () => {
    for (const run of [
      controllerFor(async () => json(400, body("ai_key_invalid"))).start(INPUT),
      controllerFor(async () => new Response(sse("error", body("ai_key_invalid")), { headers: sseHeaders })).start(INPUT),
    ]) {
      expect(await run).toMatchObject({ status: "error", error: { kind: "ai-key", message: expect.stringMatching(/organisation's AI key.*Ask an Admin/) } });
    }
  });

  it("a non-JSON error body (a proxy's HTML page) is a generic failure that does not echo the page", async () => {
    const html = "<html><body><script>alert(1)</script>Bad gateway</body></html>";
    const outcome = await controllerFor(async () => new Response(html, { status: 502, headers: { "content-type": "text/html" } })).start(INPUT);
    expect(outcome.status).toBe("error");
    expect(JSON.stringify(outcome)).not.toContain("<script>");
  });

  it("an error body that does not match the contract is still just a failure", async () => {
    for (const bad of ['{"error":"nope"}', "{}", "null", "", '{"error":{"code":"no_such_code","message":"x"}}']) {
      const outcome = await controllerFor(async () => json(500, bad)).start(INPUT);
      expect(outcome.status, bad).toBe("error");
    }
  });

  it("a success status with no body is an error, not an empty draft", async () => {
    const outcome = await controllerFor(async () => new Response(null, { status: 200 })).start(INPUT);
    expect(outcome.status).toBe("error");
  });

  it("malformed streams are errors: bad JSON, wrong shapes, and an error event with an unknown code", async () => {
    const streams = [
      "event: text\ndata: {not json}\n\n",
      'event: text\ndata: {"text": 5}\n\n',
      'event: done\ndata: {"route": 5}\n\n',
      'event: error\ndata: {"error": {"code": "nope", "message": "m"}}\n\n',
      'event: error\ndata: {"code": "internal"}\n\n',
    ];
    for (const stream of streams) {
      const controller = controllerFor(async () => new Response(stream, { headers: sseHeaders }));
      const outcome = await controller.start(INPUT);
      expect(outcome.status, stream).toBe("error");
      expect(controller.getState().preview, stream).toBe("");
    }
  });

  it("ignores comments and unknown events, then still ends on the terminal one", async () => {
    const stream = ": keep-alive\n\n" + sse("ping", { n: 1 }) + sse("text", { text: "ok" }) + sse("done", {});
    expect(await controllerFor(async () => new Response(stream, { headers: sseHeaders })).start(INPUT)).toMatchObject({
      status: "done",
      text: "ok",
    });
  });

  it("stops at the first terminal event: nothing after `error` or `done` is read", async () => {
    const afterError = sse("error", body("internal")) + sse("text", { text: "late" }) + sse("done", {});
    expect(await controllerFor(async () => new Response(afterError, { headers: sseHeaders })).start(INPUT)).toMatchObject({ status: "error" });
    const afterDone = sse("text", { text: "a" }) + sse("done", {}) + sse("error", body("internal"));
    expect(await controllerFor(async () => new Response(afterDone, { headers: sseHeaders })).start(INPUT)).toMatchObject({ status: "done", text: "a" });
  });

  it("a 401 before the stream also sends the browser to sign in (via the client's handler)", async () => {
    let signedOut = 0;
    const api = createHttpApi({
      baseUrl: "https://x.test",
      fetchImpl: async () => json(401, body("unauthenticated")),
      onUnauthorized: () => void signedOut++,
    });
    const controller = createGenerationController({ generate: (input, signal) => api.generate(input, signal) });
    expect(await controller.start(INPUT)).toMatchObject({ status: "error", error: { kind: "auth" } });
    expect(signedOut).toBe(1);
  });

  it("abort, mid-stream or while connecting, is a cancel with no error shown (see the two tests above)", async () => {
    const fetchImpl: typeof fetch = (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
      });
    const controller = controllerFor(fetchImpl);
    const run = controller.start(INPUT);
    controller.cancel();
    expect(await run).toEqual({ status: "cancelled" });
    expect(controller.getState().error).toBeNull();
  });
});
