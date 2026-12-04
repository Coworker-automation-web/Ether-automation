import styles from "./ai.module.css";
import { attributionLabel } from "./attribution";

export interface AiPreviewProps {
  /** Text streamed so far. */
  readonly text: string;
  /** Display name of whoever asked; shown the way the finished block will show it. */
  readonly requestedBy: string;
}

/**
 * Where a generation shows while it streams: next to the document, never in it. The model's text is a
 * React text node (so markup in it is just characters) and the document only receives it, once, when
 * the stream completes.
 */
export function AiPreview({ text, requestedBy }: AiPreviewProps) {
  return (
    // Not a live region: announcing every chunk would drown a screen reader. The Generate button announces start and finish.
    <section className={styles["preview"]} aria-label="Draft in progress" aria-busy="true" data-ai-preview="">
      <p className={styles["previewLabel"]}>{attributionLabel(requestedBy)} · drafting…</p>
      <p className={styles["previewText"]}>{text}</p>
    </section>
  );
}
