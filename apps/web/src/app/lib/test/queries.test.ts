import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { createHttpApi } from "../client/http";
import { ApiError } from "../errors";
import { createMockFetch } from "../mock";
import {
  changeRoleOptions,
  createOrgOptions,
  createPersonalWorkspaceOptions,
  deleteAiKeyOptions,
  joinOrgOptions,
  mintRoleKeyOptions,
  queryKeys,
  refreshAccess,
  removeMemberOptions,
  revokeRoleKeyOptions,
  transferAdminOptions,
} from "../queries";
import { MOCK_JOIN_KEYS } from "../fake/orgs";

const NOW = 1_800_000_000;

function setup(role?: "admin" | "executive" | "member" | "viewer") {
  const fetchImpl = createMockFetch({ now: () => NOW, delayMs: 0, streamDelayMs: 0, ...(role ? { role } : {}) });
  const api = createHttpApi({ fetchImpl, onUnauthorized: vi.fn() });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return { api, client };
}

const ORG = "org-demo";

async function run<T, V>(client: QueryClient, options: ConstructorParameters<typeof MutationObserver<T, ApiError, V>>[1], vars: V): Promise<T> {
  return new MutationObserver<T, ApiError, V>(client, options).mutate(vars);
}

describe("refreshAccess", () => {
  it("refetches /api/me even when the cached answer is fresh, and resolves when it has settled", async () => {
    const { api, client } = setup();
    let calls = 0;
    await client.fetchQuery({ queryKey: queryKeys.me(), queryFn: () => (calls++, api.getMe()), staleTime: 60_000 });
    expect(calls).toBe(1);
    await refreshAccess(client);
    expect(calls).toBe(2);
  });

  it("does the same for a query the page is showing", async () => {
    const { api, client } = setup();
    let calls = 0;
    const queryFn = () => (calls++, api.getMe());
    const unsubscribe = new QueryObserver(client, { queryKey: queryKeys.me(), queryFn, staleTime: 60_000 }).subscribe(() => undefined);
    await vi.waitFor(() => expect(client.getQueryData(queryKeys.me())).toBeDefined());
    await refreshAccess(client);
    expect(calls).toBe(2);
    unsubscribe();
  });

  it("resolves, not rejects, when the refetch fails: the transport reconnects either way", async () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    let fail = false;
    const queryFn = (): Promise<string> => (fail ? Promise.reject(new ApiError("internal", "boom", { status: 500 })) : Promise.resolve("ok"));
    const unsubscribe = new QueryObserver(client, { queryKey: queryKeys.me(), queryFn }).subscribe(() => undefined);
    await vi.waitFor(() => expect(client.getQueryData(queryKeys.me())).toBe("ok"));
    fail = true;
    await expect(refreshAccess(client)).resolves.toBeUndefined();
    unsubscribe();
  });
});

describe("organisation mutations keep the caches honest", () => {
  it("creating or joining an organisation refetches /api/me (memberships live there)", async () => {
    const { api, client } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await run(client, createOrgOptions(api, client), "Acme Labs");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.me() });
    invalidate.mockClear();
    await run(client, joinOrgOptions(api, client), MOCK_JOIN_KEYS.member);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.me() });
  });

  it("a role change, a removal and a revoke refresh their list even when the server refuses", async () => {
    const { api, client } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await expect(run(client, changeRoleOptions(api, client, ORG), { userId: "nobody", role: "member" })).rejects.toBeInstanceOf(ApiError);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.members(ORG) });
    invalidate.mockClear();
    await expect(run(client, removeMemberOptions(api, client, ORG), "nobody")).rejects.toBeInstanceOf(ApiError);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.members(ORG) });
    invalidate.mockClear();
    await expect(run(client, revokeRoleKeyOptions(api, client, ORG), "missing-key")).rejects.toBeInstanceOf(ApiError);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.roleKeys(ORG) });
  });

  it("handing over Admin drops the cached keys (the caller may no longer read them) and refetches me and members", async () => {
    const { api, client } = setup();
    client.setQueryData(queryKeys.roleKeys(ORG), []);
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const members = await api.listMembers(ORG);
    const executive = members.find((m) => m.role === "executive");
    expect(executive).toBeDefined();
    await run(client, transferAdminOptions(api, client, ORG), executive?.userId ?? "");
    expect(client.getQueryData(queryKeys.roleKeys(ORG))).toBeUndefined();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.me() });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.members(ORG) });
  });

  it("creating a personal workspace refreshes the list; removing the AI key refreshes keys and usage", async () => {
    const { api, client } = setup();
    const invalidate = vi.spyOn(client, "invalidateQueries");
    await run(client, createPersonalWorkspaceOptions(api, client), "Scratch");
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.personalWorkspaces() });
    invalidate.mockClear();
    await run(client, deleteAiKeyOptions(api, client, ORG), undefined);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.aiKeys(ORG) });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: queryKeys.aiUsage() });
  });
});

describe("a minted key's plaintext", () => {
  it("is returned to the caller and never reaches a cache", async () => {
    const { api, client } = setup();
    const options = mintRoleKeyOptions(api, client, ORG);
    expect(options.gcTime).toBe(0);

    const observer = new MutationObserver(client, options);
    const minted = await observer.mutate({ role: "member", label: "Interns" });
    expect(minted.key).toMatch(/^ETH-/);

    // The list is refetched and carries metadata only.
    const list = await client.fetchQuery({ queryKey: queryKeys.roleKeys(ORG), queryFn: () => api.listRoleKeys(ORG) });
    expect(list.some((k) => k.label === "Interns")).toBe(true);
    const everyQuery = JSON.stringify(client.getQueryCache().getAll().map((q) => q.state.data));
    expect(everyQuery).not.toContain(minted.key);

    // Once the component lets go of the mutation, it leaves the mutation cache too.
    observer.reset();
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(client.getMutationCache().getAll()).toHaveLength(0);
  });
});
