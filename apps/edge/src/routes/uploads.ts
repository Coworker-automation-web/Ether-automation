import { MAX_UPLOAD_BYTES, uploadResponseSchema } from "@ether/shared";
import { and, eq } from "drizzle-orm";
import type { Handler } from "hono";
import { createDb } from "../db";
import { workspaces } from "../db/schema";
import { serializeMeta } from "../lib/audit";
import { errorResponse } from "../lib/http";
import { ulid } from "../lib/ids";
import type { AppEnv } from "../lib/rbac";
import { nowSeconds } from "../lib/time";
import { resolveUploadType, sanitizeFilename } from "../lib/upload-types";

const FORM_OVERHEAD_BYTES = 64 * 1024; // multipart boundaries and the small text fields

/** POST multipart/form-data: `file` (required), `visibility` ("private" | "published", default private). */
export const uploadToPublicWorkspace: Handler<AppEnv> = async (c) => {
  // Cheap early refusal; the real size is checked again on the parsed file.
  if (Number(c.req.header("content-length") ?? "0") > MAX_UPLOAD_BYTES + FORM_OVERHEAD_BYTES) {
    return errorResponse(c, "payload_too_large", "That file is too large");
  }
  if (!(c.req.header("content-type") ?? "").toLowerCase().startsWith("multipart/form-data")) {
    return errorResponse(c, "validation", "Send the file as multipart/form-data");
  }
  let form: FormData;
  try {
    form = await c.req.formData();
  } catch {
    return errorResponse(c, "validation", "Invalid upload");
  }
  const file = form.get("file");
  const visibilityField = form.get("visibility");
  if (typeof file === "string" || file === null) return errorResponse(c, "validation", "A file is required");
  if (visibilityField !== null && visibilityField !== "private" && visibilityField !== "published") {
    return errorResponse(c, "validation", "Invalid visibility");
  }
  if (file.size === 0) return errorResponse(c, "validation", "The file is empty");
  if (file.size > MAX_UPLOAD_BYTES) return errorResponse(c, "payload_too_large", "That file is too large");

  const buffer = await file.arrayBuffer();
  const contentType = resolveUploadType(file.type, new Uint8Array(buffer));
  if (!contentType) return errorResponse(c, "validation", "That file type is not allowed");

  const d1 = c.env.DB;
  const db = createDb(d1);
  const orgId = c.get("orgId");
  const ws = await db.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.orgId, orgId), eq(workspaces.scope, "organisation"))).get();
  if (!ws) return errorResponse(c, "not_found", "Not found");

  const id = ulid();
  const now = nowSeconds();
  const filename = sanitizeFilename(file.name);
  const visibility = visibilityField === "published" ? "published" : "private";

  // Raw statements so the bytes bind as an ArrayBuffer (portable across Workers and Node tests).
  await d1.batch([
    d1
      .prepare(`INSERT INTO uploads (id, workspace_id, uploaded_by, filename, content_type, size, visibility, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)`)
      .bind(id, ws.id, c.get("userId"), filename, contentType, buffer.byteLength, visibility, now),
    d1.prepare(`INSERT INTO upload_data (upload_id, data) VALUES (?1, ?2)`).bind(id, buffer),
    d1
      .prepare(`INSERT INTO audit_log (id, org_id, actor_id, action, target, meta, created_at) VALUES (?1, ?2, ?3, 'upload.create', ?4, ?5, ?6)`)
      .bind(ulid(), orgId, c.get("userId"), id, serializeMeta({ size: buffer.byteLength, contentType, visibility }), now),
  ]);

  return c.json(
    uploadResponseSchema.parse({ upload: { id, workspaceId: ws.id, filename, contentType, size: buffer.byteLength, visibility, createdAt: now } }),
    201,
  );
};
