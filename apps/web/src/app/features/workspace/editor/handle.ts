import type { AiAgent } from "@ether/shared";
import type { DocNode } from "../../../lib/contracts";

/** One finished AI generation, ready to become a block in the document. */
export interface AiInsertion {
  /** Output of lib/markdown (the allowlist converter). Re-checked against the allowlist and the schema on insert. */
  readonly blocks: readonly DocNode[];
  /** Display name shown in the block's label. */
  readonly requestedBy: string;
  /** The named agent route that served the request. */
  readonly route: AiAgent;
  /** Unix seconds. */
  readonly createdAt: number;
}

/** What the rest of the workspace may do to the editor, without importing TipTap. */
export interface EditorHandle {
  getSelectionText(): string;
  getDocumentText(): string;
  /**
   * Appends the AI output as one new attributed block after the top-level block holding the cursor, in a
   * single transaction. It only ever inserts: existing content is never replaced or edited.
   * False if nothing was inserted (read-only editor, or the output could not be placed).
   */
  insertAiBlock(insertion: AiInsertion): boolean;
  focus(): void;
}

export interface EditorViewState {
  readonly empty: boolean;
  readonly focused: boolean;
}
