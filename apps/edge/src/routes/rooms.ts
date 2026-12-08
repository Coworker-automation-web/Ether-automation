import { historyQuerySchema, nameVersionResponseSchema, nameVersionSchema, restoreResponseSchema, ROOM_HEADERS, snapshotsResponseSchema } from "@ether/shared";
import { and, desc, eq, lt, or, type SQL } from "drizzle-orm";
import type { Handler } from "hono";
import { createDb } from "../db";
import { snapshots } from "../db/schema";
import { errorResponse } from "../lib/http";
import { idParam, parseJson } from "../lib/validate";
import type { AppEnv } from "../lib/rbac";
import { roomRestore, roomSnapshot } from "../lib/room";

// ---------------------------------------------------------------------------
// GET /api/ws/:workspaceId  (guards already ran: session, workspace read access)
// ---------------------------------------------------------------------------
export const connectWs: Handler<AppEnv> = async (c) => {
  if (c.req.header("upgrade")?.toLowerCase() !== "websocket") return errorResponse(c, "validation", "Expected a WebSocket upgrade");
  const ws = c.get("workspace");

  // Start from the client's headers, drop everything under the room's trust prefix and the credentials,
  // then set the three trusted headers from the guard's result. The room believes only those.
  const headers = new Headers(c.req.raw.headers);
  for (const name of [...headers.keys()]) {
    if (name.toLowerCase().startsWith("x-ether-")) headers.delete(name);
  }
  headers.delete("cookie");
  headers.delete("authorization");
  headers.set(ROOM_HEADERS.userId, c.get("userId"));
  headers.set(ROOM_HEADERS.role, c.get("roomRole"));
  headers.set(ROOM_HEADERS.workspaceId, ws.id);

  const stub = c.env.WORKSPACE_ROOM.get(c.env.WORKSPACE_ROOM.idFromName(ws.id));
  const res = await stub.fetch(new Request("https://room.internal/ws", { method: "GET", headers }));
  // A response from a stub has immutable headers, which the security-headers middleware must still extend.
  const socket = (res as Response & { webSocket?: WebSocket | null }).webSocket;
  if (res.status === 101 && socket) return new Response(null, { status: 101, webSocket: socket } as ResponseInit);
  return new Response(res.body, { status: res.status, headers: res.headers });
};

// ---------------------------------------------------------------------------
// History
// ---------------------------------------------------------------------------
const CURSOR = /^(\d{1,12})\.(.{1,64})$/;

/** GET /api/workspaces/:workspaceId/history?limit=&before= : newest first. */
export const listHistory: Handler<AppEnv> = async (c) => {
  const q = historyQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
  if (!q.success) return errorResponse(c, "validation", "Invalid query");
  const { limit, before } = q.data;

  const conds: SQL[] = [eq(snapshots.workspaceId, c.get("workspace").id)];
  if (before !== undefined) {
    const m = CURSOR.exec(before);
    if (!m) return errorResponse(c, "validation", "Invalid cursor");
    const at = Number(m[1]);
    const id = m[2] as string;
    conds.push(or(lt(snapshots.createdAt, at), and(eq(snapshots.createdAt, at), lt(snapshots.id, id))) as SQL);
  }
  const rows = await createDb(c.env.DB)
    .select({
      id: snapshots.id,
      kind: snapshots.kind,
      title: snapshots.title,
      summary: snapshots.summary,
      summary_status: snapshots.summaryStatus,
      bytes: snapshots.bytes,
      created_at: snapshots.createdAt,
    })
    .from(snapshots)
    .where(and(...conds))
    .orderBy(desc(snapshots.createdAt), desc(snapshots.id))
    .limit(limit + 1);

  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  const nextCursor = rows.length > limit && last ? `${last.created_at}.${last.id}` : null;
  return c.json(snapshotsResponseSchema.parse({ snapshots: page, nextCursor }));
};

/** POST /api/workspaces/:workspaceId/history {title} : a named version of the live document. */
export const nameVersion: Handler<AppEnv> = async (c) => {
  const body = await parseJson(c, nameVersionSchema);
  if (!body.ok) return body.res;
  const ws = c.get("workspace");
  const result = await roomSnapshot(c.env, ws.id, { kind: "named", title: body.data.title, audit: { orgId: ws.orgId, actorId: c.get("userId") } });
  if (!result.ok) {
    return result.code === "payload_too_large"
      ? errorResponse(c, "payload_too_large", "The document is too large to save as a version")
      : errorResponse(c, "conflict", "This workspace has reached its limit of named versions, or a save is in progress");
  }
  return c.json(nameVersionResponseSchema.parse({ snapshot: result.snapshot }), 201);
};

/** POST /api/workspaces/:workspaceId/history/:snapshotId/restore */
export const restoreVersion: Handler<AppEnv> = async (c) => {
  const snapshotId = idParam(c, "snapshotId");
  if (!snapshotId) return errorResponse(c, "validation", "Invalid snapshot id");
  const ws = c.get("workspace");
  const result = await roomRestore(c.env, ws.id, { snapshotId, audit: { orgId: ws.orgId, actorId: c.get("userId") } });
  if (!result.ok) {
    if (result.code === "not_found") return errorResponse(c, "not_found", "Not found");
    if (result.code === "payload_too_large") return errorResponse(c, "payload_too_large", "The document is too large to take a safety copy; nothing was changed");
    return errorResponse(c, "internal", "Something went wrong");
  }
  return c.json(restoreResponseSchema.parse({ restoredSnapshotId: result.restoredSnapshotId, preRestoreSnapshotId: result.preRestoreSnapshotId }));
};
