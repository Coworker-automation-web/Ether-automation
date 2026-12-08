import { describe, expect, it } from "vitest";
import { MAX_BLOB_BYTES, SNAPSHOT_RETENTION } from "../src/lib/limits";
import { DEFAULT_ROOM_CONFIG, nextDueMs, snapshotDue, type ScheduleState } from "../src/lib/room-schedule";

const cfg = DEFAULT_ROOM_CONFIG;
const T0 = 1_800_000_000; // seconds
const state = (over: Partial<ScheduleState> = {}): ScheduleState => ({
  now: T0 * 1000,
  pendingSince: null,
  dirtySince: 0,
  lastSnapshotAt: 0,
  lastUpdateAt: 0,
  ...over,
});

describe("snapshot debounce rules (production constants)", () => {
  it("defaults: 5 min minimum, 30 s quiet, 30 min maximum age", () => {
    expect(cfg.snapshotMinIntervalSeconds).toBe(300);
    expect(cfg.snapshotQuietSeconds).toBe(30);
    expect(cfg.snapshotMaxAgeSeconds).toBe(1800);
    expect(cfg.maxBlobBytes).toBe(MAX_BLOB_BYTES);
    expect(SNAPSHOT_RETENTION.auto).toBeGreaterThan(0);
  });

  it("never snapshots a clean document", () => {
    expect(snapshotDue(state({ lastUpdateAt: (T0 - 999) * 1000 }), cfg)).toBe(false);
    expect(nextDueMs(state(), cfg)).toBeNull();
  });

  it("waits for a quiet period after the last edit", () => {
    const s = state({ dirtySince: T0 - 10, lastSnapshotAt: T0 - 3600, lastUpdateAt: (T0 - 5) * 1000 });
    expect(snapshotDue(s, cfg)).toBe(false);
    expect(snapshotDue({ ...s, now: s.now + 26_000 }, cfg)).toBe(true);
  });

  it("never sooner than the minimum interval after the previous snapshot, even when quiet", () => {
    const s = state({ dirtySince: T0 - 100, lastSnapshotAt: T0 - 100, lastUpdateAt: (T0 - 90) * 1000 });
    expect(snapshotDue(s, cfg)).toBe(false);
    expect(snapshotDue({ ...s, now: (T0 + 201) * 1000 }, cfg)).toBe(true);
  });

  it("continuous typing still gets a snapshot once the first unsaved edit is 30 minutes old", () => {
    const s = state({ dirtySince: T0 - 1801, lastSnapshotAt: T0 - 4000, lastUpdateAt: (T0 - 1) * 1000 });
    expect(snapshotDue(s, cfg)).toBe(true);
  });

  it("schedules the alarm for the earliest of the buffered flush and the snapshot", () => {
    const s = state({ pendingSince: T0 * 1000, dirtySince: T0, lastSnapshotAt: T0 - 4000, lastUpdateAt: T0 * 1000 });
    expect(nextDueMs(s, cfg)).toBe(T0 * 1000 + cfg.flushDelayMs); // 5 s flush before the 30 s quiet snapshot
    expect(nextDueMs({ ...s, pendingSince: null }, cfg)).toBe(T0 * 1000 + 30_000);
  });
});
