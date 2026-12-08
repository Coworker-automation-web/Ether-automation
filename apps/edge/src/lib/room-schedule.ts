import {
  MAX_BLOB_BYTES,
  ROOM_FLUSH_DELAY_MS,
  SNAPSHOT_MAX_AGE_SECONDS,
  SNAPSHOT_MIN_INTERVAL_SECONDS,
  SNAPSHOT_QUIET_SECONDS,
} from "./limits";

/** Timing and size knobs of a room. Production uses the constants; tests build a room with smaller ones. */
export interface RoomConfig {
  flushDelayMs: number;
  snapshotMinIntervalSeconds: number;
  snapshotQuietSeconds: number;
  snapshotMaxAgeSeconds: number;
  /** A snapshot larger than this (after gzip) is not written. */
  maxBlobBytes: number;
}

export const DEFAULT_ROOM_CONFIG: RoomConfig = {
  flushDelayMs: ROOM_FLUSH_DELAY_MS,
  snapshotMinIntervalSeconds: SNAPSHOT_MIN_INTERVAL_SECONDS,
  snapshotQuietSeconds: SNAPSHOT_QUIET_SECONDS,
  snapshotMaxAgeSeconds: SNAPSHOT_MAX_AGE_SECONDS,
  maxBlobBytes: MAX_BLOB_BYTES,
};

export interface ScheduleState {
  /** ms */
  now: number;
  /** ms of the oldest buffered (unwritten) update; null when nothing is buffered */
  pendingSince: number | null;
  /** seconds of the first edit since the last snapshot; 0 = clean */
  dirtySince: number;
  /** seconds */
  lastSnapshotAt: number;
  /** ms */
  lastUpdateAt: number;
}

/** May an automatic snapshot be taken right now? Never when clean, never inside the minimum interval. */
export function snapshotDue(s: ScheduleState, cfg: RoomConfig): boolean {
  if (s.dirtySince === 0) return false;
  if (s.now < (s.lastSnapshotAt + cfg.snapshotMinIntervalSeconds) * 1000) return false;
  const quiet = s.now >= s.lastUpdateAt + cfg.snapshotQuietSeconds * 1000;
  const tooOld = s.now >= (s.dirtySince + cfg.snapshotMaxAgeSeconds) * 1000;
  return quiet || tooOld;
}

/** When the room's alarm should next fire (ms), or null when there is nothing to do. */
export function nextDueMs(s: ScheduleState, cfg: RoomConfig): number | null {
  const due: number[] = [];
  if (s.pendingSince !== null) due.push(s.pendingSince + cfg.flushDelayMs);
  if (s.dirtySince > 0) {
    const minAt = (s.lastSnapshotAt + cfg.snapshotMinIntervalSeconds) * 1000;
    const quietAt = s.lastUpdateAt + cfg.snapshotQuietSeconds * 1000;
    const maxAt = Math.max(minAt, (s.dirtySince + cfg.snapshotMaxAgeSeconds) * 1000);
    due.push(Math.min(Math.max(minAt, quietAt), maxAt));
  }
  return due.length === 0 ? null : Math.max(Math.min(...due), s.now + 50);
}
