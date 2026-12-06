import {
  canChangeRole,
  canRemoveMember,
  canTransferAdmin,
  changeRoleResponseSchema,
  changeRoleSchema,
  createOrgResponseSchema,
  createOrgSchema,
  joinOrgResponseSchema,
  joinOrgSchema,
  membersResponseSchema,
  mintRoleKeyResponseSchema,
  mintRoleKeySchema,
  publicWorkspaceResponseSchema,
  roleKeysResponseSchema,
  transferAdminResponseSchema,
  transferAdminSchema,
  isRoleKeyFormat,
  type Role,
} from "@ether/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Context, Handler } from "hono";
import { createDb, type Db } from "../db";
import { memberships, orgs, roleKeys, users, workspaces } from "../db/schema";
import { auditInsert, serializeMeta } from "../lib/audit";
import { errorResponse } from "../lib/http";
import { ulid } from "../lib/ids";
import { generateRoleKey, hashRoleKey } from "../lib/role-keys";
import type { AppEnv } from "../lib/rbac";
import { notifyRoomSafely } from "../lib/room";
import { nowSeconds } from "../lib/time";
import { idParam, parseJson } from "../lib/validate";

const PUBLIC_WORKSPACE_TITLE = "Public Workspace";

async function publicWorkspaceId(db: Db, orgId: string): Promise<string | null> {
  const row = await db.select({ id: workspaces.id }).from(workspaces).where(and(eq(workspaces.orgId, orgId), eq(workspaces.scope, "organisation"))).get();
  return row?.id ?? null;
}

// ---------------------------------------------------------------------------
// POST /api/orgs
// ---------------------------------------------------------------------------
export const createOrg: Handler<AppEnv> = async (c) => {
  const body = await parseJson(c, createOrgSchema);
  if (!body.ok) return body.res;
  const db = createDb(c.env.DB);
  const userId = c.get("userId");
  const now = nowSeconds();
  const orgId = ulid();
  const workspaceId = ulid();

  // One atomic batch: an org can never exist without its Admin or its Public Workspace.
  await db.batch([
    db.insert(orgs).values({ id: orgId, name: body.data.name, createdBy: userId, createdAt: now }),
    db.insert(memberships).values({ orgId, userId, role: "admin", status: "active", joinedAt: now }),
    db.insert(workspaces).values({ id: workspaceId, scope: "organisation", orgId, kind: "draft", title: PUBLIC_WORKSPACE_TITLE, createdAt: now, updatedAt: now }),
    auditInsert(db, { orgId, actorId: userId, action: "org.create", target: orgId }),
  ]);
  return c.json(createOrgResponseSchema.parse({ org: { id: orgId, name: body.data.name, createdAt: now, publicWorkspaceId: workspaceId } }), 201);
};

