import type {
  AiAgent,
  AiGenerateInput,
  AiKeyInfo,
  AiUsageResponse,
  AssignableRole,
  Member,
  MeResponse,
  MintRoleKeyInput,
  MintRoleKeyResponse,
  Org,
  RestoreResponse,
  Role,
  RoleKeyInfo,
  Snapshot,
  SseEvent,
  Upload,
  Workspace,
} from "@ether/shared";
import type { AccessProbe } from "../collab/types";
import type { TestAiKeyRequest } from "../contracts";

export interface SummarizeResult {
  readonly summary: string;
  readonly summary_status: Snapshot["summary_status"];
}

export interface TestAiKeyResult {
  readonly ok: boolean;
  readonly message?: string | undefined;
}

/**
 * Everything the workspace, history and AI features need from the backend. One real implementation
 * (http.ts) and one typed in-memory backend (fake/api.ts, served over fetch by lib/mock.ts), selected by PUBLIC_API_MOCK=1.
 */
export interface EtherApi {
  getMe(signal?: AbortSignal): Promise<MeResponse>;
  /** POST /api/auth/logout. The server clears the session cookie; the caller leaves for /login. */
  logout(): Promise<void>;

  // ---- Organisations ----
  createOrg(name: string): Promise<Org>;
  /** The key is normalised (spaces, case) by the shared schema before it is sent. Failures: key_invalid, key_expired, key_exhausted, already_member. */
  joinOrg(roleKey: string): Promise<{ readonly org: Org; readonly role: Role }>;
  listMembers(orgId: string, signal?: AbortSignal): Promise<Member[]>;
  changeRole(orgId: string, userId: string, change: { readonly role: AssignableRole; readonly aiKeyDelegated?: boolean }): Promise<Member>;
  removeMember(orgId: string, userId: string): Promise<void>;
  /** Hands the Admin role to an Executive; the caller becomes an Executive. Resolves to the new admin's id. */
  transferAdmin(orgId: string, toUserId: string): Promise<string>;
  listRoleKeys(orgId: string, signal?: AbortSignal): Promise<RoleKeyInfo[]>;
  /** The plaintext `key` in the result exists only here: it is never listed again, so callers must not keep it. */
  mintRoleKey(orgId: string, input: MintRoleKeyInput): Promise<MintRoleKeyResponse>;
  revokeRoleKey(orgId: string, keyId: string): Promise<void>;

  // ---- Workspaces ----
  /** The organisation's Public Workspace and the caller's role in it. 404 means no access (by design). */
  getPublicWorkspace(orgId: string, signal?: AbortSignal): Promise<{ readonly workspace: Workspace; readonly role: Role }>;
  listPersonalWorkspaces(signal?: AbortSignal): Promise<Workspace[]>;
  createPersonalWorkspace(title: string): Promise<Workspace>;
  /**
   * Asks the same guard the socket upgrade uses (workspace read access) what it would say. The browser
   * hides the HTTP status of a refused WebSocket upgrade, so the collab transport calls this to tell a
   * lost session or lost access from a flaky network. Never throws for an HTTP answer.
   */
  probeWorkspace(workspaceId: string, signal?: AbortSignal): Promise<AccessProbe>;

  listSnapshots(workspaceId: string, signal?: AbortSignal): Promise<Snapshot[]>;
  /** Names the current document as a version (POST /history, action `name-version`). */
  createSnapshot(workspaceId: string, title: string): Promise<Snapshot>;
  restoreSnapshot(workspaceId: string, snapshotId: string): Promise<RestoreResponse>;
  summarizeSnapshot(workspaceId: string, snapshotId: string): Promise<SummarizeResult>;

  /**
   * Streams `text` events then exactly one terminal `done` or `error`. Failures before the stream
   * starts (non-2xx) reject with ApiError; failures after it arrive as an `error` event.
   */
  generate(input: AiGenerateInput, signal?: AbortSignal): AsyncIterable<SseEvent>;
  getAiUsage(signal?: AbortSignal): Promise<AiUsageResponse>;

  listAiKeys(orgId: string): Promise<AiKeyInfo[]>;
  putAiKey(orgId: string, apiKey: string): Promise<void>;
  deleteAiKey(orgId: string): Promise<void>;
  testAiKey(orgId: string, request: TestAiKeyRequest): Promise<TestAiKeyResult>;

  uploadToPublicWorkspace(orgId: string, file: File): Promise<Upload>;
}

export type { AiAgent };
