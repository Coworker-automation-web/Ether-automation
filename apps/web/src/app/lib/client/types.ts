import type {
  AiAgent,
  Chat,
  ChatMessage,
  FileItem,
  MintRoleKeyInput,
  Member,
  Org,
  Role,
  RoleKeyInfo,
  MintRoleKeyResponse,
  SendChatMessageInput,
  Workspace,
  AiGenerateInput,
  AiKeyInfo,
  AiUsageResponse,
  MeResponse,
  RestoreResponse,
  Snapshot,
  SseEvent,
  Upload,
} from "@ether/shared";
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
  testAiKey(orgId: string, request: TestAiKeyRequest): Promise<TestAiKeyResult>;

  /** Uploads to the organisation's Public Workspace. `private` is visible only to the uploader. */
  uploadToPublicWorkspace(orgId: string, file: File, visibility?: "private" | "published"): Promise<Upload>;

  logout(): Promise<void>;

  createOrg(name: string): Promise<Org>;
  joinOrg(roleKey: string): Promise<{ org: Org; role: Role }>;
  listMembers(orgId: string): Promise<Member[]>;
  changeRole(orgId: string, userId: string, role: Exclude<Role, "admin">, aiKeyDelegated?: boolean): Promise<Member>;
  removeMember(orgId: string, userId: string): Promise<void>;
  transferAdmin(orgId: string, toUserId: string): Promise<void>;
  listRoleKeys(orgId: string): Promise<RoleKeyInfo[]>;
  mintRoleKey(orgId: string, input: MintRoleKeyInput): Promise<MintRoleKeyResponse>;
  revokeRoleKey(orgId: string, keyId: string): Promise<void>;

  listPersonalWorkspaces(signal?: AbortSignal): Promise<Workspace[]>;
  createPersonalWorkspace(title: string): Promise<Workspace>;
  getPublicWorkspace(orgId: string, signal?: AbortSignal): Promise<Workspace>;

  listChats(signal?: AbortSignal): Promise<Chat[]>;
  createChat(title?: string): Promise<Chat>;
  getChat(chatId: string, signal?: AbortSignal): Promise<{ chat: Chat; messages: ChatMessage[] }>;
  deleteChat(chatId: string): Promise<void>;
  /** Streams like `generate`: text events, then one terminal done or error. */
  sendChatMessage(chatId: string, input: SendChatMessageInput, signal?: AbortSignal): AsyncIterable<SseEvent>;

  listFiles(signal?: AbortSignal): Promise<FileItem[]>;
  /** Same-origin download URL (the server sends it as an attachment). */
  fileDownloadUrl(uploadId: string): string;
}

export type { AiAgent };
