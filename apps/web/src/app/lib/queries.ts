import type {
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
  Workspace,
} from "@ether/shared";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type MutationOptions,
  type QueryClient,
  type UseMutationResult,
  type UseQueryResult,
} from "@tanstack/react-query";
import { useApi } from "./client/context";
import type { EtherApi } from "./client/types";
import type { ApiError } from "./errors";

/** Every query key in the app, built here and nowhere else. */
export const queryKeys = {
  me: () => ["me"] as const,
  history: (workspaceId: string) => ["history", workspaceId] as const,
  aiUsage: () => ["ai", "usage"] as const,
  aiKeys: (orgId: string) => ["ai", "keys", orgId] as const,
  members: (orgId: string) => ["org", orgId, "members"] as const,
  roleKeys: (orgId: string) => ["org", orgId, "role-keys"] as const,
  publicWorkspace: (orgId: string) => ["org", orgId, "public-workspace"] as const,
  personalWorkspaces: () => ["personal", "workspaces"] as const,
};

/** GET /api/me: who is signed in and their memberships. A 401 redirects to /login (see api.ts). */
export function useMe(): UseQueryResult<MeResponse, ApiError> {
  const api = useApi();
  return useQuery<MeResponse, ApiError>({
    queryKey: queryKeys.me(),
    queryFn: ({ signal }) => api.getMe(signal),
    staleTime: 60_000,
  });
}

/** GET /api/workspaces/:id/history. Pass `enabled: false` when the role may not list history. */
export function useSnapshots(workspaceId: string, options: { enabled?: boolean } = {}): UseQueryResult<Snapshot[], ApiError> {
  const api = useApi();
  return useQuery<Snapshot[], ApiError>({
    queryKey: queryKeys.history(workspaceId),
    queryFn: ({ signal }) => api.listSnapshots(workspaceId, signal),
    enabled: options.enabled ?? true,
  });
}

/** Mutation options are built outside the hooks so the invalidation rules can be tested without React. */
export function restoreSnapshotOptions(
  api: EtherApi,
  client: QueryClient,
  workspaceId: string,
): MutationOptions<RestoreResponse, ApiError, string> {
  return {
    mutationFn: (snapshotId) => api.restoreSnapshot(workspaceId, snapshotId),
    // The server applies the restore (every client receives it as a Yjs update); the client only refreshes the list.
    // Settled, not success: a failed restore may still have taken the safety snapshot.
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.history(workspaceId) }),
  };
}

export function createSnapshotOptions(
  api: EtherApi,
  client: QueryClient,
  workspaceId: string,
): MutationOptions<Snapshot, ApiError, string> {
  return {
    mutationFn: (title) => api.createSnapshot(workspaceId, title),
    onSuccess: (snapshot) => {
      client.setQueryData<Snapshot[]>(queryKeys.history(workspaceId), (list) => (list ? [snapshot, ...list] : [snapshot]));
      return client.invalidateQueries({ queryKey: queryKeys.history(workspaceId) });
    },
  };
}

/** POST .../history/:snapshotId/restore. The server snapshots the live document first, so the list always changes. */
export function useRestoreSnapshot(workspaceId: string): UseMutationResult<RestoreResponse, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<RestoreResponse, ApiError, string>(restoreSnapshotOptions(api, client, workspaceId));
}

/** POST .../history: names the current document as a version. */
export function useCreateSnapshot(workspaceId: string): UseMutationResult<Snapshot, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<Snapshot, ApiError, string>(createSnapshotOptions(api, client, workspaceId));
}

// ---------- Access ----------

/**
 * Refetches /api/me and resolves when it has settled, whatever the answer. The collab transport awaits
 * this on a role-change close (4409) before it reconnects, so the new connection and the UI agree on
 * the role. A failure is not thrown: the reconnect proceeds and the socket's own close code (or the
 * handshake probe) says if access is really gone. A 401 still sends the browser to /login (see api.ts).
 */
export function refreshAccess(client: QueryClient): Promise<void> {
  return client.refetchQueries({ queryKey: queryKeys.me(), type: "all" });
}

// ---------- Organisations ----------

export function useMembers(orgId: string, options: { enabled?: boolean } = {}): UseQueryResult<Member[], ApiError> {
  const api = useApi();
  return useQuery<Member[], ApiError>({
    queryKey: queryKeys.members(orgId),
    queryFn: ({ signal }) => api.listMembers(orgId, signal),
    enabled: options.enabled ?? true,
  });
}

/** Key metadata only. The plaintext of a key exists once, in the result of minting it. */
export function useRoleKeys(orgId: string, options: { enabled?: boolean } = {}): UseQueryResult<RoleKeyInfo[], ApiError> {
  const api = useApi();
  return useQuery<RoleKeyInfo[], ApiError>({
    queryKey: queryKeys.roleKeys(orgId),
    queryFn: ({ signal }) => api.listRoleKeys(orgId, signal),
    enabled: options.enabled ?? true,
  });
}

export function usePublicWorkspace(
  orgId: string,
  options: { enabled?: boolean } = {},
): UseQueryResult<{ readonly workspace: Workspace; readonly role: Role }, ApiError> {
  const api = useApi();
  return useQuery({
    queryKey: queryKeys.publicWorkspace(orgId),
    queryFn: ({ signal }) => api.getPublicWorkspace(orgId, signal),
    enabled: options.enabled ?? true,
    // 404 is "no access" (by design); asking again will not change the answer.
    retry: false,
  });
}

