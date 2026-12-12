import {
  aiGenerateSchema,
  changeRoleResponseSchema,
  changeRoleSchema,
  chatMessagesResponseSchema,
  chatsResponseSchema,
  createChatResponseSchema,
  createChatSchema,
  createOrgResponseSchema,
  createOrgSchema,
  createPersonalWorkspaceResponseSchema,
  createPersonalWorkspaceSchema,
  filesResponseSchema,
  joinOrgResponseSchema,
  joinOrgSchema,
  membersResponseSchema,
  mintRoleKeyResponseSchema,
  mintRoleKeySchema,
  personalWorkspacesResponseSchema,
  publicWorkspaceResponseSchema,
  roleKeysResponseSchema,
  sendChatMessageSchema,
  transferAdminSchema,

  aiKeysResponseSchema,
  aiSummarizeResponseSchema,
  aiSummarizeSchema,
  aiUsageResponseSchema,
  MAX_UPLOAD_BYTES,
  meResponseSchema,
  nameVersionResponseSchema,
  nameVersionSchema,
  putAiKeySchema,
  restoreResponseSchema,
  snapshotsResponseSchema,
  testAiKeyResponseSchema,
  uploadResponseSchema,
  type AiGenerateInput,
} from "@ether/shared";
import type { TestAiKeyRequest } from "../contracts";
import { createApiClient, type ApiClientOptions, type Parser } from "../api";
import { ApiError } from "../errors";
import { parseSseStream } from "./sse";
import type { EtherApi } from "./types";

export type HttpApiOptions = ApiClientOptions;

const enc = encodeURIComponent;

function validated<T>(parser: Parser<T>, value: unknown): T {
  const r = parser.safeParse(value);
  if (!r.success) throw new ApiError("validation", "Invalid request", { status: 400, cause: r.error });
  return r.data;
}

