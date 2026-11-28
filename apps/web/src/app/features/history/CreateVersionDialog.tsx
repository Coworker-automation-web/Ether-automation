import { useState, type SyntheticEvent } from "react";
import { PlusIcon } from "../../lib/icons";
import { Modal } from "../../lib/modal";
import ui from "../../lib/ui.module.css";
import { useCreateVersionFlow } from "./hooks";
import { MutationError } from "./MutationError";
import styles from "./history.module.css";

/** "Save version" button + small Radix Dialog with a name input (POST /api/workspaces/:id/history). */
export function CreateVersionDialog({ workspaceId }: { readonly workspaceId: string }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [hint, setHint] = useState<string | null>(null);
  const flow = useCreateVersionFlow(workspaceId);

  const onOpenChange = (next: boolean): void => {
    if (flow.pending) return;
    if (next) {
      setName("");
      setHint(null);
      flow.reset();
    }
    setOpen(next);
  };

  const onSubmit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    setHint(null);
    const result = await flow.run(name);
    if (result.ok) setOpen(false);
    else setHint(result.message);
  };

  return (
    <>
      <button
        type="button"
        className={`${ui["btnOutline"]} ${styles["saveVersionButton"]}`}
        data-history-action="save-version"
        onClick={() => onOpenChange(true)}
      >
        <PlusIcon />
        <span>Save version</span>
      </button>
      <Modal
        open={open}
        onOpenChange={onOpenChange}
        title="Save a version"
        description="Name the document as it is now, so you can restore it later."
      >
        <form onSubmit={(event) => void onSubmit(event)} noValidate>
          <label className={ui["srOnly"]} htmlFor="history-version-name">
            Version name
          </label>
          <div className={ui["settingsInputWrapper"]}>
            <input
              id="history-version-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="e.g. First draft"
              maxLength={80}
              autoComplete="off"
              autoFocus
              aria-invalid={hint !== null}
              aria-describedby={hint === null ? undefined : "history-version-hint"}
            />
          </div>
          {hint !== null && (
            <p id="history-version-hint" className={ui["fieldError"]} role="alert">
              {hint}
            </p>
          )}
          <MutationError error={flow.error} />
          <div className={ui["settingsCardActions"]}>
            <button type="button" className={ui["btnCancel"]} onClick={() => onOpenChange(false)} disabled={flow.pending}>
              Cancel
            </button>
            <button type="submit" className={ui["btnSave"]} disabled={flow.pending}>
              {flow.pending ? "Saving…" : "Save version"}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
