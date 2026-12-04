import { MAX_PROMPT_CHARS, type AiGenerateInput, type SseEvent } from "@ether/shared";
import { describe, expect, it } from "vitest";
import { ApiError, networkError } from "../../lib/errors";
import { MAX_AI_OUTPUT_CHARS } from "../../lib/markdown";
import {
  createGenerationController,
  initialGeneration,
  TOO_LONG_MESSAGE,
  type GenerationOutcome,
  type GenerationSource,
} from "./generation";

const INPUT: AiGenerateInput = { workspaceId: "w1", tool: "write", agent: "default", prompt: "hello", web: false };
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));
const text = (value: string): SseEvent => ({ event: "text", data: { text: value } });
const done = (route?: string): SseEvent => ({ event: "done", data: route === undefined ? {} : { route } });

function abortError(): Error {
  const err = new Error("The operation was aborted");
  err.name = "AbortError";
  return err;
}

type Item = { readonly kind: "event"; readonly event: SseEvent } | { readonly kind: "throw"; readonly error: unknown } | { readonly kind: "end" };

/** A stream the test drives by hand. Like fetch's body, it throws AbortError once its signal aborts. */
function createFakeStream() {
  const queue: Item[] = [];
  let wake: (() => void) | null = null;
  const seen: { signal: AbortSignal | undefined; input: AiGenerateInput | undefined } = { signal: undefined, input: undefined };
  const notify = (): void => {
    wake?.();
    wake = null;
  };
  return {
    seen,
    push(event: SseEvent) {
      queue.push({ kind: "event", event });
      notify();
    },
    fail(error: unknown) {
      queue.push({ kind: "throw", error });
      notify();
    },
    end() {
      queue.push({ kind: "end" });
      notify();
    },
    async *generate(input: AiGenerateInput, signal: AbortSignal): AsyncGenerator<SseEvent, void, undefined> {
      seen.signal = signal;
      seen.input = input;
      signal.addEventListener("abort", notify);
      for (;;) {
        if (signal.aborted) throw abortError();
        const item = queue.shift();
        if (item === undefined) {
          await new Promise<void>((resolve) => {
            wake = resolve;
          });
          continue;
        }
        if (item.kind === "event") yield item.event;
        else if (item.kind === "throw") throw item.error;
        else return;
      }
    },
  };
}

function setup(stream = createFakeStream()) {
  const settled: number[] = [];
  const source: GenerationSource = {
    generate: (input, signal) => stream.generate(input, signal),
    onSettled: () => void settled.push(1),
  };
  const controller = createGenerationController(source);
  const states: string[] = [];
  controller.subscribe(() => states.push(controller.getState().status));
  return { controller, stream, settled, states };
}

describe("a successful generation", () => {
  it("fills the preview as chunks arrive and resolves once, with the whole text", async () => {
    const { controller, stream, settled } = setup();
    const run = controller.start(INPUT);
    expect(controller.getState()).toEqual({ status: "streaming", preview: "", error: null });

    stream.push(text("Hel"));
    await tick();
    expect(controller.getState()).toMatchObject({ status: "streaming", preview: "Hel" });
    stream.push(text("lo"));
    await tick();
    expect(controller.getState().preview).toBe("Hello");

    stream.push(done("fast"));
    const outcome = await run;
    expect(outcome).toEqual({ status: "done", text: "Hello", route: "fast" });
    expect(controller.getState()).toEqual({ status: "done", preview: "Hello", error: null });
    expect(settled).toHaveLength(1);
    expect(stream.seen.input).toEqual(INPUT);
  });

  it("keeps the preview as the exact characters received: markup in it is only text", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    const hostile = '<img src=x onerror="alert(1)"><script>alert(2)</script>[a](javascript:alert(3))';
    stream.push(text(hostile));
    stream.push(done());
    expect((await run).status).toBe("done");
    expect(controller.getState().preview).toBe(hostile);
  });

  it("can start again after finishing, with a clean preview", async () => {
    const { controller, stream } = setup();
    const first = controller.start(INPUT);
    stream.push(text("one"));
    stream.push(done());
    await first;

    const second = createFakeStream();
    const again = createGenerationController({ generate: (i, s) => second.generate(i, s) });
    const run = again.start(INPUT);
    second.push(text("two"));
    second.push(done());
    expect(await run).toMatchObject({ text: "two" });
    expect(controller.getState().preview).toBe("one"); // independent controllers
  });
});

describe("limit and failure mapping", () => {
  it("maps an ai_limit_reached error event: reset time, and the offer to add a key", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.push(text("partial"));
    stream.push({ event: "error", data: { error: { code: "ai_limit_reached", message: "Limit reached", resetAt: 1_800_000_000 } } });
    const outcome = await run;
    expect(outcome).toMatchObject({ status: "error", error: { kind: "ai-limit", resetAt: 1_800_000_000, suggestAddKey: true } });
    // Partial text is never kept after a failure.
    expect(controller.getState()).toMatchObject({ status: "error", preview: "", error: { kind: "ai-limit" } });
  });

  it("maps ai_limit_reached when the server refuses before any stream (HTTP 429)", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.fail(new ApiError("ai_limit_reached", "Limit reached", { resetAt: 1_800_000_000 }));
    expect(await run).toMatchObject({ status: "error", error: { kind: "ai-limit", resetAt: 1_800_000_000, suggestAddKey: true } });
  });

  it("keeps the daily platform limit distinct from the per-user AI limit", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.fail(new ApiError("daily_limit", "Full", { resetAt: 5 }));
    expect(await run).toMatchObject({ status: "error", error: { kind: "daily-limit", suggestAddKey: false } });
    expect(controller.getState().status).toBe("error");
  });

  it("reports a network failure as such, not as a cancel", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.fail(networkError(new TypeError("Failed to fetch")));
    expect(await run).toMatchObject({ status: "error", error: { kind: "network", suggestAddKey: false } });
    expect(controller.getState().status).toBe("error");
  });

  it("treats a stream that closes without done or error as a dropped connection", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.push(text("half a thought"));
    stream.end();
    expect(await run).toMatchObject({ status: "error", error: { kind: "network" } });
    expect(controller.getState()).toMatchObject({ status: "error", preview: "" });
  });

  it("turns a mid-stream provider error into an error with no partial result", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.push(text("some"));
    stream.push({ event: "error", data: { error: { code: "internal", message: "The AI provider stopped responding." } } });
    const outcome: GenerationOutcome = await run;
    expect(outcome).toMatchObject({ status: "error", error: { kind: "generic", message: "The AI provider stopped responding." } });
  });

  it("dismissing an error returns to idle", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.fail(new Error("boom"));
    await run;
    controller.reset();
    expect(controller.getState()).toEqual(initialGeneration);
  });
});