export function usePersonalWorkspaces(): UseQueryResult<Workspace[], ApiError> {
  const api = useApi();
  return useQuery<Workspace[], ApiError>({
    queryKey: queryKeys.personalWorkspaces(),
    queryFn: ({ signal }) => api.listPersonalWorkspaces(signal),
  });
}

export function createOrgOptions(api: EtherApi, client: QueryClient): MutationOptions<Org, ApiError, string> {
  return {
    mutationFn: (name) => api.createOrg(name),
    // Memberships live in /api/me.
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.me() }),
  };
}

export function joinOrgOptions(
  api: EtherApi,
  client: QueryClient,
): MutationOptions<{ readonly org: Org; readonly role: Role }, ApiError, string> {
  return {
    mutationFn: (roleKey) => api.joinOrg(roleKey),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.me() }),
  };
}

export interface ChangeRoleVariables {
  readonly userId: string;
  readonly role: AssignableRole;
  readonly aiKeyDelegated?: boolean;
}

export function changeRoleOptions(
  api: EtherApi,
  client: QueryClient,
  orgId: string,
): MutationOptions<Member, ApiError, ChangeRoleVariables> {
  return {
    mutationFn: ({ userId, ...change }) => api.changeRole(orgId, userId, change),
    // Settled: a refused change (409/422) means the list on screen was stale.
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.members(orgId) }),
  };
}

export function removeMemberOptions(api: EtherApi, client: QueryClient, orgId: string): MutationOptions<void, ApiError, string> {
  return {
    mutationFn: (userId) => api.removeMember(orgId, userId),
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.members(orgId) }),
  };
}

export function transferAdminOptions(api: EtherApi, client: QueryClient, orgId: string): MutationOptions<string, ApiError, string> {
  return {
    mutationFn: (toUserId) => api.transferAdmin(orgId, toUserId),
    onSuccess: async () => {
      // The caller is an Executive now: they may no longer read keys, and /api/me carries the role.
      client.removeQueries({ queryKey: queryKeys.roleKeys(orgId) });
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.me() }),
        client.invalidateQueries({ queryKey: queryKeys.members(orgId) }),
      ]);
    },
  };
}

/**
 * Minting returns the key's plaintext once. It must live only in the component that shows it: this
 * mutation is dropped from the mutation cache the moment nothing observes it (`gcTime: 0`), and
 * onSuccess touches only the (plaintext-free) list. The caller copies `data` into its own state and
 * calls `reset()`.
 */
export function mintRoleKeyOptions(
  api: EtherApi,
  client: QueryClient,
  orgId: string,
): MutationOptions<MintRoleKeyResponse, ApiError, MintRoleKeyInput> {
  return {
    mutationFn: (input) => api.mintRoleKey(orgId, input),
    gcTime: 0,
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.roleKeys(orgId) }),
  };
}

export function revokeRoleKeyOptions(api: EtherApi, client: QueryClient, orgId: string): MutationOptions<void, ApiError, string> {
  return {
    mutationFn: (keyId) => api.revokeRoleKey(orgId, keyId),
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.roleKeys(orgId) }),
  };
}

export function createPersonalWorkspaceOptions(api: EtherApi, client: QueryClient): MutationOptions<Workspace, ApiError, string> {
  return {
    mutationFn: (title) => api.createPersonalWorkspace(title),
    onSuccess: () => client.invalidateQueries({ queryKey: queryKeys.personalWorkspaces() }),
  };
}

export function deleteAiKeyOptions(api: EtherApi, client: QueryClient, orgId: string): MutationOptions<void, ApiError, void> {
  return {
    mutationFn: () => api.deleteAiKey(orgId),
    onSettled: async () => {
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.aiKeys(orgId) }),
        client.invalidateQueries({ queryKey: queryKeys.aiUsage() }),
      ]);
    },
  };
}

export function useCreateOrg(): UseMutationResult<Org, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<Org, ApiError, string>(createOrgOptions(api, client));
}

export function useJoinOrg(): UseMutationResult<{ readonly org: Org; readonly role: Role }, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation(joinOrgOptions(api, client));
}

export function useChangeRole(orgId: string): UseMutationResult<Member, ApiError, ChangeRoleVariables> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<Member, ApiError, ChangeRoleVariables>(changeRoleOptions(api, client, orgId));
}

export function useRemoveMember(orgId: string): UseMutationResult<void, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<void, ApiError, string>(removeMemberOptions(api, client, orgId));
}

export function useTransferAdmin(orgId: string): UseMutationResult<string, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<string, ApiError, string>(transferAdminOptions(api, client, orgId));
}

export function useMintRoleKey(orgId: string): UseMutationResult<MintRoleKeyResponse, ApiError, MintRoleKeyInput> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<MintRoleKeyResponse, ApiError, MintRoleKeyInput>(mintRoleKeyOptions(api, client, orgId));
}

export function useRevokeRoleKey(orgId: string): UseMutationResult<void, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<void, ApiError, string>(revokeRoleKeyOptions(api, client, orgId));
}

export function useCreatePersonalWorkspace(): UseMutationResult<Workspace, ApiError, string> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<Workspace, ApiError, string>(createPersonalWorkspaceOptions(api, client));
}

export function useDeleteAiKey(orgId: string): UseMutationResult<void, ApiError, void> {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<void, ApiError, void>(deleteAiKeyOptions(api, client, orgId));
}
