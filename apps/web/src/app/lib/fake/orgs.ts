import {
  ROLE_KEY_ALPHABET,
  canChangeRole,
  canRemoveMember,
  canTransferAdmin,
  can,
  type AssignableRole,
  type Member,
  type MeResponse,
  type MintRoleKeyInput,
  type MintRoleKeyResponse,
  type Org,
  type Role,
  type RoleKeyInfo,
  type Workspace,
  isRoleKeyFormat,
  normalizeRoleKey,
} from "@ether/shared";
import type { AccessProbe } from "../collab/types";
import { ApiError } from "../errors";
import { MOCK_ME } from "./seed";
import { sleep } from "./util";

/**
 * The in-memory organisation directory behind mock mode: memberships, members, role keys and
 * workspaces, enforcing the same rules as the server (shared `can()` and the member-management
 * invariants), so the UI's error states can be tried without a backend.
 *
 * Keys that join an organisation in mock mode (anything else answers key_invalid):
 *   ETH-MEMB-ER00-0000-0000-0000  joins "Design Guild" as a member
 *   ETH-VWER-0000-0000-0000-0000  joins "Design Guild" as a viewer
 *   ETH-EXPR-0000-0000-0000-0000  key_expired
 *   ETH-EXHS-0000-0000-0000-0000  key_exhausted
 *   ETH-AMEM-0000-0000-0000-0000  already_member (of "Ether Demo")
 * Plaintext keys minted here are not kept: the mock cannot be joined with them.
 */
export const MOCK_JOIN_KEYS = {
  member: "ETH-MEMB-ER00-0000-0000-0000",
  viewer: "ETH-VWER-0000-0000-0000-0000",
  expired: "ETH-EXPR-0000-0000-0000-0000",
  exhausted: "ETH-EXHS-0000-0000-0000-0000",
  alreadyMember: "ETH-AMEM-0000-0000-0000-0000",
} as const;

export interface MockDirectoryOptions {
  readonly now: () => number;
  readonly delayMs: number;
  /** The demo user's role in "Ether Demo" (default admin). */
  readonly role?: Role | undefined;
}

export interface MockDirectory {
  getMe(): MeResponse;
  createOrg(name: string): Promise<Org>;
  joinOrg(roleKey: string): Promise<{ org: Org; role: Role }>;
  listMembers(orgId: string): Promise<Member[]>;
  changeRole(orgId: string, userId: string, change: { role: AssignableRole; aiKeyDelegated?: boolean }): Promise<Member>;
  removeMember(orgId: string, userId: string): Promise<void>;
  transferAdmin(orgId: string, toUserId: string): Promise<string>;
  listRoleKeys(orgId: string): Promise<RoleKeyInfo[]>;
  mintRoleKey(orgId: string, input: MintRoleKeyInput): Promise<MintRoleKeyResponse>;
  revokeRoleKey(orgId: string, keyId: string): Promise<void>;
  getPublicWorkspace(orgId: string): Promise<{ workspace: Workspace; role: Role }>;
  listPersonalWorkspaces(): Promise<Workspace[]>;
  createPersonalWorkspace(title: string): Promise<Workspace>;
  probeWorkspace(workspaceId: string): AccessProbe;
}

interface OrgState {
  org: Org;
  members: Member[];
  keys: RoleKeyInfo[];
}

const DAY = 86400;
const demoUser = MOCK_ME.user;

function member(userId: string, name: string, role: Role, joinedAt: number, aiKeyDelegated?: boolean): Member {
  return {
    userId,
    name,
    email: `${name.split(" ")[0]?.toLowerCase() ?? "user"}@example.com`,
    picture: null,
    role,
    joinedAt,
    ...(aiKeyDelegated === undefined ? {} : { aiKeyDelegated }),
  };
}

function randomKey(): string {
  const bytes = new Uint8Array(20);
  globalThis.crypto.getRandomValues(bytes);
  const chars = Array.from(bytes, (b) => ROLE_KEY_ALPHABET.charAt(b % ROLE_KEY_ALPHABET.length));
  const groups = [0, 4, 8, 12, 16].map((i) => chars.slice(i, i + 4).join(""));
  return `ETH-${groups.join("-")}`;
}

