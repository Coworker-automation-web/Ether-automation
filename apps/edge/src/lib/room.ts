import type { Snapshot } from "@ether/shared";
import type { Env } from "../env";

export type RoomEvent =
  /** The user's membership ended: their sockets close with 4410. */
  | { type: "membership_removed"; userId: string }
  /** The user's role changed: their sockets close with 4409 so they reconnect with the new access. */
  | { type: "role_changed"; userId: string };

/** Results the room's internal endpoints return. The Worker maps them to typed API errors. */
export type RoomSnapshotResult =
  | { ok: true; snapshot: Snapshot }
  | { ok: false; code: "payload_too_large" | "conflict" | "unchanged" };
export type RoomRestoreResult =
  | { ok: true; restoredSnapshotId: string; preRestoreSnapshotId: string }
  | { ok: false; code: "not_found" | "payload_too_large" | "internal" };
export interface RoomAudit {
  orgId: string | null;
  actorId: string;
}

/** The only way the Worker talks to a room. The host name is a placeholder; routing is by Durable Object id. */
async function roomPost(env: Env, workspaceId: string, path: string, body: unknown): Promise<unknown> {
  const stub = env.WORKSPACE_ROOM.get(env.WORKSPACE_ROOM.idFromName(workspaceId));
  const res = await stub.fetch(
    new Request(`https://room.internal${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  if (!res.ok) throw new Error(`room ${path} failed`);
  return res.json();
}

/**
 * Tells a live WorkspaceRoom about a membership change so open sockets close immediately (4410 removed,
 * 4409 role changed). The room also re-checks connected users against D1 on its own schedule, so a
 * failed notification delays a revocation by minutes at most.
 */
export async function notifyRoom(env: Env, workspaceId: string, event: RoomEvent): Promise<void> {
  await roomPost(env, workspaceId, "/internal/notify", event);
}

/** Best effort: a failed notification must never fail (or roll back) the change that caused it. */
export async function notifyRoomSafely(env: Env, workspaceId: string, event: RoomEvent): Promise<void> {
  try {
    await notifyRoom(env, workspaceId, event);
  } catch (err) {
    console.error("notifyRoom failed", err instanceof Error ? err.name : "unknown");
  }
}

export async function roomSnapshot(
  env: Env,
  workspaceId: string,
  req: { kind: "named"; title: string; audit: RoomAudit },
): Promise<RoomSnapshotResult> {
  return (await roomPost(env, workspaceId, "/internal/snapshot", { ...req, workspaceId })) as RoomSnapshotResult;
}

export async function roomRestore(
  env: Env,
  workspaceId: string,
  req: { snapshotId: string; audit: RoomAudit },
): Promise<RoomRestoreResult> {
  return (await roomPost(env, workspaceId, "/internal/restore", { ...req, workspaceId })) as RoomRestoreResult;
}