// ---------------------------------------------------------------------------
// POST /api/orgs/join
// ---------------------------------------------------------------------------
export const joinOrg: Handler<AppEnv> = async (c) => {
  const body = await parseJson(c, joinOrgSchema);
  if (!body.ok) return body.res;
  const invalid = () => errorResponse(c, "key_invalid", "That key is not valid");
  // Malformed keys get the same answer as unknown ones: no format oracle.
  if (!isRoleKeyFormat(body.data.roleKey)) return invalid();

  const db = createDb(c.env.DB);
  const userId = c.get("userId");
  const now = nowSeconds();
  const keyHash = await hashRoleKey(body.data.roleKey);

  const key = await db
    .select({
      id: roleKeys.id,
      orgId: roleKeys.orgId,
      role: roleKeys.role,
      expiresAt: roleKeys.expiresAt,
      maxUses: roleKeys.maxUses,
      uses: roleKeys.uses,
      revokedAt: roleKeys.revokedAt,
      orgName: orgs.name,
      orgCreatedAt: orgs.createdAt,
      memberStatus: memberships.status,
    })
    .from(roleKeys)
    .innerJoin(orgs, eq(orgs.id, roleKeys.orgId))
    .leftJoin(memberships, and(eq(memberships.orgId, roleKeys.orgId), eq(memberships.userId, userId)))
    .where(eq(roleKeys.keyHash, keyHash))
    .get();

  if (!key || key.revokedAt !== null) return invalid();
  if (key.memberStatus === "active") return errorResponse(c, "already_member", "You are already a member of this organisation");
  if (key.expiresAt <= now) return errorResponse(c, "key_expired", "That key has expired");
  if (key.uses >= key.maxUses) return errorResponse(c, "key_exhausted", "That key has already been used");

  // Consume the key and add the membership atomically. The membership and audit rows are inserted only if
  // the UPDATE really changed a row (`changes()`), so two people racing for the last use cannot both get in.
  const d1 = c.env.DB;
  const meta = serializeMeta({ role: key.role, keyId: key.id });
  const [consumed] = await d1.batch([
    d1
      .prepare(
        `UPDATE role_keys SET uses = uses + 1
         WHERE id = ?1 AND uses < max_uses AND revoked_at IS NULL AND expires_at > ?2
           AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.org_id = role_keys.org_id AND m.user_id = ?3 AND m.status = 'active')`,
      )
      .bind(key.id, now, userId),
    d1
      .prepare(
        `INSERT INTO memberships (org_id, user_id, role, status, ai_key_delegated, joined_at)
         SELECT ?1, ?2, ?3, 'active', 0, ?4 WHERE changes() > 0
         ON CONFLICT (org_id, user_id) DO UPDATE SET role = excluded.role, status = 'active', ai_key_delegated = 0, joined_at = excluded.joined_at
         WHERE memberships.status = 'removed'`,
      )
      .bind(key.orgId, userId, key.role, now),
    d1
      .prepare(`INSERT INTO audit_log (id, org_id, actor_id, action, target, meta, created_at) SELECT ?1, ?2, ?3, 'org.join', ?4, ?5, ?6 WHERE changes() > 0`)
      .bind(ulid(), key.orgId, userId, key.id, meta, now),
  ]);

  if ((consumed?.meta.changes ?? 0) !== 1) {
    // Lost a race. Say why, from the current state.
    const fresh = await db.select({ uses: roleKeys.uses, maxUses: roleKeys.maxUses, revokedAt: roleKeys.revokedAt, expiresAt: roleKeys.expiresAt }).from(roleKeys).where(eq(roleKeys.id, key.id)).get();
    const member = await db.select({ status: memberships.status }).from(memberships).where(and(eq(memberships.orgId, key.orgId), eq(memberships.userId, userId))).get();
    if (member?.status === "active") return errorResponse(c, "already_member", "You are already a member of this organisation");
    if (!fresh || fresh.revokedAt !== null) return invalid();
    if (fresh.expiresAt <= now) return errorResponse(c, "key_expired", "That key has expired");
    return errorResponse(c, "key_exhausted", "That key has already been used");
  }

  const wsId = await publicWorkspaceId(db, key.orgId);
  if (!wsId) return errorResponse(c, "internal", "Something went wrong");
  return c.json(
    joinOrgResponseSchema.parse({ org: { id: key.orgId, name: key.orgName, createdAt: key.orgCreatedAt, publicWorkspaceId: wsId }, role: key.role }),
  );
};

// ---------------------------------------------------------------------------
// Members
// ---------------------------------------------------------------------------
const memberColumns = {
  userId: users.id,
  name: users.name,
  email: users.email,
  picture: users.picture,
  role: memberships.role,
  joinedAt: memberships.joinedAt,
  aiKeyDelegated: memberships.aiKeyDelegated,
};

async function loadMember(db: Db, orgId: string, userId: string) {
  return db
    .select(memberColumns)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, userId), eq(memberships.status, "active")))
    .get();
}

export const listMembers: Handler<AppEnv> = async (c) => {
  const db = createDb(c.env.DB);
  const rows = await db
    .select(memberColumns)
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.orgId, c.get("orgId")), eq(memberships.status, "active")))
    .orderBy(memberships.joinedAt, users.id)
    .limit(1000);
  return c.json(membersResponseSchema.parse({ members: rows }));
};

export const removeMember: Handler<AppEnv> = async (c) => {
  const targetId = idParam(c, "userId");
  if (!targetId) return errorResponse(c, "validation", "Invalid user id");
  const db = createDb(c.env.DB);
  const orgId = c.get("orgId");
  const actor = c.get("role") as Role;

  const target = await loadMember(db, orgId, targetId);
  if (!target) return errorResponse(c, "not_found", "Not found");
  if (!canRemoveMember(actor, target.role)) return errorResponse(c, "last_admin", "Transfer the Admin role before removing the Admin");

  // `role <> 'admin'` is repeated in the write so a concurrent promotion cannot slip past the check above.
  const [removed] = await db.batch([
    db
      .update(memberships)
      .set({ status: "removed", aiKeyDelegated: false })
      .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, targetId), eq(memberships.status, "active"), sql`${memberships.role} <> 'admin'`))
      .returning({ userId: memberships.userId }),
    auditInsert(db, { orgId, actorId: c.get("userId"), action: "member.remove", target: targetId, meta: { role: target.role } }),
  ]);
  if (removed.length === 0) return errorResponse(c, "conflict", "The member changed; try again");

  const ws = await publicWorkspaceId(db, orgId);
  if (ws) await notifyRoomSafely(c.env, ws, { type: "membership_removed", userId: targetId });
  return c.body(null, 204);
};