export function createHttpApi(options: HttpApiOptions = {}): EtherApi {
  const { send, json } = createApiClient(options);

  return {
    getMe(signal) {
      return json(meResponseSchema, { method: "GET", path: "/api/me", signal });
    },

    async listSnapshots(workspaceId, signal) {
      const r = await json(snapshotsResponseSchema, {
        method: "GET",
        path: `/api/workspaces/${enc(workspaceId)}/history`,
        signal,
      });
      return r.snapshots;
    },

    async createSnapshot(workspaceId, title) {
      const r = await json(nameVersionResponseSchema, {
        method: "POST",
        path: `/api/workspaces/${enc(workspaceId)}/history`,
        body: validated(nameVersionSchema, { title }),
      });
      return r.snapshot;
    },

    restoreSnapshot(workspaceId, snapshotId) {
      return json(restoreResponseSchema, {
        method: "POST",
        path: `/api/workspaces/${enc(workspaceId)}/history/${enc(snapshotId)}/restore`,
      });
    },

    summarizeSnapshot(workspaceId, snapshotId) {
      return json(aiSummarizeResponseSchema, {
        method: "POST",
        path: "/api/ai/summarize",
        body: validated(aiSummarizeSchema, { workspaceId, snapshotId }),
      });
    },

    async *generate(input: AiGenerateInput, signal?: AbortSignal) {
      const res = await send({
        method: "POST",
        path: "/api/ai/generate",
        body: validated(aiGenerateSchema, input),
        signal,
        accept: "text/event-stream",
      });
      if (!res.body) throw new ApiError("internal", "Empty response stream", { status: res.status });
      yield* parseSseStream(res.body);
    },

    getAiUsage(signal) {
      return json(aiUsageResponseSchema, { method: "GET", path: "/api/ai/usage", signal });
    },

    async listAiKeys(orgId) {
      const r = await json(aiKeysResponseSchema, { method: "GET", path: `/api/orgs/${enc(orgId)}/ai-keys` });
      return r.keys;
    },

    async putAiKey(orgId, apiKey) {
      await send({
        method: "PUT",
        path: `/api/orgs/${enc(orgId)}/ai-keys`,
        body: validated(putAiKeySchema, { provider: "gemini", apiKey }),
      });
    },

    testAiKey(orgId, request: TestAiKeyRequest) {
      return json(testAiKeyResponseSchema, {
        method: "POST",
        path: `/api/orgs/${enc(orgId)}/ai-keys/test`,
        body: request,
      });
    },

    async uploadToPublicWorkspace(orgId, file, visibility = "private") {
      if (file.size > MAX_UPLOAD_BYTES) {
        throw new ApiError("payload_too_large", "That file is too large to upload.");
      }
      const form = new FormData();
      form.append("file", file, file.name);
      form.append("visibility", visibility);
      const r = await json(uploadResponseSchema, {
        method: "POST",
        path: `/api/orgs/${enc(orgId)}/public-workspace/uploads`,
        form,
      });
      return r.upload;
    },
    async logout() {
      await send({ method: "POST", path: "/api/auth/logout" });
    },

    async createOrg(name) {
      const r = await json(createOrgResponseSchema, {
        method: "POST",
        path: "/api/orgs",
        body: validated(createOrgSchema, { name }),
      });
      return r.org;
    },

    joinOrg(roleKey) {
      return json(joinOrgResponseSchema, {
        method: "POST",
        path: "/api/orgs/join",
        body: { roleKey },
      });
    },

    async listMembers(orgId) {
      const r = await json(membersResponseSchema, { method: "GET", path: `/api/orgs/${enc(orgId)}/members` });
      return r.members;
    },

    async changeRole(orgId, userId, role, aiKeyDelegated) {
      const r = await json(changeRoleResponseSchema, {
        method: "PATCH",
        path: `/api/orgs/${enc(orgId)}/members/${enc(userId)}/role`,
        body: validated(changeRoleSchema, { role, ...(aiKeyDelegated === undefined ? {} : { aiKeyDelegated }) }),
      });
      return r.member;
    },

    async removeMember(orgId, userId) {
      await send({ method: "DELETE", path: `/api/orgs/${enc(orgId)}/members/${enc(userId)}` });
    },

    async transferAdmin(orgId, toUserId) {
      await send({
        method: "POST",
        path: `/api/orgs/${enc(orgId)}/admin/transfer`,
        body: validated(transferAdminSchema, { toUserId }),
      });
    },

    async listRoleKeys(orgId) {
      const r = await json(roleKeysResponseSchema, { method: "GET", path: `/api/orgs/${enc(orgId)}/keys` });
      return r.keys;
    },

    mintRoleKey(orgId, input) {
      return json(mintRoleKeyResponseSchema, {
        method: "POST",
        path: `/api/orgs/${enc(orgId)}/keys`,
        body: validated(mintRoleKeySchema, input),
      });
    },

    async revokeRoleKey(orgId, keyId) {
      await send({ method: "DELETE", path: `/api/orgs/${enc(orgId)}/keys/${enc(keyId)}` });
    },

    async listPersonalWorkspaces(signal) {
      const r = await json(personalWorkspacesResponseSchema, { method: "GET", path: "/api/personal/workspaces", signal });
      return r.workspaces;
    },

    async createPersonalWorkspace(title) {
      const r = await json(createPersonalWorkspaceResponseSchema, {
        method: "POST",
        path: "/api/personal/workspaces",
        body: validated(createPersonalWorkspaceSchema, { title }),
      });
      return r.workspace;
    },

    async getPublicWorkspace(orgId, signal) {
      const r = await json(publicWorkspaceResponseSchema, {
        method: "GET",
        path: `/api/orgs/${enc(orgId)}/public-workspace`,
        signal,
      });
      return r.workspace;
    },

    async listChats(signal) {
      const r = await json(chatsResponseSchema, { method: "GET", path: "/api/chats", signal });
      return r.chats;
    },

    async createChat(title) {
      const r = await json(createChatResponseSchema, {
        method: "POST",
        path: "/api/chats",
        body: validated(createChatSchema, title === undefined ? {} : { title }),
      });
      return r.chat;
    },

    getChat(chatId, signal) {
      return json(chatMessagesResponseSchema, { method: "GET", path: `/api/chats/${enc(chatId)}/messages`, signal });
    },

    async deleteChat(chatId) {
      await send({ method: "DELETE", path: `/api/chats/${enc(chatId)}` });
    },

    async *sendChatMessage(chatId, input, signal) {
      const res = await send({
        method: "POST",
        path: `/api/chats/${enc(chatId)}/messages`,
        body: validated(sendChatMessageSchema, input),
        signal,
        accept: "text/event-stream",
      });
      if (!res.body) throw new ApiError("internal", "Empty response stream", { status: res.status });
      yield* parseSseStream(res.body);
    },

    async listFiles(signal) {
      const r = await json(filesResponseSchema, { method: "GET", path: "/api/files", signal });
      return r.files;
    },

    fileDownloadUrl(uploadId) {
      return `${options.baseUrl ?? ""}/api/files/${enc(uploadId)}/download`;
    },
  };
}
