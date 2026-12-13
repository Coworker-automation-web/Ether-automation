import {
  ASSIGNABLE_ROLES,
  canChangeRole,
  canRemoveMember,
  canTransferAdmin,
  createOrgSchema,
  isRoleKeyFormat,
  mintRoleKeySchema,
  normalizeRoleKey,
  type AssignableRole,
  type Member,
  type MintRoleKeyInput,
  type Role,
  type RoleKeyInfo,
} from "@ether/shared";
import { ApiError, describeError } from "../../lib/errors";

/** Everything here asks the shared helpers; no permission rule or limit is written out in this file. */

const ROLE_LABELS: Readonly<Record<Role, string>> = {
  admin: "Admin",
  executive: "Executive",
  member: "Member",
  viewer: "Viewer",
};

export function roleLabel(role: Role): string {
  return ROLE_LABELS[role];
}

// ---------- Members ----------

export interface MemberActions {
  /** Roles the caller may move this member to (empty = show the role as text). */
  readonly assignableRoles: readonly AssignableRole[];
  readonly canRemove: boolean;
  readonly canTransferAdmin: boolean;
  /** Executives carry the "Admin delegated AI-key management" flag; only a caller who may change roles may flip it. */
  readonly canDelegateAiKey: boolean;
}

const NONE: MemberActions = { assignableRoles: [], canRemove: false, canTransferAdmin: false, canDelegateAiKey: false };

/**
 * What the caller may do to one member. The caller can never act on themselves (an Admin's own row
 * has no actions: leaving or handing over goes through transfer), and the server stays the authority.
 */
export function memberActions(actor: Role, member: Pick<Member, "role">, isSelf: boolean): MemberActions {
  if (isSelf) return NONE;
  const assignableRoles = ASSIGNABLE_ROLES.filter((next) => canChangeRole(actor, member.role, next));
  return {
    assignableRoles,
    canRemove: canRemoveMember(actor, member.role),
    canTransferAdmin: canTransferAdmin(actor, member.role),
    canDelegateAiKey: member.role === "executive" && assignableRoles.length > 0,
  };
}

// ---------- Role keys ----------

export type KeyStatus = "active" | "expired" | "used_up" | "revoked";

const KEY_STATUS_LABELS: Readonly<Record<KeyStatus, string>> = {
  active: "Active",
  expired: "Expired",
  used_up: "Used up",
  revoked: "Revoked",
};

export function keyStatusLabel(status: KeyStatus): string {
  return KEY_STATUS_LABELS[status];
}

/** Why a key can or cannot be used right now. Revoked wins over expired, expired over used up. */
export function keyStatus(key: Pick<RoleKeyInfo, "revokedAt" | "expiresAt" | "uses" | "maxUses">, nowSec: number): KeyStatus {
  if (key.revokedAt !== null) return "revoked";
  if (key.expiresAt <= nowSec) return "expired";
  if (key.uses >= key.maxUses) return "used_up";
  return "active";
}

/** Only a live key can be revoked usefully; revoking is idempotent on the server, so this just hides a pointless button. */
export function canRevokeKey(status: KeyStatus): boolean {
  return status === "active";
}

export function keyUsage(key: Pick<RoleKeyInfo, "uses" | "maxUses">): string {
  return `${key.uses} of ${key.maxUses} ${key.maxUses === 1 ? "use" : "uses"}`;
}

export type JoinKeyCheck =
  | { readonly ok: true; readonly roleKey: string }
  | { readonly ok: false; readonly message: string };

/**
 * Checks a typed key before any request. A malformed key gets exactly the message the server's
 * `key_invalid` gets (the contract answers every malformed or unknown key that way), so the person
 * sees one thing either way. The normalised key is what is sent; the shared schema normalises again.
 */
export function checkJoinKey(input: string): JoinKeyCheck {
  if (!isRoleKeyFormat(input)) {
    return { ok: false, message: describeError(new ApiError("key_invalid", "invalid")).message };
  }
  return { ok: true, roleKey: normalizeRoleKey(input) };
}

export interface MintFormValues {
  readonly role: string;
  readonly label: string;
  readonly expiresInHours: string;
  readonly maxUses: string;
}

export type MintFormResult =
  | { readonly ok: true; readonly input: MintRoleKeyInput }
  | { readonly ok: false; readonly message: string };

const WHOLE_NUMBER = /^\d{1,6}$/;

/** The shared schema decides what a valid key request is; this turns the form's strings into its input. */
export function parseMintForm(values: MintFormValues): MintFormResult {
  if (!WHOLE_NUMBER.test(values.expiresInHours.trim()) || !WHOLE_NUMBER.test(values.maxUses.trim())) {
    return { ok: false, message: "Enter whole numbers for the expiry and the number of uses." };
  }
  const parsed = mintRoleKeySchema.safeParse({
    role: values.role,
    label: values.label,
    expiresInHours: Number(values.expiresInHours),
    maxUses: Number(values.maxUses),
  });
  if (!parsed.success) {
    return { ok: false, message: "Check the role, the expiry and the number of uses, then try again." };
  }
  return { ok: true, input: parsed.data };
}

// ---------- Names ----------

export type NameCheck = { readonly ok: true; readonly name: string } | { readonly ok: false; readonly message: string };

/** Organisation names: the shared schema trims and bounds them. */
export function checkOrgName(input: string): NameCheck {
  const parsed = createOrgSchema.safeParse({ name: input });
  return parsed.success
    ? { ok: true, name: parsed.data.name }
    : { ok: false, message: "Give the organisation a name (at least two characters)." };
}

/** Personal workspace titles: required, trimmed. The server applies its own bounds and answers `validation`. */
export function checkWorkspaceTitle(input: string): NameCheck {
  const name = input.trim();
  return name === "" ? { ok: false, message: "Give the workspace a name." } : { ok: true, name };
}