export function createMockDirectory(options: MockDirectoryOptions): MockDirectory {
  const { now, delayMs } = options;
  const demoRole: Role = options.role ?? "admin";
  let nextId = 1;
  const id = (prefix: string): string => `${prefix}-${nextId++}`;

  const t0 = now();
  const orgs = new Map<string, OrgState>();
  orgs.set("org-demo", {
    org: { id: "org-demo", name: "Ether Demo", createdAt: t0 - 90 * DAY, publicWorkspaceId: "ws-public-demo" },
    members: [
      member(demoUser.id, demoUser.name, demoRole, t0 - 90 * DAY, demoRole === "executive" ? false : undefined),
      // There is always exactly one admin: someone else when the demo user is not one.
      member("user-ananya", "Ananya Rao", demoRole === "admin" ? "executive" : "admin", t0 - 80 * DAY, demoRole === "admin" ? false : undefined),
      member("user-arjun", "Arjun Mehta", "executive", t0 - 60 * DAY, true),
      member("user-meera", "Meera Iyer", "member", t0 - 30 * DAY),
      member("user-dev", "Dev Patel", "viewer", t0 - 3 * DAY),
    ],
    keys: [
      { id: "key-1", role: "member", label: "Design interns", expiresAt: t0 + 5 * DAY, maxUses: 5, uses: 2, revokedAt: null, createdAt: t0 - 2 * DAY },
      { id: "key-2", role: "viewer", label: "Client review", expiresAt: t0 + 20 * DAY, maxUses: 1, uses: 0, revokedAt: null, createdAt: t0 - DAY },
      { id: "key-3", role: "member", label: "Q3 hires", expiresAt: t0 - 10 * DAY, maxUses: 3, uses: 3, revokedAt: null, createdAt: t0 - 40 * DAY },
      { id: "key-4", role: "viewer", label: "Old contractor", expiresAt: t0 + 10 * DAY, maxUses: 1, uses: 0, revokedAt: t0 - 5 * DAY, createdAt: t0 - 30 * DAY },
    ],
  });

  const personal: Workspace[] = [
    personalWorkspace("ws-personal-1", "Meeting notes", t0 - 3 * DAY),
    personalWorkspace("ws-personal-2", "Reading list", t0 - 9 * DAY),
  ];

  function personalWorkspace(wsId: string, title: string, at: number): Workspace {
    return { id: wsId, scope: "personal", orgId: null, ownerUserId: demoUser.id, kind: "draft", title, createdAt: at, updatedAt: at };
  }

  const joined = new Set<string>(["org-demo"]);
  const orgOf = (orgId: string): OrgState => {
    const state = orgs.get(orgId);
    // 404 for non-members, by design: no hint that the organisation exists.
    if (!state || !joined.has(orgId)) throw new ApiError("not_found", "Not found.");
    return state;
  };
  const roleIn = (state: OrgState): Role => state.members.find((m) => m.userId === demoUser.id)?.role ?? "viewer";
  const requireAction = (state: OrgState, action: Parameters<typeof can>[1]): void => {
    if (!can(roleIn(state), action)) throw new ApiError("forbidden", "You don't have permission to do that.");
  };
  const publish = (state: OrgState): Org => state.org;

  function guild(): OrgState {
    let state = orgs.get("org-guild");
    if (!state) {
      state = {
        org: { id: "org-guild", name: "Design Guild", createdAt: t0 - 200 * DAY, publicWorkspaceId: "ws-public-guild" },
        members: [member("user-ananya", "Ananya Rao", "admin", t0 - 200 * DAY)],
        keys: [],
      };
      orgs.set("org-guild", state);
    }
    return state;
  }

  return {
    getMe() {
      const memberships = [...joined].flatMap((orgId) => {
        const state = orgs.get(orgId);
        const me = state?.members.find((m) => m.userId === demoUser.id);
        if (!state || !me) return [];
        return [
          {
            orgId,
            orgName: state.org.name,
            role: me.role,
            publicWorkspaceId: state.org.publicWorkspaceId,
            aiKeyDelegated: me.role === "executive" && me.aiKeyDelegated === true,
          },
        ];
      });
      return { user: demoUser, memberships };
    },

    async createOrg(name) {
      await sleep(delayMs);
      if (name.includes("[fail]")) throw new ApiError("internal", "Something went wrong creating the organisation.");
      const orgId = id("org");
      const state: OrgState = {
        org: { id: orgId, name: name.trim(), createdAt: now(), publicWorkspaceId: id("ws-public") },
        members: [member(demoUser.id, demoUser.name, "admin", now())],
        keys: [],
      };
      orgs.set(orgId, state);
      joined.add(orgId);
      return publish(state);
    },

    async joinOrg(roleKey) {
      await sleep(delayMs);
      const key = normalizeRoleKey(roleKey);
      if (!isRoleKeyFormat(key)) throw new ApiError("key_invalid", "That key isn't valid.");
      if (key === MOCK_JOIN_KEYS.expired) throw new ApiError("key_expired", "That key has expired.");
      if (key === MOCK_JOIN_KEYS.exhausted) throw new ApiError("key_exhausted", "That key has no uses left.");
      if (key === MOCK_JOIN_KEYS.alreadyMember) throw new ApiError("already_member", "You are already a member of this organisation.");
      const role: Role | null = key === MOCK_JOIN_KEYS.member ? "member" : key === MOCK_JOIN_KEYS.viewer ? "viewer" : null;
      if (role === null) throw new ApiError("key_invalid", "That key isn't valid.");
      const state = guild();
      if (joined.has(state.org.id)) throw new ApiError("already_member", "You are already a member of this organisation.");
      state.members.push(member(demoUser.id, demoUser.name, role, now()));
      joined.add(state.org.id);
      return { org: publish(state), role };
    },

    async listMembers(orgId) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      requireAction(state, "members.list");
      return state.members.map((m) => ({ ...m }));
    },

    async changeRole(orgId, userId, change) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      requireAction(state, "role.change");
      const target = state.members.find((m) => m.userId === userId);
      if (!target) throw new ApiError("not_found", "Not found.");
      if (target.role === "admin") throw new ApiError("last_admin", "The Admin can't be changed. Transfer the role first.");
      if (!canChangeRole(roleIn(state), target.role, change.role)) throw new ApiError("forbidden", "You don't have permission to do that.");
      target.role = change.role;
      if (change.role === "executive") target.aiKeyDelegated = change.aiKeyDelegated ?? target.aiKeyDelegated ?? false;
      else delete target.aiKeyDelegated;
      return { ...target };
    },

    async removeMember(orgId, userId) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      requireAction(state, "member.remove");
      const target = state.members.find((m) => m.userId === userId);
      if (!target) throw new ApiError("not_found", "Not found.");
      if (!canRemoveMember(roleIn(state), target.role)) throw new ApiError("last_admin", "The Admin can't be removed. Transfer the role first.");
      state.members = state.members.filter((m) => m.userId !== userId);
    },

    async transferAdmin(orgId, toUserId) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      requireAction(state, "admin.transfer");
      const target = state.members.find((m) => m.userId === toUserId);
      if (!target) throw new ApiError("not_found", "Not found.");
      if (!canTransferAdmin(roleIn(state), target.role)) {
        throw new ApiError("invalid_transfer_target", "Admin can only be handed to an Executive.");
      }
      const self = state.members.find((m) => m.userId === demoUser.id);
      if (self) {
        self.role = "executive";
        self.aiKeyDelegated = false;
      }
      target.role = "admin";
      delete target.aiKeyDelegated;
      return target.userId;
    },

    async listRoleKeys(orgId) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      requireAction(state, "key.list");
      return state.keys.map((k) => ({ ...k }));
    },

    async mintRoleKey(orgId, input) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      requireAction(state, "key.mint");
      const role = input.role ?? "member";
      const info: RoleKeyInfo = {
        id: id("key"),
        role,
        label: (input.label ?? "").trim(),
        expiresAt: now() + (input.expiresInHours ?? 24 * 7) * 3600,
        maxUses: input.maxUses ?? 1,
        uses: 0,
        revokedAt: null,
        createdAt: now(),
      };
      state.keys.unshift(info);
      const { uses: _uses, revokedAt: _revokedAt, ...rest } = info;
      return { ...rest, key: randomKey() };
    },

    async revokeRoleKey(orgId, keyId) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      requireAction(state, "key.revoke");
      const key = state.keys.find((k) => k.id === keyId);
      if (!key) throw new ApiError("not_found", "Not found.");
      key.revokedAt ??= now(); // revoking twice is fine
    },

    async getPublicWorkspace(orgId) {
      await sleep(delayMs);
      const state = orgOf(orgId);
      return {
        role: roleIn(state),
        workspace: {
          id: state.org.publicWorkspaceId,
          scope: "organisation",
          orgId,
          ownerUserId: null,
          kind: "canvas",
          title: "Public Workspace",
          createdAt: state.org.createdAt,
          updatedAt: now(),
        },
      };
    },

    async listPersonalWorkspaces() {
      await sleep(delayMs);
      return [...personal].sort((a, b) => b.updatedAt - a.updatedAt);
    },

    async createPersonalWorkspace(title) {
      await sleep(delayMs);
      const workspace = personalWorkspace(id("ws-personal"), title.trim() || "Untitled", now());
      personal.unshift(workspace);
      return workspace;
    },

    probeWorkspace(workspaceId) {
      const orgWorkspace = [...joined].some((orgId) => orgs.get(orgId)?.org.publicWorkspaceId === workspaceId);
      return orgWorkspace || personal.some((w) => w.id === workspaceId) ? "ok" : "forbidden";
    },
  };
}