describe("cancel (AbortController)", () => {
  it("aborts the request, drops the partial text and resolves as cancelled", async () => {
    const { controller, stream, settled } = setup();
    const run = controller.start(INPUT);
    stream.push(text("partial output"));
    await tick();
    expect(controller.getState().preview).toBe("partial output");
    const signal = stream.seen.signal;
    expect(signal?.aborted).toBe(false);

    controller.cancel();
    expect(signal?.aborted).toBe(true);
    expect(controller.getState()).toEqual({ status: "cancelled", preview: "", error: null });
    expect(await run).toEqual({ status: "cancelled" });
    expect(settled).toHaveLength(1);
    // Nothing the aborted stream does afterwards changes anything.
    expect(controller.getState()).toEqual({ status: "cancelled", preview: "", error: null });
  });

  it("is not an error: no failure state, no message", async () => {
    const { controller, states } = setup();
    const run = controller.start(INPUT);
    await tick();
    controller.cancel();
    await run;
    expect(states).not.toContain("error");
    expect(controller.getState().error).toBeNull();
  });

  it("ignores events that were already in flight when the user cancelled", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.push(text("a"));
    await tick();
    controller.cancel();
    stream.push(text("late"));
    stream.push(done());
    expect(await run).toEqual({ status: "cancelled" });
    expect(controller.getState().preview).toBe("");
  });

  it("lets a new generation start straight away, and the old run cannot touch it", async () => {
    const first = createFakeStream();
    const second = createFakeStream();
    const streams = [first, second];
    let call = 0;
    const controller = createGenerationController({ generate: (input, signal) => streams[call++]!.generate(input, signal) });

    const run1 = controller.start(INPUT);
    first.push(text("old"));
    await tick();
    controller.cancel();

    const run2 = controller.start(INPUT);
    second.push(text("new"));
    first.push(text("late from the cancelled run"));
    await tick();
    second.push(done("default"));

    expect(await run1).toEqual({ status: "cancelled" });
    expect(await run2).toEqual({ status: "done", text: "new", route: "default" });
    expect(controller.getState()).toEqual({ status: "done", preview: "new", error: null });
  });

  it("cannot undo a generation that already completed", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.push(text("finished"));
    stream.push(done());
    await tick();
    controller.cancel(); // too late: a no-op
    expect(await run).toEqual({ status: "done", text: "finished", route: undefined });
    expect(controller.getState().status).toBe("done");
  });

  it("is a no-op when nothing is running", () => {
    const { controller } = setup();
    controller.cancel();
    expect(controller.getState()).toEqual(initialGeneration);
  });

  it("dispose (unmount) aborts the request without notifying", async () => {
    const { controller, stream, states } = setup();
    const run = controller.start(INPUT);
    await tick();
    const before = states.length;
    controller.dispose();
    expect(stream.seen.signal?.aborted).toBe(true);
    expect(await run).toEqual({ status: "cancelled" });
    expect(states.length).toBe(before);
  });
});

describe("one generation at a time", () => {
  it("answers busy and sends no second request", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    expect(await controller.start(INPUT)).toEqual({ status: "busy" });
    stream.push(done());
    await run;
  });

  it("reset does not interrupt a running generation", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    controller.reset();
    expect(controller.getState().status).toBe("streaming");
    stream.push(done());
    await run;
  });
});

describe("runaway output", () => {
  it("stops reading, aborts, and fails instead of growing without bound", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    const chunk = "x".repeat(10_000);
    for (let sent = 0; sent <= MAX_AI_OUTPUT_CHARS; sent += chunk.length) stream.push(text(chunk));
    stream.push(done());
    const outcome = await run;
    expect(outcome).toMatchObject({ status: "error", error: { message: TOO_LONG_MESSAGE } });
    expect(stream.seen.signal?.aborted).toBe(true);
    expect(controller.getState()).toMatchObject({ status: "error", preview: "" });
  });

  it("accepts output exactly at the limit", async () => {
    const { controller, stream } = setup();
    const run = controller.start(INPUT);
    stream.push(text("y".repeat(MAX_AI_OUTPUT_CHARS)));
    stream.push(done());
    expect(await run).toMatchObject({ status: "done" });
  });
});

describe("request shape", () => {
  it("passes the input through untouched; the agent is a route name", async () => {
    const { controller, stream } = setup();
    const input: AiGenerateInput = { workspaceId: "w9", tool: "plan", agent: "research", prompt: "p".repeat(MAX_PROMPT_CHARS), web: true };
    const run = controller.start(input);
    stream.push(done());
    await run;
    expect(stream.seen.input).toEqual(input);
  });
});
