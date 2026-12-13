import type { Snapshot } from "@ether/shared";
import { formatRelativeTime } from "../../lib/format";
import { can, type AuthzContext, type Role } from "../../lib/permissions";

export type HistoryTab = "all" | "recent" | "summarized";

export const HISTORY_TABS: readonly { readonly value: HistoryTab; readonly label: string }[] = [
  { value: "all", label: "All" },
  { value: "recent", label: "Recent" },
  { value: "summarized", label: "Summarized" },
];

/** "Recent" is the last 24 hours, newest first. */
export const RECENT_WINDOW_SEC = 24 * 3600;

export interface HistoryCapabilities {
  readonly canList: boolean;
  readonly canRestore: boolean;
  readonly canNameVersion: boolean;
  readonly canSummarize: boolean;
}

/** Everything the panel gates on, asked of the shared permission table (fails closed for a null role). */
export function historyCapabilities(role: Role | null, ctx: AuthzContext = {}): HistoryCapabilities {
  return {
    canList: can(role, "history.list", ctx),
    canRestore: can(role, "restore", ctx),
    canNameVersion: can(role, "name-version", ctx),
    canSummarize: can(role, "ai.summarize", ctx),
  };
}

const KIND_LABEL: Record<Snapshot["kind"], string> = {
  auto: "Auto-saved",
  named: "Saved",
  pre_restore: "Before restore",
};

export function snapshotTitle(snapshot: Snapshot): string {
  const title = snapshot.title?.trim();
  if (title) return title;
  return snapshot.kind === "pre_restore" ? "Before restore" : "Untitled version";
}

/** "Summarized • 2m ago" — the prototype's meta line, extended for the other summary states. */
export function snapshotMeta(snapshot: Snapshot, nowSec: number): string {
  const age = formatRelativeTime(nowSec, snapshot.created_at);
  switch (snapshot.summary_status) {
    case "done":
      return `Summarized • ${age}`;
    case "pending":
      return `Summarizing • ${age}`;
    default:
      return `${KIND_LABEL[snapshot.kind]} • ${age}`;
  }
}

export interface HistoryFilter {
  readonly tab: HistoryTab;
  readonly query: string;
  readonly nowSec: number;
}

export function matchesQuery(snapshot: Snapshot, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") return true;
  return snapshotTitle(snapshot).toLowerCase().includes(q) || (snapshot.summary ?? "").toLowerCase().includes(q);
}

export function matchesTab(snapshot: Snapshot, tab: HistoryTab, nowSec: number): boolean {
  switch (tab) {
    case "all":
      return true;
    case "recent":
      return nowSec - snapshot.created_at < RECENT_WINDOW_SEC;
    case "summarized":
      return snapshot.summary_status === "done";
  }
}

/** Tab and search applied, newest first (search is the shell's topbar input). Does not mutate its input. */
export function filterSnapshots(snapshots: readonly Snapshot[], filter: HistoryFilter): Snapshot[] {
  return snapshots
    .filter((s) => matchesTab(s, filter.tab, filter.nowSec) && matchesQuery(s, filter.query))
    .sort((a, b) => b.created_at - a.created_at);
}

export const NAME_HINT = "Enter a name of 1 to 80 characters.";

/** Toast copy (text only). */
export const restoredMessage = (snapshot: Snapshot): string => `Restored "${snapshotTitle(snapshot)}"`;
/** The restore toast: the server saved the document as it was just before, and it is listed as "Before restore". */
export const restoredWithSafetyMessage = (snapshot: Snapshot): string =>
  `${restoredMessage(snapshot)}. Your previous version was saved as "Before restore".`;
export const savedMessage = (snapshot: Snapshot): string => `Saved version "${snapshotTitle(snapshot)}"`;

/** What the detail area says when there is no summary text to show. */
export function summaryPlaceholder(snapshot: Snapshot): string {
  switch (snapshot.summary_status) {
    case "pending":
      return "Summarizing this version…";
    case "failed":
      return "The summary couldn't be generated.";
    default:
      return "No summary yet.";
  }
}
