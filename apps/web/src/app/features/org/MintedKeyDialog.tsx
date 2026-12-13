import type { MintRoleKeyResponse } from "@ether/shared";
import { useState } from "react";
import { Modal } from "../../lib/modal";
import ui from "../../lib/ui.module.css";
import { roleLabel } from "./model";
import styles from "./org.module.css";

export interface MintedKeyDialogProps {
  /** The one-time result of minting. The parent holds it in state only, and sets it back to null on close. */
  readonly minted: MintRoleKeyResponse | null;
  readonly onClose: () => void;
}

type CopyState = "idle" | "copied" | "failed";

/**
 * Shows a new role key once. The plaintext is never stored, logged or listed: it lives in the parent's
 * state until this dialog closes, and the key list afterwards shows metadata only.
 */
export function MintedKeyDialog({ minted, onClose }: MintedKeyDialogProps) {
  const [copy, setCopy] = useState<CopyState>("idle");

  const copyKey = async (): Promise<void> => {
    if (minted === null) return;
    try {
      await navigator.clipboard.writeText(minted.key);
      setCopy("copied");
    } catch {
      setCopy("failed");
    }
  };

  return (
    <Modal
      open={minted !== null}
      onOpenChange={(open) => {
        if (!open) {
          setCopy("idle");
          onClose();
        }
      }}
      title="Role key created"
      description={
        minted === null
          ? ""
          : `Anyone with this key can join as ${roleLabel(minted.role)}, up to ${minted.maxUses} ${minted.maxUses === 1 ? "time" : "times"}.`
      }
    >
      {minted !== null && (
        <>
          <div className={styles["keyBox"]} data-testid="minted-key">
            {minted.key}
          </div>
          <p className={styles["warning"]}>Copy it now. It's shown only once and can't be retrieved later. If you lose it, revoke it and create another.</p>
          <p className={styles["status"]} role="status">
            {copy === "copied" && "Copied to your clipboard."}
            {copy === "failed" && "Couldn't copy automatically. Select the key above and copy it."}
          </p>
          <div className={ui["settingsCardActions"]}>
            <button type="button" className={ui["btnCancel"]} onClick={() => void copyKey()}>
              Copy key
            </button>
            <button type="button" className={ui["btnSave"]} onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
