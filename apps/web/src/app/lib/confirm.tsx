import * as AlertDialog from "@radix-ui/react-alert-dialog";
import { describeError, errorText } from "./errors";
import { useDialogContainer } from "./runtime";
import ui from "./ui.module.css";

export interface ConfirmDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly title: string;
  readonly description: string;
  readonly confirmLabel: string;
  readonly pendingLabel: string;
  readonly pending: boolean;
  /** The last failure, shown inside the dialog so it stays open for a retry. */
  readonly error?: unknown;
  readonly onConfirm: () => void;
}

/**
 * A yes/no question for something that cannot be undone, on a Radix AlertDialog (focus starts on Cancel,
 * Escape cancels). While the request runs it cannot be dismissed, so a close never orphans it.
 */
export function ConfirmDialog(props: ConfirmDialogProps) {
  const { open, onOpenChange, title, description, confirmLabel, pendingLabel, pending, error, onConfirm } = props;
  const container = useDialogContainer();
  return (
    <AlertDialog.Root open={open} onOpenChange={(next) => !pending && onOpenChange(next)}>
      <AlertDialog.Portal container={container ?? null}>
        <AlertDialog.Overlay className={container ? ui["modalBackdrop"] : `${ui["modalBackdrop"]} ${ui["modalFixed"]}`}>
          <AlertDialog.Content className={ui["settingsCard"]}>
            <AlertDialog.Title className={ui["settingsCardTitle"]}>{title}</AlertDialog.Title>
            <AlertDialog.Description className={ui["settingsCardSubtitle"]}>{description}</AlertDialog.Description>
            {error !== undefined && error !== null && (
              <p className={ui["fieldError"]} role="alert">
                {errorText(describeError(error))}
              </p>
            )}
            <div className={ui["settingsCardActions"]}>
              <AlertDialog.Cancel asChild>
                <button type="button" className={ui["btnCancel"]} disabled={pending}>
                  Cancel
                </button>
              </AlertDialog.Cancel>
              <AlertDialog.Action asChild>
                <button
                  type="button"
                  className={ui["btnSave"]}
                  disabled={pending}
                  // Not closed by Radix on click: the dialog closes when the request succeeds.
                  onClick={(event) => {
                    event.preventDefault();
                    onConfirm();
                  }}
                >
                  {pending ? pendingLabel : confirmLabel}
                </button>
              </AlertDialog.Action>
            </div>
          </AlertDialog.Content>
        </AlertDialog.Overlay>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
