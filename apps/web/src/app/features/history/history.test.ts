import { ROLES, type Role, type Snapshot } from "@ether/shared";
import { MutationObserver, QueryClient, QueryObserver } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { formatRelativeTime } from "../../lib/format";
import { createMockApi } from "../../lib/fake/api";
import { createSnapshotOptions, queryKeys, restoreSnapshotOptions } from "../../lib/queries";
import { createToastStore } from "../../lib/toast";
import { historyCapabilities, restoredMessage, restoredWithSafetyMessage, savedMessage, snapshotMeta, summaryPlaceholder } from "./model";

const NOW = 1_800_000_000;
const snap = (over: Partial<Snapshot> = {}): Snapshot => ({
  id: "s1",
  kind: "auto",
  title: "Doc",
  summary: null,
  summary_status: "none",
  bytes: 1,
  created_at: NOW - 120,
  ...over,
});

describe("relative time", () => {
  it("formats the age scale", () => {
    expect(formatRelativeTime(NOW, NOW - 10)).toBe("just now");
    expect(formatRelativeTime(NOW, NOW - 120)).toBe("2m ago");
    expect(formatRelativeTime(NOW, NOW - 3 * 3600)).toBe("3h ago");
    expect(formatRelativeTime(NOW, NOW - 2 * 86400)).toBe("2d ago");
  });

  it("feeds the item meta line", () => {
    expect(snapshotMeta(snap({ summary_status: "done" }), NOW)).toBe("Summarized • 2m ago");
    expect(snapshotMeta(snap({ summary_status: "done", created_at: NOW - 3 * 3600 }), NOW)).toBe("Summarized • 3h ago");
  });
});

describe("restore / name-version gating by role", () => {
  // Expected outcomes come from the shared permission table via can(); this pins the wiring, not a copy of the rules.
  it("fails closed without a role", () => {
    expect(historyCapabilities(null)).toEqual({
      canList: false,
      canRestore: false,
      canNameVersion: false,
      canSummarize: false,
    });
  });

  it("viewers can read history but not restore or name versions; every role that restores can also name", () => {
    expect(historyCapabilities("viewer")).toMatchObject({ canList: true, canRestore: false, canNameVersion: false });
    for (const role of ROLES as readonly Role[]) {
      const caps = historyCapabilities(role);
      expect(caps.canRestore).toBe(caps.canNameVersion);
    }
    expect(ROLES.some((r) => historyCapabilities(r).canRestore)).toBe(true);
  });

  it("personal workspaces gate on ownership, not role", () => {
    const ctx = { workspaceScope: "personal" as const };
    expect(historyCapabilities(null, { ...ctx, isOwner: true }).canRestore).toBe(true);
    expect(historyCapabilities(null, { ...ctx, isOwner: false }).canRestore).toBe(false);
  });
});

describe("toast copy", () => {
  it("is plain text", () => {
    expect(restoredMessage(snap({ title: "Plan" }))).toBe('Restored "Plan"');
    expect(restoredWithSafetyMessage(snap({ title: "Plan" }))).toBe(
      'Restored "Plan". Your previous version was saved as "Before restore".',
    );
    expect(savedMessage(snap({ title: "<b>x</b>" }))).toBe('Saved version "<b>x</b>"'); // rendered as a text node, never parsed
    const store = createToastStore();
    store.push(restoredMessage(snap()));
    expect(store.getSnapshot()).toHaveLength(1);
  });

  it("summary placeholders cover each status", () => {
    expect(summaryPlaceholder(snap({ summary_status: "pending" }))).toMatch(/Summarizing/);
    expect(summaryPlaceholder(snap({ summary_status: "failed" }))).toMatch(/couldn't/);
    expect(summaryPlaceholder(snap())).toBe("No summary yet.");
  });
});

describe("restore flow against the mock API", () => {
  const setup = () => {
    const api = createMockApi({ now: () => NOW, delayMs: 0 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = queryKeys.history("w1");
    return { api, client, key };
  };

  it("invalidates the history query and the refetch shows the safety snapshot", async () => {
    const { api, client, key } = setup();
    const observer = new QueryObserver(client, { queryKey: key, queryFn: () => api.listSnapshots("w1") });
    const unsubscribe = observer.subscribe(() => undefined);
    await client.fetchQuery({ queryKey: key, queryFn: () => api.listSnapshots("w1") });
    const before = client.getQueryData<Snapshot[]>(key) ?? [];
    const invalidate = vi.spyOn(client, "invalidateQueries");

    const mutation = new MutationObserver(client, restoreSnapshotOptions(api, client, "w1"));
    const result = await mutation.mutate(before[0]!.id);

    expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
    const after = client.getQueryData<Snapshot[]>(key) ?? [];
    expect(after).toHaveLength(before.length + 1);
    expect(after.find((s) => s.id === result.preRestoreSnapshotId)?.kind).toBe("pre_restore");
    unsubscribe();
  });

  it("still invalidates when the restore fails, and surfaces the error", async () => {
    const { api, client, key } = setup();
    await client.fetchQuery({ queryKey: key, queryFn: () => api.listSnapshots("w1") });
    const invalidate = vi.spyOn(client, "invalidateQueries");
    const mutation = new MutationObserver(client, restoreSnapshotOptions(api, client, "w1"));
    await expect(mutation.mutate("missing")).rejects.toMatchObject({ code: "not_found" });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: key });
  });

  it("creating a named version prepends it and invalidates; the daily limit keeps its code and reset time", async () => {
    const { api, client, key } = setup();
    await client.fetchQuery({ queryKey: key, queryFn: () => api.listSnapshots("w1") });
    const create = new MutationObserver(client, createSnapshotOptions(api, client, "w1"));
    const made = await create.mutate("First draft");
    expect(made).toMatchObject({ kind: "named", title: "First draft" });
    expect(client.getQueryData<Snapshot[]>(key)?.[0]?.id).toBe(made.id);

    const limited = new MutationObserver(client, createSnapshotOptions(api, client, "w1"));
    await expect(limited.mutate("x [daily]")).rejects.toMatchObject({ code: "daily_limit", resetAt: expect.any(Number) });
  });
});