export const changeRole: Handler<AppEnv> = async (c) => {
  const targetId = idParam(c, "userId");
  if (!targetId) return errorResponse(c, "validation", "Invalid user id");
  const body = await parseJson(c, changeRoleSchema);
  if (!body.ok) return body.res;
  const { role: next, aiKeyDelegated } = body.data;
  if (aiKeyDelegated === true && next !== "executive") return errorResponse(c, "validation", "Only an executive can hold AI-key delegation");

  const db = createDb(c.env.DB);
  const orgId = c.get("orgId");
  const target = await loadMember(db, orgId, targetId);
  if (!target) return errorResponse(c, "not_found", "Not found");
  if (!canChangeRole(c.get("role") as Role, target.role, next)) {
    return errorResponse(c, target.role === "admin" ? "last_admin" : "forbidden", target.role === "admin" ? "Transfer the Admin role first" : "You do not have permission to do that");
  }

  const delegation = next === "executive" ? (aiKeyDelegated ?? (target.role === "executive" ? target.aiKeyDelegated : false)) : false;
  if (next === target.role && delegation === target.aiKeyDelegated) {
    return c.json(changeRoleResponseSchema.parse({ member: target })); // nothing to change, nothing to audit
  }

  const [updated] = await db.batch([
    db
      .update(memberships)
      .set({ role: next, aiKeyDelegated: delegation })
      .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, targetId), eq(memberships.status, "active"), sql`${memberships.role} <> 'admin'`))
      .returning({ userId: memberships.userId }),
    auditInsert(db, { orgId, actorId: c.get("userId"), action: "role.change", target: targetId, meta: { from: target.role, to: next, aiKeyDelegated: delegation } }),
  ]);
  if (updated.length === 0) return errorResponse(c, "conflict", "The member changed; try again");

  if (next !== target.role) {
    const ws = await publicWorkspaceId(db, orgId);
    if (ws) await notifyRoomSafely(c.env, ws, { type: "role_changed", userId: targetId });
  }
  const member = await loadMember(db, orgId, targetId);
  return c.json(changeRoleResponseSchema.parse({ member }));
};

export const transferAdmin: Handler<AppEnv> = async (c) => {
  const body = await parseJson(c, transferAdminSchema);
  if (!body.ok) return body.res;
  const db = createDb(c.env.DB);
  const orgId = c.get("orgId");
  const actorId = c.get("userId");
  const targetId = body.data.toUserId;
  const invalidTarget = () => errorResponse(c, "invalid_transfer_target", "Pick an existing Executive");

  if (targetId === actorId) return invalidTarget();
  const target = await loadMember(db, orgId, targetId);
  if (!target || !canTransferAdmin(c.get("role") as Role, target.role)) return invalidTarget();

  // Demote first, then promote, in ONE batch: the partial unique index allows only one active admin, and
  // each step is conditional on the other, so no failure mode leaves the org with zero or two admins.
  let results;
  try {
    results = await db.batch([
      db
        .update(memberships)
        .set({ role: "executive", aiKeyDelegated: false })
        .where(
          and(
            eq(memberships.orgId, orgId),
            eq(memberships.userId, actorId),
            eq(memberships.role, "admin"),
            eq(memberships.status, "active"),
            sql`EXISTS (SELECT 1 FROM memberships t WHERE t.org_id = ${orgId} AND t.user_id = ${targetId} AND t.role = 'executive' AND t.status = 'active')`,
          ),
        )
        .returning({ userId: memberships.userId }),
      db
        .update(memberships)
        .set({ role: "admin", aiKeyDelegated: false })
        .where(and(eq(memberships.orgId, orgId), eq(memberships.userId, targetId), eq(memberships.role, "executive"), eq(memberships.status, "active"), sql`changes() > 0`))
        .returning({ userId: memberships.userId }),
      auditInsert(db, { orgId, actorId, action: "admin.transfer", target: targetId }),
    ]);
  } catch {
    return errorResponse(c, "conflict", "The organisation changed; try again");
  }
  if (results[0].length !== 1 || results[1].length !== 1) return errorResponse(c, "conflict", "The organisation changed; try again");

  const ws = await publicWorkspaceId(db, orgId);
  if (ws) {
    await notifyRoomSafely(c.env, ws, { type: "role_changed", userId: actorId });
    await notifyRoomSafely(c.env, ws, { type: "role_changed", userId: targetId });
  }
  return c.json(transferAdminResponseSchema.parse({ adminUserId: targetId }));
};

