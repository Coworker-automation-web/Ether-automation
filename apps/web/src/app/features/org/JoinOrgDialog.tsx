import type { Org } from "@ether/shared";
import { useState, type SyntheticEvent } from "react";
import { Modal } from "../../lib/modal";
import { useJoinOrg } from "../../lib/queries";
import ui from "../../lib/ui.module.css";
import { FormError } from "./FormError";
import { checkJoinKey } from "./model";

export interface JoinOrgDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onJoined: (org: Org) => void;
}

/** POST /api/orgs/join. The key is a secret: it is never logged, stored or put in a URL. */
export function JoinOrgDialog({ open, onOpenChange, onJoined }: JoinOrgDialogProps) {
  const join = useJoinOrg();
  const [value, setValue] = useState("");
  const [hint, setHint] = useState<string | null>(null);

  const change = (next: boolean): void => {
    if (join.isPending) return;
    if (next) {
      setValue("");
      setHint(null);
      join.reset();
    } else {
      // Do not leave a typed key sitting in component state behind a closed dialog.
      setValue("");
    }
    onOpenChange(next);
  };

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    const checked = checkJoinKey(value);
    if (!checked.ok) {
      setHint(checked.message);
      return;
    }
    setHint(null);
    try {
      const { org } = await join.mutateAsync(checked.roleKey);
      setValue("");
      onOpenChange(false);
      onJoined(org);
    } catch {
      // Shown below from the mutation's error.
    }
  };

  return (
    <Modal open={open} onOpenChange={change} title="Join an organisation" description="Enter the role key your Admin gave you.">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <label className={ui["srOnly"]} htmlFor="join-org-key">
          Role key
        </label>
        <div className={ui["settingsInputWrapper"]}>
          <input
            id="join-org-key"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder="ETH-XXXX-XXXX-XXXX-XXXX-XXXX"
            maxLength={64}
            autoComplete="off"
            autoCapitalize="characters"
            spellCheck={false}
            autoFocus
            aria-invalid={hint !== null}
            aria-describedby={hint === null ? undefined : "join-org-hint"}
          />
        </div>
        {hint !== null && (
          <p id="join-org-hint" className={ui["fieldError"]} role="alert">
            {hint}
          </p>
        )}
        <FormError error={join.error} />
        <div className={ui["settingsCardActions"]}>
          <button type="button" className={ui["btnCancel"]} onClick={() => change(false)} disabled={join.isPending}>
            Cancel
          </button>
          <button type="submit" className={ui["btnSave"]} disabled={join.isPending}>
            {join.isPending ? "Joining…" : "Join"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
