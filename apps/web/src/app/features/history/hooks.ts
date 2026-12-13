import { nameVersionSchema, type RestoreResponse, type Snapshot } from "@ether/shared";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";
import { useApi } from "../../lib/client/context";
import type { SummarizeResult } from "../../lib/client/types";
import type { ApiError } from "../../lib/errors";
import { queryKeys, useCreateSnapshot, useRestoreSnapshot, useSnapshots } from "../../lib/queries";
import { useNowSeconds } from "../../lib/use-now";
import { useToast } from "../../lib/use-toast";
import { filterSnapshots, HISTORY_TABS, NAME_HINT, restoredWithSafetyMessage, savedMessage, type HistoryTab } from "./model";

export function useSummarize(workspaceId: string) {
  const api = useApi();
  const client = useQueryClient();
  return useMutation<SummarizeResult, ApiError, string>({
    mutationFn: (snapshotId) => api.summarizeSnapshot(workspaceId, snapshotId),
    onSuccess: (result, snapshotId) => {
      client.setQueryData<Snapshot[]>(queryKeys.history(workspaceId), (list) =>
        list?.map((s) =>
          s.id === snapshotId ? { ...s, summary: result.summary, summary_status: result.summary_status } : s,
        ),
      );
      void client.invalidateQueries({ queryKey: queryKeys.aiUsage() });
    },
  });
}

// ---------------------------------------------------------------------------------------------
// Panel hooks. Components stay markup; state and side effects live here.
// ---------------------------------------------------------------------------------------------

export const isHistoryTab = (value: string): value is HistoryTab => HISTORY_TABS.some((t) => t.value === value);

/** Tab, selection and the filtered list. Selecting only changes local state: it never touches the editor. */
export function useHistoryView(workspaceId: string, opts: { enabled: boolean; query: string }) {
  const snapshots = useSnapshots(workspaceId, { enabled: opts.enabled });
  const nowSec = useNowSeconds();
  const [tab, setTab] = useState<HistoryTab>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const all = useMemo(() => snapshots.data ?? [], [snapshots.data]);
  const visible = useMemo(
    () => filterSnapshots(all, { tab, query: opts.query, nowSec }),
    [all, tab, opts.query, nowSec],
  );
  const selected = selectedId === null ? null : (all.find((s) => s.id === selectedId) ?? null);

  return { snapshots, all, visible, selected, tab, setTab, selectedId, setSelectedId, nowSec };
}

/**
 * Restore: server-side only. On success the list is refreshed by the mutation (so the safety snapshot taken
 * before the restore is in it), then a toast says so. The restored document itself arrives over the socket.
 */
export function useRestoreFlow(workspaceId: string) {
  const restore = useRestoreSnapshot(workspaceId);
  const toast = useToast();
  const { push } = toast;

  const run = useCallback(
    async (snapshot: Snapshot): Promise<RestoreResponse | null> => {
      try {
        const result = await restore.mutateAsync(snapshot.id);
        push(restoredWithSafetyMessage(snapshot));
        return result;
      } catch {
        return null; // `restore.error` carries it; the dialog shows it
      }
    },
    [restore, push],
  );

  return { run, pending: restore.isPending, error: restore.error, reset: restore.reset };
}

/** Create a named version from the current document. Validates with the shared schema before any request. */
export function useCreateVersionFlow(workspaceId: string) {
  const create = useCreateSnapshot(workspaceId);
  const { push } = useToast();

  const run = useCallback(
    async (rawTitle: string): Promise<{ ok: true } | { ok: false; message: string | null }> => {
      const parsed = nameVersionSchema.safeParse({ title: rawTitle });
      if (!parsed.success) return { ok: false, message: NAME_HINT };
      try {
        const snapshot = await create.mutateAsync(parsed.data.title);
        push(savedMessage(snapshot));
        return { ok: true };
      } catch {
        return { ok: false, message: null }; // `create.error` carries it
      }
    },
    [create, push],
  );

  return { run, pending: create.isPending, error: create.error, reset: create.reset };
}