// ---------------------------------------------------------------------------
// Role keys: only a hash is stored; the plaintext leaves the server once, in the mint response.
// ---------------------------------------------------------------------------
const keyInfo = {
  id: roleKeys.id,
  role: roleKeys.role,
  label: roleKeys.label,
  expiresAt: roleKeys.expiresAt,
  maxUses: roleKeys.maxUses,
  uses: roleKeys.uses,
  revokedAt: roleKeys.revokedAt,
  createdAt: roleKeys.createdAt,
};

export const listKeys: Handler<AppEnv> = async (c) => {
  const rows = await createDb(c.env.DB).select(keyInfo).from(roleKeys).where(eq(roleKeys.orgId, c.get("orgId"))).orderBy(desc(roleKeys.createdAt), desc(roleKeys.id)).limit(200);
  return c.json(roleKeysResponseSchema.parse({ keys: rows }));
};

export const mintKey: Handler<AppEnv> = async (c) => {
  const body = await parseJson(c, mintRoleKeySchema);
  if (!body.ok) return body.res;
  const db = createDb(c.env.DB);
  const orgId = c.get("orgId");
  const now = nowSeconds();
  const id = ulid();
  const key = generateRoleKey();
  const expiresAt = now + body.data.expiresInHours * 3600;

  await db.batch([
    db.insert(roleKeys).values({
      id,
      orgId,
      role: body.data.role,
      keyHash: await hashRoleKey(key),
      label: body.data.label,
      expiresAt,
      maxUses: body.data.maxUses,
      createdBy: c.get("userId"),
      createdAt: now,
    }),
    auditInsert(db, { orgId, actorId: c.get("userId"), action: "key.mint", target: id, meta: { role: body.data.role, maxUses: body.data.maxUses, expiresAt } }),
  ]);
  c.header("Cache-Control", "no-store");
  return c.json(mintRoleKeyResponseSchema.parse({ id, role: body.data.role, label: body.data.label, expiresAt, maxUses: body.data.maxUses, createdAt: now, key }), 201);
};

export const revokeKey: Handler<AppEnv> = async (c) => {
  const keyId = idParam(c, "keyId");
  if (!keyId) return errorResponse(c, "validation", "Invalid key id");
  const db = createDb(c.env.DB);
  const orgId = c.get("orgId");
  const now = nowSeconds();

  const existing = await db.select({ revokedAt: roleKeys.revokedAt }).from(roleKeys).where(and(eq(roleKeys.id, keyId), eq(roleKeys.orgId, orgId))).get();
  if (!existing) return errorResponse(c, "not_found", "Not found"); // also covers another org's key id
  if (existing.revokedAt === null) {
    await db.batch([
      db.update(roleKeys).set({ revokedAt: now }).where(and(eq(roleKeys.id, keyId), eq(roleKeys.orgId, orgId), sql`${roleKeys.revokedAt} IS NULL`)),
      auditInsert(db, { orgId, actorId: c.get("userId"), action: "key.revoke", target: keyId }),
    ]);
  }
  return c.body(null, 204); // revoking twice is fine
};

// ---------------------------------------------------------------------------
// Public Workspace
// ---------------------------------------------------------------------------
export const readPublicWorkspace: Handler<AppEnv> = async (c) => {
  const row = await createDb(c.env.DB)
    .select()
    .from(workspaces)
    .where(and(eq(workspaces.orgId, c.get("orgId")), eq(workspaces.scope, "organisation")))
    .get();
  if (!row) return errorResponse(c, "not_found", "Not found");
  return c.json(publicWorkspaceResponseSchema.parse({ workspace: row, role: c.get("role") }));
};

export type OrgContext = Context<AppEnv>;
