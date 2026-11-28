import { useSyncExternalStore } from "react";
import { toastStore, type ToastItem, type ToastStore } from "./toast";

export interface UseToast {
  /** Current toasts, oldest first. Shape-compatible with the shell's <ToastViewport toasts>. */
  readonly toasts: readonly ToastItem[];
  /** Raises a text-only toast (rendered as a React text node, never HTML). Returns its id. */
  readonly push: (message: string) => number;
  readonly dismiss: (id: number) => void;
}

/**
 * The one way features raise toasts. Backed by the shared toast store, so a toast raised anywhere shows
 * in whichever host is mounted (the shell's <ToastViewport toasts={toasts} onDismiss={dismiss} />, or
 * the lib <ToastHost/>).
 */
export function useToast(store: ToastStore = toastStore): UseToast {
  const toasts = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { toasts, push: store.push, dismiss: store.dismiss };
}
