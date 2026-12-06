import { createPersonalWorkspaceResponseSchema, createPersonalWorkspaceSchema, personalWorkspacesResponseSchema } from "@ether/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Handler } from "hono";
import { createDb } from "../db";
import { workspaces } from "../db/schema";
import { auditInsert } from "../lib/audit";
import { errorResponse } from "../lib/http";
import { ulid } from "../lib/ids";
import { MAX_PERSONAL_WORKSPACES } from "../lib/limits";
import type { AppEnv } from "../lib/rbac";
import { nowSeconds } from "../lib/time";
import { parseJson } from "../lib/validate";

const mine = (userId: string) => and(eq(workspaces.scope, "personal"), eq(workspaces.ownerUserId, userId));

export const listPersonal: Handler<AppEnv> = async (c) => {
  const rows = await createDb(c.env.DB).select().from(workspaces).where(mine(c.get("userId"))).orderBy(desc(workspaces.updatedAt), desc(workspaces.id)).limit(MAX_PERSONAL_WORKSPACES);
  return c.json(personalWorkspacesResponseSchema.parse({ workspaces: rows }));
};

export const createPersonal: Handler<AppEnv> = async (c) => {
  const body = await parseJson(c, createPersonalWorkspaceSchema);
  if (!body.ok) return body.res;
  const db = createDb(c.env.DB);
  const userId = c.get("userId");

  const count = await db.select({ n: sql<number>`count(*)` }).from(workspaces).where(mine(userId)).get();
  if ((count?.n ?? 0) >= MAX_PERSONAL_WORKSPACES) {
    return errorResponse(c, "conflict", `You can have up to ${MAX_PERSONAL_WORKSPACES} personal workspaces`);
  }
  const now = nowSeconds();
  const id = ulid();
  await db.batch([
    db.insert(workspaces).values({ id, scope: "personal", ownerUserId: userId, kind: "draft", title: body.data.title, createdAt: now, updatedAt: now }),
    auditInsert(db, { actorId: userId, action: "personal.create", target: id }),
  ]);
  const row = await db.select().from(workspaces).where(eq(workspaces.id, id)).get();
  return c.json(createPersonalWorkspaceResponseSchema.parse({ workspace: row }), 201);
};
