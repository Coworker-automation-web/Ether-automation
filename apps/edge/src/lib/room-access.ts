import type { RoomRole } from "@ether/shared";
import type { Db } from "../db";
import { loadWorkspaceAccess } from "./rbac";

/** The caller's current room role from D1 (the same rule as requireWorkspaceAccess), or null for no access. */
export async function currentRoomRole(db: Db, workspaceId: string, userId: string): Promise<RoomRole | null> {
  const row = await loadWorkspaceAccess(db, workspaceId, userId);
  if (!row) return null;
  if (row.scope === "personal") return row.ownerUserId === userId ? "owner" : null;
  return row.role ?? null;
}
