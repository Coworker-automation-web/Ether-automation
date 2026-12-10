import { classifyClose, isRoleChangeClose, shouldReconnectOnClose } from "./close";
import type { CollabClosedKind, CollabConnection, CollabStatus, ConnectCollab } from "./types";

type Listener<T> = (value: T) => void;

function emitter<T>(): { add(cb: Listener<T>): () => void; emit(value: T): void } {
  const set = new Set<Listener<T>>();
  return {
    add(cb) {
      set.add(cb);
      return () => {
        set.delete(cb);
      };
    },
    emit(value) {
      set.forEach((cb) => cb(value));
    },
  };
}

/** Reconnect delay doubles from 200 ms up to this cap (y-websocket's own exponential backoff). */
export const MAX_BACKOFF_MS = 10_000;
/** A flapping network must not turn into a request per retry: the handshake probe runs at most this often. */
export const PROBE_MIN_INTERVAL_MS = 5_000;

export interface WebsocketCollabDeps {
  /** Tests only. The browser's WebSocket is used otherwise. */
  readonly WebSocketPolyfill?: typeof WebSocket;
}

/**
 * Production transport: y-websocket against `GET /api/ws/:workspaceId`. The session cookie
 * authenticates the upgrade and the room enforces role; the browser sends Origin itself.
 * Cross-tab BroadcastChannel is off so a tab can never relay edits the room has not accepted.
 *
 * Closing rules (shared WS_CLOSE, docs/CONTRACTS.md):
 * - 4401, 4403, 4410, 4413: terminal. No reconnect; `onClosed` says why.
 * - 4409: the role changed. The socket stays down until `refreshAccess` (refetch /api/me) settles, then reconnects.
 * - anything else: reconnect with exponential backoff.
 * - a handshake refused with an HTTP status looks like a plain 1006 to the browser, so after a failed
 *   handshake `probeAccess` asks the API; a 401 or 403/404 there is terminal too.
 *
 * The room speaks standard y-protocols framing (what y-websocket implements).
 */
export function createWebsocketCollab(deps: WebsocketCollabDeps = {}): ConnectCollab {
  return async ({ workspaceId, config, refreshAccess, probeAccess }) => {
    const [Y, { WebsocketProvider }] = await Promise.all([import("yjs"), import("y-websocket")]);

    const doc = new Y.Doc();
    const provider = new WebsocketProvider(config.wsBase, encodeURIComponent(workspaceId), doc, {
      disableBc: true,
      maxBackoffTime: MAX_BACKOFF_MS,
      ...(deps.WebSocketPolyfill === undefined ? {} : { WebSocketPolyfill: deps.WebSocketPolyfill }),
      // y-websocket stops (and emits `closed`) when this says no. 4409 is handled below instead of here, so
      // that the reconnect waits for the refreshed role.
      shouldReconnect: (event) => shouldReconnectOnClose(event.code) && !isRoleChangeClose(event.code),
    });

    const status = emitter<CollabStatus>();
    const synced = emitter<void>();
    const closed = emitter<CollabClosedKind>();
    const roleChanged = emitter<void>();
    let current: CollabStatus = "connecting";
    let destroyed = false;
    let probing = false;
    let lastProbeAt = Number.NEGATIVE_INFINITY;

    const setStatus = (next: CollabStatus): void => {
      current = next;
      status.emit(next);
    };

    /** Stops the retries for good and tells the host why. */
    const terminate = (kind: CollabClosedKind): void => {
      if (destroyed) return;
      provider.disconnect();
      setStatus("disconnected");
      closed.emit(kind);
    };

    const probe = (): void => {
      if (probeAccess === undefined || probing || destroyed) return;
      const now = Date.now();
      if (now - lastProbeAt < PROBE_MIN_INTERVAL_MS) return;
      lastProbeAt = now;
      probing = true;
      probeAccess().then(
        (result) => {
          probing = false;
          if (result === "unauthenticated" || result === "forbidden") terminate(result);
        },
        () => {
          probing = false; // can't tell (offline?): keep retrying
        },
      );
    };

    provider.on("status", ({ status: s }) => {
      if (!destroyed) setStatus(s);
    });
    provider.on("sync", (isSynced) => {
      if (isSynced && !destroyed) synced.emit();
    });
    provider.on("connection-close", (event) => {
      // `event` is null when we closed the socket ourselves. A socket that never opened was refused.
      if (event === null || destroyed) return;
      if (classifyClose(event.code) === null && !isRoleChangeClose(event.code) && !provider.wsconnected) probe();
    });
    provider.on("closed", ({ code }) => {
      if (destroyed) return;
      const kind = classifyClose(code);
      if (kind !== null) {
        setStatus("disconnected");
        closed.emit(kind);
        return;
      }
      if (isRoleChangeClose(code)) {
        roleChanged.emit();
        void (async () => {
          try {
            await refreshAccess?.();
          } catch {
            // The room checks access again on connect; a failed refresh must not strand the editor offline.
          }
          if (!destroyed) provider.connect();
        })();
      }
    });

    const connection: CollabConnection = {
      doc,
      provider,
      status: () => current,
      onStatus: status.add,
      onSynced: synced.add,
      onClosed: closed.add,
      onRoleChanged: roleChanged.add,
      destroy() {
        if (destroyed) return;
        destroyed = true;
        provider.destroy();
        doc.destroy();
      },
    };
    return connection;
  };
}

export const connectWebsocketCollab: ConnectCollab = createWebsocketCollab();
