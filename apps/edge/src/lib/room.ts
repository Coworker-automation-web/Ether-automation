import type { Env } from "../env";

export type RoomEvent =
  /** The user's membership ended: their sockets close with 4410. */
  | { type: "membership_removed"; userId: string }
  /** The user's role changed: their sockets close with 4409 so they reconnect with the new access. */
  | { type: "role_changed"; userId: string };

/**
 * Tells a live WorkspaceRoom about a membership change so open sockets close immediately.
 * TODO(step 2): implement by calling the room Durable Object's internal /notify endpoint.
 * Until then this is a no-op: the next HTTP request is already denied by the role/membership check,
 * and a socket is re-authorised on its next connect.
 */
export async function notifyRoom(_env: Env, _workspaceId: string, _event: RoomEvent): Promise<void> {
  /* intentionally empty */
}

/** Best effort: a failed notification must never fail (or roll back) the change that caused it. */
export async function notifyRoomSafely(env: Env, workspaceId: string, event: RoomEvent): Promise<void> {
  try {
    await notifyRoom(env, workspaceId, event);
  } catch (err) {
    console.error("notifyRoom failed", err instanceof Error ? err.name : "unknown");
  }
}
