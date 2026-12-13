import type { RestoreResponse, Snapshot } from "@ether/shared";
import { useState } from "react";
import { describeError } from "../../lib/errors";
import ui from "../../lib/ui.module.css";
import { useAiConsent } from "../ai/AiProvider";
import { useSummarize } from "./hooks";
import { snapshotMeta, snapshotTitle, summaryPlaceholder } from "./model";
import { RestoreConfirm } from "./RestoreConfirm";
import styles from "./history.module.css";

export interface HistoryDetailProps {
  readonly workspaceId: string;
  readonly snapshot: Snapshot;
  readonly nowSec: number;
  readonly canRestore: boolean;
  readonly canSummarize: boolean;
  readonly onRestored: (result: RestoreResponse) => void;
}

/**
 * The selected version's summary. It is read-only context: choosing a version never loads it into the
 * editor (there is no content endpoint, and the editor only ever changes through Yjs). The summary is
 * a React text node, so AI text can't inject markup.
 */
export function HistoryDetail({ workspaceId, snapshot, nowSec, canRestore, canSummarize, onRestored }: HistoryDetailProps) {
  const summarize = useSummarize(workspaceId);
  const { requestConsent } = useAiConsent();
  const [error, setError] = useState<string | null>(null);

  const summary = snapshot.summary?.trim() ?? "";
  const summarizing = snapshot.summary_status === "pending" || summarize.isPending;
  const canGenerate = canSummarize && summary === "" && !summarizing;

  const onSummarize = async (): Promise<void> => {
    setError(null);
    if (!(await requestConsent())) return;
    summarize.mutate(snapshot.id, { onError: (err) => setError(describeError(err).message) });
  };

  return (
    <section className={styles["detail"]} aria-labelledby="history-detail-title">
      <h3 id="history-detail-title" className={styles["detailTitle"]}>
        {snapshotTitle(snapshot)}
      </h3>
      <p className={styles["detailMeta"]}>{snapshotMeta(snapshot, nowSec)}</p>

      <p className={styles["detailSummary"]} aria-live="polite">
        {summary !== "" ? summary : summaryPlaceholder(summarizing ? { ...snapshot, summary_status: "pending" } : snapshot)}
      </p>

      {error !== null && (
        <p className={ui["fieldError"]} role="alert">
          {error}
        </p>
      )}

      <div className={styles["detailActions"]}>
        {canGenerate && (
          <button type="button" className={ui["btnTest"]} onClick={() => void onSummarize()}>
            Summarize this version
          </button>
        )}
        {canRestore ? (
          <RestoreConfirm workspaceId={workspaceId} snapshot={snapshot} onRestored={onRestored} />
        ) : (
          <p className={ui["fieldNote"]}>Your role can&apos;t restore versions.</p>
        )}
      </div>
    </section>
  );
}
