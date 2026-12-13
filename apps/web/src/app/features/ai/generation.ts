import { ERROR_STATUS, type AiGenerateInput, type SseEvent } from "@ether/shared";
import { ApiError, describeError, fromApiError, isAbortError, networkError, type ErrorDescription } from "../../lib/errors";
import { MAX_AI_OUTPUT_CHARS } from "../../lib/markdown";

/**
 * One AI generation as a small state machine, independent of React so it can be tested end to end.
 *
 * Streamed text lives only here (`preview`), as a plain string for the UI to render as a React text
 * node. It never touches the document: the caller receives the finished text once, in the outcome of
 * `start()`, and decides what to do with it.
 */

export type GenerationStatus = "idle" | "streaming" | "done" | "cancelled" | "error";

export interface GenerationState {
  readonly status: GenerationStatus;
  /** Text received so far; the whole text once `done`. Empty again after a cancel or a failure. */
  readonly preview: string;
  /** Set while `status` is `error`. */
  readonly error: ErrorDescription | null;
}

export type GenerationOutcome =
  | { readonly status: "done"; readonly text: string; readonly route: string | undefined }
  | { readonly status: "cancelled" }
  | { readonly status: "error"; readonly error: ErrorDescription }
  /** A generation is already running; nothing was started. */
  | { readonly status: "busy" };

export const initialGeneration: GenerationState = { status: "idle", preview: "", error: null };

export interface GenerationSource {
  /** EtherApi.generate: text events, then exactly one terminal done or error. Rejects with ApiError before the stream starts. */
  generate(input: AiGenerateInput, signal: AbortSignal): AsyncIterable<SseEvent>;
  /** Runs after every run, however it ended (usage counters may have changed). */
  onSettled?: () => void;
}

export interface GenerationController {
  getState(): GenerationState;
  subscribe(listener: () => void): () => void;
  start(input: AiGenerateInput): Promise<GenerationOutcome>;
  /** Aborts the request and discards partial output. No-op when nothing is running. */
  cancel(): void;
  /** Back to idle (dismisses an error, hides a finished preview). Does not touch a running generation. */
  reset(): void;
  /** Unmount: abort without notifying anyone. */
  dispose(): void;
}

export const TOO_LONG_MESSAGE = "The AI response was too long to add to the document. Try a shorter request.";

interface Run {
  readonly abort: AbortController;
  /** Set by cancel(): the run may not write state or produce a result any more. */
  cancelled: boolean;
}

const ORG_KEY_REJECTED_MESSAGE = "Your organisation's AI key was rejected. Ask an Admin to check it in settings.";

export function createGenerationController(source: GenerationSource): GenerationController {
  let state: GenerationState = initialGeneration;
  let active: Run | null = null;
  const listeners = new Set<() => void>();

  const set = (next: GenerationState): void => {
    state = next;
    for (const listener of listeners) listener();
  };

  const failure = (err: unknown): GenerationOutcome => {
    const error = describeError(err);
    // During generation the key in question is the organisation's saved one, not a key being entered.
    return { status: "error", error: error.kind === "ai-key" ? { ...error, message: ORG_KEY_REJECTED_MESSAGE } : error };
  };

  async function start(input: AiGenerateInput): Promise<GenerationOutcome> {
    if (active !== null) return { status: "busy" };
    const run: Run = { abort: new AbortController(), cancelled: false };
    active = run;
    set({ status: "streaming", preview: "", error: null });

    let text = "";
    // A box, not a bare variable: it is written from inside settle(), which TypeScript's flow analysis cannot see.
    const decided: { outcome: GenerationOutcome | null } = { outcome: null };

    /**
     * The first decision wins, and it is made before the stream is closed, so neither a late cancel nor
     * a failure while closing can undo or change it. Only a run that is still the active one writes
     * state: a cancelled run's state was already set by cancel(), and a newer run may own it by now.
     */
    const settle = (next: GenerationOutcome): void => {
      if (decided.outcome !== null) return;
      decided.outcome = next;
      if (active !== run) return;
      active = null;
      if (next.status === "done") set({ status: "done", preview: text, error: null });
      else if (next.status === "error") set({ status: "error", preview: "", error: next.error });
      else set({ status: "cancelled", preview: "", error: null });
    };

    try {
      for await (const event of source.generate(input, run.abort.signal)) {
        if (run.cancelled) break;
        if (event.event === "text") {
          if (text.length + event.data.text.length > MAX_AI_OUTPUT_CHARS) {
            run.abort.abort();
            settle(failure(new ApiError("internal", TOO_LONG_MESSAGE, { status: 502 })));
            break;
          }
          text += event.data.text;
          set({ status: "streaming", preview: text, error: null });
        } else if (event.event === "error") {
          settle(failure(fromApiError(event.data, ERROR_STATUS[event.data.error.code])));
          break;
        } else {
          settle({ status: "done", text, route: event.data.route });
          break;
        }
      }
    } catch (err) {
      settle(run.cancelled || isAbortError(err) ? { status: "cancelled" } : failure(err));
    } finally {
      source.onSettled?.();
    }

    // The stream closed with neither a terminal event nor an error: cancelled, or a dropped connection.
    settle(run.cancelled ? { status: "cancelled" } : failure(networkError(undefined, "The AI response ended unexpectedly. Please try again.")));
    return decided.outcome ?? { status: "cancelled" };
  }

  return {
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start,
    cancel() {
      const run = active;
      if (run === null) return;
      active = null;
      run.cancelled = true;
      run.abort.abort();
      set({ status: "cancelled", preview: "", error: null });
    },
    reset() {
      if (active === null && state.status !== "idle") set(initialGeneration);
    },
    dispose() {
      if (active === null) return;
      active.cancelled = true;
      active.abort.abort();
      active = null;
    },
  };
}
