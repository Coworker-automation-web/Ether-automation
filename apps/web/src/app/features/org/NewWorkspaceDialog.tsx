import type { Workspace } from "@ether/shared";
import { useState, type SyntheticEvent } from "react";
import { Modal } from "../../lib/modal";
import { useCreatePersonalWorkspace } from "../../lib/queries";
import ui from "../../lib/ui.module.css";
import { FormError } from "./FormError";
import { checkWorkspaceTitle } from "./model";

export interface NewWorkspaceDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (workspace: Workspace) => void;
}

/** POST /api/personal/workspaces. Personal workspaces are private to their owner. */
export function NewWorkspaceDialog({ open, onOpenChange, onCreated }: NewWorkspaceDialogProps) {
  const create = useCreatePersonalWorkspace();
  const [title, setTitle] = useState("");
  const [hint, setHint] = useState<string | null>(null);

  const change = (next: boolean): void => {
    if (create.isPending) return;
    if (next) {
      setTitle("");
      setHint(null);
      create.reset();
    }
    onOpenChange(next);
  };

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    const checked = checkWorkspaceTitle(title);
    if (!checked.ok) {
      setHint(checked.message);
      return;
    }
    setHint(null);
    try {
      const workspace = await create.mutateAsync(checked.name);
      onOpenChange(false);
      onCreated(workspace);
    } catch {
      // Shown below from the mutation's error.
    }
  };

  return (
    <Modal open={open} onOpenChange={change} title="New personal workspace" description="Only you can open it.">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <label className={ui["srOnly"]} htmlFor="new-workspace-title">
          Workspace name
        </label>
        <div className={ui["settingsInputWrapper"]}>
          <input
            id="new-workspace-title"
            value={title}
            onChange={(event) => setTitle(event.target.value)}
            placeholder="e.g. Launch notes"
            maxLength={80}
            autoComplete="off"
            autoFocus
            aria-invalid={hint !== null}
            aria-describedby={hint === null ? undefined : "new-workspace-hint"}
          />
        </div>
        {hint !== null && (
          <p id="new-workspace-hint" className={ui["fieldError"]} role="alert">
            {hint}
          </p>
        )}
        <FormError error={create.error} />
        <div className={ui["settingsCardActions"]}>
          <button type="button" className={ui["btnCancel"]} onClick={() => change(false)} disabled={create.isPending}>
            Cancel
          </button>
          <button type="submit" className={ui["btnSave"]} disabled={create.isPending}>
            {create.isPending ? "Creating…" : "Create workspace"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
