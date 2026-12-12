import { filesResponseSchema } from "@ether/shared";
import { and, desc, eq, or } from "drizzle-orm";
import type { Handler } from "hono";
import { createDb } from "../db";
import { memberships, orgs, uploads, users, workspaces } from "../db/schema";
import { errorResponse } from "../lib/http";
import { MAX_BLOB_BYTES } from "../lib/limits";
import { toBytes } from "../lib/gzip";
import { idParam } from "../lib/validate";
import type { AppEnv } from "../lib/rbac";

const MAX_FILES_LISTED = 200;

/**
 * Files the caller may see: uploads in the Public Workspace of every organisation they are an ACTIVE member of,
 * and only the published ones (or their own private ones). Membership comes from the database, never the client.
 */
const visibleTo = (userId: string) =>
  and(eq(memberships.userId, userId), eq(memberships.status, "active"), or(eq(uploads.visibility, "published"), eq(uploads.uploadedBy, userId)));

export const listFiles: Handler<AppEnv> = async (c) => {
  const userId = c.get("userId");
  const rows = await createDb(c.env.DB)
    .select({
      id: uploads.id,
      workspaceId: uploads.workspaceId,
      filename: uploads.filename,
      contentType: uploads.contentType,
      size: uploads.size,
      visibility: uploads.visibility,
      createdAt: uploads.createdAt,
      orgId: orgs.id,
      orgName: orgs.name,
      uploadedByName: users.name,
      uploadedBy: uploads.uploadedBy,
    })
    .from(uploads)
    .innerJoin(workspaces, eq(workspaces.id, uploads.workspaceId))
    .innerJoin(orgs, eq(orgs.id, workspaces.orgId))
    .innerJoin(memberships, eq(memberships.orgId, orgs.id))
    .innerJoin(users, eq(users.id, uploads.uploadedBy))
    .where(visibleTo(userId))
    .orderBy(desc(uploads.createdAt), desc(uploads.id))
    .limit(MAX_FILES_LISTED);
  return c.json(filesResponseSchema.parse({ files: rows.map(({ uploadedBy, ...f }) => ({ ...f, mine: uploadedBy === userId })) }));
};

/** RFC 5987 encoding, so any filename survives the header and cannot inject another one. */
const contentDisposition = (name: string): string => {
  const ascii = name.replace(/[^\x20-\x7e]|["\\%;]/g, "_");
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)}`;
};

export const downloadFile: Handler<AppEnv> = async (c) => {
  const uploadId = idParam(c, "uploadId");
  if (!uploadId) return errorResponse(c, "not_found", "Not found");
  const userId = c.get("userId");
  const db = createDb(c.env.DB);

  // One query decides access: the upload must be in a Public Workspace of an org the caller is active in,
  // and published or the caller's own. Anything else is the same 404 as a missing file.
  const meta = await db
    .select({ filename: uploads.filename, contentType: uploads.contentType, size: uploads.size })
    .from(uploads)
    .innerJoin(workspaces, eq(workspaces.id, uploads.workspaceId))
    .innerJoin(memberships, eq(memberships.orgId, workspaces.orgId))
    .where(and(eq(uploads.id, uploadId), visibleTo(userId)))
    .get();
  if (!meta) return errorResponse(c, "not_found", "Not found");

  const row = await c.env.DB.prepare(`SELECT data FROM upload_data WHERE upload_id = ?1`).bind(uploadId).first<{ data: unknown }>();
  if (!row) return errorResponse(c, "not_found", "Not found");
  const bytes = toBytes(row.data);
  if (bytes.byteLength > MAX_BLOB_BYTES) return errorResponse(c, "internal", "Something went wrong");

  return new Response(bytes, {
    headers: {
      "content-type": meta.contentType,
      "content-length": String(bytes.byteLength),
      "content-disposition": contentDisposition(meta.filename),
      "x-content-type-options": "nosniff",
      "cache-control": "private, no-store",
    },
  });
};
