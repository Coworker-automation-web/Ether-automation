import type { AiGenerateInput } from "@ether/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useApi } from "../../lib/client/context";
import type { ErrorDescription } from "../../lib/errors";
import { queryKeys } from "../../lib/queries";
import {
  createGenerationController,
  type GenerationOutcome,
  type GenerationStatus,
} from "./generation";

export interface UseGenerate {
  /**
   * Streams one generation. Resolves once, with the finished text (`done`), or why there is none.
   * It never writes to the document: the caller inserts the text, once, from this result.
   */
  start(input: AiGenerateInput): Promise<GenerationOutcome>;
  /** Aborts the request (AbortController) and drops partial output. */
  cancel(): void;
  /** Back to idle: dismisses an error, hides the preview of a finished run. */
  reset(): void;
  status: GenerationStatus;
  /** Text streamed so far. Render it as a React text node, never as HTML, and never in the Y.Doc. */
  preview: string;
  /** Set when `status` is `error`: network failure, `ai_limit_reached` (with `resetAt`), or a stream error. */
  error: ErrorDescription | null;
}

export function useGenerate(): UseGenerate {
  const api = useApi();
  const client = useQueryClient();
  const controller = useMemo(
    () =>
      createGenerationController({
        generate: (input, signal) => api.generate(input, signal),
        onSettled: () => void client.invalidateQueries({ queryKey: queryKeys.aiUsage() }),
      }),
    [api, client],
  );
  useEffect(() => () => controller.dispose(), [controller]);

  const state = useSyncExternalStore(controller.subscribe, controller.getState, controller.getState);
  return {
    start: controller.start,
    cancel: controller.cancel,
    reset: controller.reset,
    status: state.status,
    preview: state.preview,
    error: state.error,
  };
}
