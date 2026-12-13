import {
  aiGenerateSchema,
  aiKeysResponseSchema,
  aiSummarizeResponseSchema,
  aiSummarizeSchema,
  aiUsageResponseSchema,
  changeRoleResponseSchema,
  changeRoleSchema,
  createOrgResponseSchema,
  createOrgSchema,
  createPersonalWorkspaceResponseSchema,
  createPersonalWorkspaceSchema,
  HISTORY_PAGE_MAX,
  joinOrgResponseSchema,
  joinOrgSchema,
  MAX_UPLOAD_BYTES,
  meResponseSchema,
  membersResponseSchema,
  mintRoleKeyResponseSchema,
  mintRoleKeySchema,
  nameVersionResponseSchema,
  nameVersionSchema,
  personalWorkspacesResponseSchema,
  publicWorkspaceResponseSchema,
  putAiKeySchema,
  restoreResponseSchema,
  roleKeysResponseSchema,
  snapshotsResponseSchema,
  testAiKeyResponseSchema,
  transferAdminResponseSchema,
  transferAdminSchema,
  uploadResponseSchema,
  type AiGenerateInput,
  type Snapshot,
} from "@ether/shared";
import type { TestAiKeyRequest } from "../contracts";
import { createApiClient, type ApiClientOptions, type Parser } from "../api";
import { ApiError, isAbortError } from "../errors";
import { parseSseStream } from "./sse";
import type { EtherApi } from "./types";

export type HttpApiOptions = ApiClientOptions;

const enc = encodeURIComponent;

/** History is fetched a page at a time and stitched together; this bounds the requests for one list. */
export const MAX_HISTORY_PAGES = 5;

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
        body: validated(joinOrgSchema, { roleKey }),
      });
    },

    async listMembers(orgId, signal) {
      const r = await json(membersResponseSchema, { method: "GET", path: `/api/orgs/${enc(orgId)}/members`, signal });
      return r.members;
    },

    async changeRole(orgId, userId, change) {
      const r = await json(changeRoleResponseSchema, {
        method: "PATCH",
        path: `/api/orgs/${enc(orgId)}/members/${enc(userId)}/role`,
        body: validated(changeRoleSchema, change),
      });
      return r.member;
    },

    async removeMember(orgId, userId) {
      await send({ method: "DELETE", path: `/api/orgs/${enc(orgId)}/members/${enc(userId)}` });
    },

    async transferAdmin(orgId, toUserId) {
      const r = await json(transferAdminResponseSchema, {
        method: "POST",
        path: `/api/orgs/${enc(orgId)}/admin/transfer`,
        body: validated(transferAdminSchema, { toUserId }),
      });
      return r.adminUserId;
    },

    async listRoleKeys(orgId, signal) {
      const r = await json(roleKeysResponseSchema, { method: "GET", path: `/api/orgs/${enc(orgId)}/keys`, signal });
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

    getPublicWorkspace(orgId, signal) {
      return json(publicWorkspaceResponseSchema, { method: "GET", path: `/api/orgs/${enc(orgId)}/public-workspace`, signal });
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

    async probeWorkspace(workspaceId, signal) {
      try {
        // The same guard as the socket upgrade (workspace read access); limit=1 keeps it cheap.
        await send({ method: "GET", path: `/api/workspaces/${enc(workspaceId)}/history?limit=1`, signal });
        return "ok";
      } catch (err) {
        if (err instanceof ApiError) {
          if (err.code === "unauthenticated") return "unauthenticated";
          if (err.code === "forbidden" || err.code === "not_found") return "forbidden";
        }
        if (isAbortError(err)) throw err;
        return "unknown";
      }
    },

    async listSnapshots(workspaceId, signal) {
      // Newest first, a page at a time (`before` = the previous page's nextCursor). The panel filters and
      // searches the whole list, so fetch it all, up to MAX_HISTORY_PAGES pages.
      const snapshots: Snapshot[] = [];
      let before: string | undefined;
      for (let page = 0; page < MAX_HISTORY_PAGES; page++) {
        const query = new URLSearchParams({ limit: String(HISTORY_PAGE_MAX) });
        if (before !== undefined) query.set("before", before);
        const r = await json(snapshotsResponseSchema, {
          method: "GET",
          path: `/api/workspaces/${enc(workspaceId)}/history?${query.toString()}`,
          signal,
        });
        snapshots.push(...r.snapshots);
        // A cursor that does not move would loop forever.
        if (r.nextCursor === null || r.nextCursor === before) break;
        before = r.nextCursor;
      }
      return snapshots;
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

    async deleteAiKey(orgId) {
      await send({ method: "DELETE", path: `/api/orgs/${enc(orgId)}/ai-keys` });
    },

    testAiKey(orgId, request: TestAiKeyRequest) {
      return json(testAiKeyResponseSchema, {
        method: "POST",
        path: `/api/orgs/${enc(orgId)}/ai-keys/test`,
        body: request,
      });
    },

    async uploadToPublicWorkspace(orgId, file) {
      if (file.size > MAX_UPLOAD_BYTES) {
        throw new ApiError("payload_too_large", "That file is too large to upload.");
      }
      if (file.size === 0) throw new ApiError("validation", "That file is empty.");
      const form = new FormData();
      form.append("file", file, file.name);
      const r = await json(uploadResponseSchema, {
        method: "POST",
        path: `/api/orgs/${enc(orgId)}/public-workspace/uploads`,
        form,
      });
      return r.upload;
    },
  };
}
