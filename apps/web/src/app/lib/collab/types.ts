import type * as Y from "yjs";
import type { Awareness } from "y-protocols/awareness";
import type { RuntimeConfig } from "../config";
import type { DocNode } from "../contracts";

export type CollabStatus = "connecting" | "connected" | "disconnected";

/**
 * The socket was closed for good; the client must NOT reconnect (shared WS_CLOSE):
 * 4401 unauthenticated, 4403 forbidden, 4410 revoked, 4413 tooLarge. `unauthenticated` and `forbidden`
 * also come from the handshake probe, because a browser cannot see the HTTP status of a refused upgrade.
 */
export type CollabClosedKind = "unauthenticated" | "forbidden" | "revoked" | "tooLarge";

/** What a failed handshake turned out to be. Only the first two stop the retries. */
export type AccessProbe = "ok" | "unauthenticated" | "forbidden" | "unknown";

/** Mock mode only: lets the mock API read and replace the live document like the server room does. */
export interface MockBinding {
  bind(hooks: { getContent(): DocNode; applyContent(doc: DocNode): void }): () => void;
}

export interface CollabConnection {
  readonly doc: Y.Doc;
  /** What TipTap's collaboration caret needs: an object carrying the shared Awareness. */
  readonly provider: { readonly awareness: Awareness };
  status(): CollabStatus;
  onStatus(cb: (status: CollabStatus) => void): () => void;
  /** First full sync with the room (or immediately for the mock). */
  onSynced(cb: () => void): () => void;
  onClosed(cb: (kind: CollabClosedKind) => void): () => void;
  /** Role changed while connected (close 4409): the client reconnects and should refresh its access. */
  onRoleChanged(cb: () => void): () => void;
  destroy(): void;
  readonly mock?: MockBinding;
}

export interface ConnectCollabOptions {
  readonly workspaceId: string;
  readonly config: RuntimeConfig;
  /**
   * Close 4409 (role changed): called, and awaited, before the socket reconnects. The host refetches
   * /api/me here so the editor already has the new role when the room starts accepting or dropping its edits.
   * A rejection does not stop the reconnect: the room re-checks access on connect.
   */
  readonly refreshAccess?: () => Promise<void>;
  /**
   * A handshake that failed without ever opening (the Worker answered 401/403/404, which the browser
   * reports as a bare 1006). Asks the API what the guard says. `unauthenticated` and `forbidden` stop
   * the retries; anything else keeps the backoff going.
   */
  readonly probeAccess?: () => Promise<AccessProbe>;
}

/** Async so Yjs and the socket provider load only when an editor mounts. */
export type ConnectCollab = (options: ConnectCollabOptions) => Promise<CollabConnection>;
