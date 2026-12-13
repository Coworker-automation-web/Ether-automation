import type { Org } from "@ether/shared";
import { useState, type SyntheticEvent } from "react";
import { Modal } from "../../lib/modal";
import { useCreateOrg } from "../../lib/queries";
import ui from "../../lib/ui.module.css";
import { FormError } from "./FormError";
import { checkOrgName } from "./model";

export interface CreateOrgDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onCreated: (org: Org) => void;
}

/** POST /api/orgs. The creator becomes the organisation's Admin. */
export function CreateOrgDialog({ open, onOpenChange, onCreated }: CreateOrgDialogProps) {
  const create = useCreateOrg();
  const [name, setName] = useState("");
  const [hint, setHint] = useState<string | null>(null);

  const change = (next: boolean): void => {
    if (create.isPending) return;
    if (next) {
      setName("");
      setHint(null);
      create.reset();
    }
    onOpenChange(next);
  };

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    const checked = checkOrgName(name);
    if (!checked.ok) {
      setHint(checked.message);
      return;
    }
    setHint(null);
    try {
      const org = await create.mutateAsync(checked.name);
      onOpenChange(false);
      onCreated(org);
    } catch {
      // Shown below from the mutation's error.
    }
  };

  return (
    <Modal open={open} onOpenChange={change} title="Create an organisation" description="You'll be its Admin, and can invite people with role keys.">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <label className={ui["srOnly"]} htmlFor="create-org-name">
          Organisation name
        </label>
        <div className={ui["settingsInputWrapper"]}>
          <input
            id="create-org-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="e.g. Acme Labs"
            maxLength={80}
            autoComplete="off"
            autoFocus
            aria-invalid={hint !== null}
            aria-describedby={hint === null ? undefined : "create-org-hint"}
          />
        </div>
        {hint !== null && (
          <p id="create-org-hint" className={ui["fieldError"]} role="alert">
            {hint}
          </p>
        )}
        <FormError error={create.error} />
        <div className={ui["settingsCardActions"]}>
          <button type="button" className={ui["btnCancel"]} onClick={() => change(false)} disabled={create.isPending}>
            Cancel
          </button>
          <button type="submit" className={ui["btnSave"]} disabled={create.isPending}>
            {create.isPending ? "Creating…" : "Create organisation"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
