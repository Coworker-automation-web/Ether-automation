import * as Tabs from "@radix-ui/react-tabs";
import type { RestoreResponse } from "@ether/shared";
import { useCallback, useEffect, useRef } from "react";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Skeleton } from "../../components/Skeleton";
import { ChevronRightIcon, FileIcon, ListIcon } from "../../lib/icons";
import { describeError } from "../../lib/errors";
import type { AuthzContext, Role } from "../../lib/permissions";
import { useToast } from "../../lib/use-toast";
import { UsageBadge } from "../ai/UsageBadge";
import { CreateVersionDialog } from "./CreateVersionDialog";
import { HistoryDetail } from "./HistoryDetail";
import { isHistoryTab, useHistoryView } from "./hooks";
import { HISTORY_TABS, historyCapabilities, snapshotMeta, snapshotTitle } from "./model";
import { MutationError } from "./MutationError";
import styles from "./history.module.css";

export interface HistoryPanelProps {
  readonly workspaceId: string;
  /** The caller's role in this workspace's org (null: personal workspace or non-member). */
  readonly role: Role | null;
  /** Scope/ownership for the shared permission table (see authzContext in features/workspace/access). */
  readonly authz?: AuthzContext;
  /** The shell topbar's search text. */
  readonly query?: string;
  readonly onClearQuery?: () => void;
}

/**
 * Headless version history: semantic markup with CSS-Module class hooks (and data-* hooks for state).
 * Structure: header (title, usage, save) / tabs / list or state / detail / "view all".
 */
export function HistoryPanel({ workspaceId, role, authz = {}, query = "", onClearQuery }: HistoryPanelProps) {
  const caps = historyCapabilities(role, authz);
  const view = useHistoryView(workspaceId, { enabled: caps.canList, query });
  const toast = useToast();
  const listRef = useRef<HTMLDivElement | null>(null);

  /** Back to the list: the selected version if it is shown, else the first item. */
  const focusList = useCallback((): void => {
    const root = listRef.current;
    if (root === null) return;
    const target =
      root.querySelector<HTMLButtonElement>('button[aria-current="true"]') ?? root.querySelector<HTMLButtonElement>("button");
    (target ?? root).focus();
  }, []);

  /**
   * After a restore the server has saved the document as it was ("Before restore"). Show that version, selected,
   * so the person can see it is there and can undo the restore, and put focus on the list.
   */
  const focusAfterRestore = useRef(false);
  const onRestored = useCallback(
    (result: RestoreResponse): void => {
      focusAfterRestore.current = true;
      view.setTab("all");
      view.setSelectedId(result.preRestoreSnapshotId);
    },
    [view.setTab, view.setSelectedId],
  );
  const selectedAfterRestore = view.selected?.id ?? null;
  useEffect(() => {
    if (!focusAfterRestore.current) return;
    focusAfterRestore.current = false;
    focusList();
  }, [selectedAfterRestore, focusList]);

  const viewAll = (): void => {
    view.setTab("all");
    onClearQuery?.();
    toast.push(`Showing all ${view.all.length} workspace history records`);
  };

  const trimmedQuery = query.trim();

  const renderBody = () => {
    if (!caps.canList) {
      return <EmptyState heading="No access" text="You don't have access to this workspace's history." icon="shield-check" />;
    }
    if (view.snapshots.isPending) return <Skeleton lines={4} label="Loading history" />;
    if (view.snapshots.isError) {
      const described = describeError(view.snapshots.error);
      return described.kind === "daily-limit" ? (
        <MutationError error={view.snapshots.error} />
      ) : (
        <ErrorState
          heading="Couldn't load history"
          text={described.message}
          onRetry={() => void view.snapshots.refetch()}
        />
      );
    }
    if (view.all.length === 0) {
      return <EmptyState heading="No versions yet" text="Versions are saved automatically as you write." icon="clock" />;
    }
    if (view.visible.length === 0) {
      return (
        <EmptyState
          heading="Nothing here"
          text={trimmedQuery === "" ? "No versions in this view yet." : `No versions match "${trimmedQuery}".`}
          icon="search"
        />
      );
    }
    return (
      <ul className={styles["historyList"]}>
        {view.visible.map((snapshot) => (
          <li key={snapshot.id}>
            <button
              type="button"
              className={
                snapshot.id === view.selectedId ? `${styles["historyItem"]} ${styles["selected"]}` : styles["historyItem"]
              }
              aria-current={snapshot.id === view.selectedId ? "true" : undefined}
              data-kind={snapshot.kind}
              data-summary-status={snapshot.summary_status}
              onClick={() => view.setSelectedId(snapshot.id)}
            >
              <span className={styles["historyItemIcon"]}>
                <FileIcon />
              </span>
              <span className={styles["historyItemContent"]}>
                <span className={styles["historyItemTitle"]}>{snapshotTitle(snapshot)}</span>
                <span className={styles["historyItemMeta"]}>{snapshotMeta(snapshot, view.nowSec)}</span>
              </span>
              <span className={styles["historyItemArrow"]}>
                <ChevronRightIcon />
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  };

  return (
    <aside className={styles["historyPanel"]} aria-label="Version history">
      <div className={styles["historyHeader"]}>
        <h2 className={styles["historyTitle"]}>Active History</h2>
        <UsageBadge kind="summaries" />
        {caps.canList && caps.canNameVersion && <CreateVersionDialog workspaceId={workspaceId} />}
      </div>

      <Tabs.Root
        value={view.tab}
        onValueChange={(value) => {
          if (isHistoryTab(value)) view.setTab(value);
        }}
      >
        <Tabs.List className={styles["historyTabs"]} aria-label="Filter versions">
          {HISTORY_TABS.map((t) => (
            <Tabs.Trigger key={t.value} value={t.value} className={styles["historyTab"]}>
              {t.label}
            </Tabs.Trigger>
          ))}
        </Tabs.List>

        <Tabs.Content value={view.tab} className={styles["historyTabPanel"]}>
          <div ref={listRef} tabIndex={-1} className={styles["historyListRegion"]}>
            {renderBody()}
          </div>
        </Tabs.Content>
      </Tabs.Root>

      {view.selected !== null && (
        <HistoryDetail
          key={view.selected.id}
          workspaceId={workspaceId}
          snapshot={view.selected}
          nowSec={view.nowSec}
          canRestore={caps.canRestore}
          canSummarize={caps.canSummarize}
          onRestored={onRestored}
        />
      )}

      {caps.canList && view.all.length > 0 && (
        <button type="button" className={styles["btnViewAll"]} onClick={viewAll}>
          <ListIcon />
          <span>View all history</span>
        </button>
      )}
    </aside>
  );
}
