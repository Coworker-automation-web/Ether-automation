import type { CollabState } from "./editor/useCollab";

export interface CanvasMessage {
  readonly text: string;
  /** True when the editor must not be shown (closed room or failed transport). */
  readonly blocksEditor: boolean;
  /** What the person can do about it, when there is something. */
  readonly action?: "sign-in" | "reload";
}

/** What the empty canvas says, given the connection state. Designed copy for every non-ready state. */
export function canvasMessage(state: Pick<CollabState, "closed" | "failed" | "synced" | "connection">, placeholder: string): CanvasMessage {
  if (state.closed === "unauthenticated") {
    return { text: "Your session has ended. Sign in again to keep editing.", blocksEditor: true, action: "sign-in" };
  }
  if (state.closed === "forbidden") {
    return { text: "You don't have access to this workspace.", blocksEditor: true };
  }
  if (state.closed === "revoked") {
    return { text: "You no longer have access to this workspace.", blocksEditor: true };
  }
  if (state.closed === "tooLarge") {
    return { text: "This document is too large to sync. Remove some content, then reload.", blocksEditor: true, action: "reload" };
  }
  if (state.failed) {
    return { text: "Couldn't start the editor. Reload to try again.", blocksEditor: true, action: "reload" };
  }
  if (state.connection === null || !state.synced) {
    return { text: "Connecting…", blocksEditor: false };
  }
  return { text: placeholder, blocksEditor: false };
}
