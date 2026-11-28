import * as AlertDialog from "@radix-ui/react-alert-dialog";
import type { Snapshot } from "@ether/shared";
import { useRef, useState } from "react";
import { useDialogContainer } from "../../lib/runtime";
import ui from "../../lib/ui.module.css";
import { useRestoreFlow } from "./hooks";
import { snapshotTitle } from "./model";
import { MutationError } from "./MutationError";
import styles from "./history.module.css";

export interface RestoreConfirmProps {
  readonly workspaceId: string;
  readonly snapshot: Snapshot;
  /** Called after a successful restore, once the dialog has closed: move focus back to the list. */
  readonly onRestored: () => void;
}

/**
 * Restore button + Radix AlertDialog. The client never touches the document: it asks the server, which
 * takes a safety snapshot, applies the version and broadcasts it to every client as a normal Yjs update.
 */
export function RestoreConfirm({ workspaceId, snapshot, onRestored }: RestoreConfirmProps) {
  const container = useDialogContainer();
  const [open, setOpen] = useState(false);
  const restoredRef = useRef(false);
  const flow = useRestoreFlow(workspaceId, onRestored);
  const title = snapshotTitle(snapshot);

  const onOpenChange = (next: boolean): void => {
    if (flow.pending) return; // a request is in flight; don't let Escape orphan it
    if (next) {
      restoredRef.current = false;
      flow.reset();
    }
    setOpen(next);
  };

  const confirm = async (): Promise<void> => {
    const ok = await flow.run(snapshot);
    if (ok) {
      restoredRef.current = true;
      setOpen(false);
    }
  };

  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Trigger asChild>
        <button type="button" className={`${ui["btnOutline"]} ${styles["restoreButton"]}`} data-history-action="restore">
          Restore this version
        </button>
      </AlertDialog.Trigger>
      <AlertDialog.Portal container={container ?? null}>
        <AlertDialog.Overlay className={ui["modalBackdrop"]}>
          <AlertDialog.Content
            className={`${ui["settingsCard"]} ${styles["confirm"]}`}
            onCloseAutoFocus={(event) => {
              // After a successful restore the trigger's context has changed; the list is where the user continues.
              if (restoredRef.current) {
                event.preventDefault();
                onRestored();
              }
            }}
          >
            <AlertDialog.Title className={ui["settingsCardTitle"]}>Restore &ldquo;{title}&rdquo;?</AlertDialog.Title>
            <AlertDialog.Description className={ui["settingsCardSubtitle"]}>
              A safety snapshot is taken first, so you can come back to the current document. Everyone in this
              workspace will see the restored version.
            </AlertDialog.Description>
            <MutationError error={flow.error} />
            <div className={ui["settingsCardActions"]}>
              <AlertDialog.Cancel asChild>
                <button type="button" className={ui["btnCancel"]} disabled={flow.pending}>
                  Cancel
                </button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <button
                  type="button"
                  className={ui["btnSave"]}
                  disabled={flow.pending}
                  onClick={(event) => {
                    event.preventDefault(); // stay open until the server answers
                    void confirm();
                  }}
                >
                  {flow.pending ? "Restoring…" : "Restore"}
                </button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Overlay>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
