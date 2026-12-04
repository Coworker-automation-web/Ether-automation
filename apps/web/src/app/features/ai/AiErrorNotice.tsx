import type { ErrorDescription } from "../../lib/errors";
import { formatResetTime } from "../../lib/format";
import styles from "./ai.module.css";

export interface AiErrorNoticeProps {
  readonly error: ErrorDescription;
  readonly onDismiss: () => void;
  /** The org settings route. Passed only when the caller may add an organisation key; shown for ai_limit_reached. */
  readonly addKeyHref?: string | undefined;
}

/** Designed failure state for generation: what happened, when it resets, and the one useful next step. */
export function AiErrorNotice({ error, onDismiss, addKeyHref }: AiErrorNoticeProps) {
  const reset = error.resetAt === undefined ? null : formatResetTime(error.resetAt);
  return (
    <div className={styles["alert"]} role="alert">
      <div className={styles["alertMessage"]}>
        <span className={styles["alertStrong"]}>{error.message}</span>
        {reset !== null && <span> It resets at {reset}.</span>}
      </div>
      {error.suggestAddKey && addKeyHref !== undefined && (
        <a className={styles["alertAction"]} href={addKeyHref}>
          Add your own key
        </a>
      )}
      <button type="button" className={styles["alertAction"]} onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}
