/**
 * D1 caps a row at about 2 MB, and R2 is not available, so snapshot and upload bytes live in
 * D1 child tables with this per-row cap (headroom below the platform limit). Revisit if R2 returns.
 */
export const MAX_BLOB_BYTES = 1_800_000;

/** Largest JSON request body any route accepts (uploads use their own cap). */
export const MAX_JSON_BYTES = 16 * 1024;
/** Personal workspaces one user may own (free-tier guard). */
export const MAX_PERSONAL_WORKSPACES = 50;

// ---- Rooms (WorkspaceRoom) ----
/** Largest single WebSocket message the room accepts; larger closes the socket with 4413. */
export const MAX_ROOM_MESSAGE_BYTES = 1_000_000;
/** Largest persisted Yjs state for one document (a compacted state is one DO storage row). */
export const MAX_DOC_BYTES = 1_500_000;
/** Updates are buffered and written to DO storage together, never per keystroke. */
export const ROOM_FLUSH_DELAY_MS = 5_000;
/** Incremental rows (or bytes) after which the room rewrites its storage as one compacted state. */
export const ROOM_COMPACT_AFTER_ROWS = 40;
export const ROOM_COMPACT_AFTER_BYTES = 256 * 1024;
/** A connected user is re-checked against D1 at most this often, as a backstop if notifyRoom failed. */
export const ROOM_REVALIDATE_SECONDS = 300;
/** Awareness: ids one socket may own, and the size of one state (cursor, name, colour). */
export const MAX_AWARENESS_IDS_PER_SOCKET = 4;
export const MAX_AWARENESS_STATE_CHARS = 2048;

// ---- History ----
/** Auto snapshots: not sooner than MIN after the last one, after QUIET seconds without edits, and at the latest MAX after the first unsaved edit. */
export const SNAPSHOT_MIN_INTERVAL_SECONDS = 300;
export const SNAPSHOT_QUIET_SECONDS = 30;
export const SNAPSHOT_MAX_AGE_SECONDS = 1800;
/** Kept per workspace; the oldest beyond the cap are deleted in the same batch as the insert. */
export const SNAPSHOT_RETENTION = { auto: 30, pre_restore: 20 } as const;
/** Named versions are never pruned automatically; this bounds storage. */
export const MAX_NAMED_SNAPSHOTS = 200;
