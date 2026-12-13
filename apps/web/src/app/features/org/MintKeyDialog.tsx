import {
  KEY_ROLES,
  ROLE_KEY_DEFAULT_EXPIRY_HOURS,
  ROLE_KEY_DEFAULT_MAX_USES,
  type KeyRole,
  type MintRoleKeyResponse,
} from "@ether/shared";
import { useState, type SyntheticEvent } from "react";
import { Modal } from "../../lib/modal";
import { useMintRoleKey } from "../../lib/queries";
import ui from "../../lib/ui.module.css";
import { FormError } from "./FormError";
import { parseMintForm, roleLabel } from "./model";
import styles from "./org.module.css";

export interface MintKeyDialogProps {
  readonly orgId: string;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** Receives the one-time plaintext. The caller keeps it in state only. */
  readonly onMinted: (minted: MintRoleKeyResponse) => void;
}

const isKeyRole = (value: string): value is KeyRole => (KEY_ROLES as readonly string[]).includes(value);

/** POST /api/orgs/:orgId/keys. Values are checked against the shared schema before they are sent. */
export function MintKeyDialog({ orgId, open, onOpenChange, onMinted }: MintKeyDialogProps) {
  const mint = useMintRoleKey(orgId);
  const [role, setRole] = useState<KeyRole>("member");
  const [label, setLabel] = useState("");
  const [expiresInHours, setExpires] = useState(String(ROLE_KEY_DEFAULT_EXPIRY_HOURS));
  const [maxUses, setMaxUses] = useState(String(ROLE_KEY_DEFAULT_MAX_USES));
  const [hint, setHint] = useState<string | null>(null);

  const change = (next: boolean): void => {
    if (mint.isPending) return;
    if (next) {
      setRole("member");
      setLabel("");
      setExpires(String(ROLE_KEY_DEFAULT_EXPIRY_HOURS));
      setMaxUses(String(ROLE_KEY_DEFAULT_MAX_USES));
      setHint(null);
      mint.reset();
    }
    onOpenChange(next);
  };

  const submit = async (event: SyntheticEvent): Promise<void> => {
    event.preventDefault();
    const parsed = parseMintForm({ role, label, expiresInHours, maxUses });
    if (!parsed.ok) {
      setHint(parsed.message);
      return;
    }
    setHint(null);
    try {
      const minted = await mint.mutateAsync(parsed.input);
      // Hand the plaintext over, then let go of it here: the mutation must not keep a copy.
      mint.reset();
      onOpenChange(false);
      onMinted(minted);
    } catch {
      // Shown below from the mutation's error.
    }
  };

  return (
    <Modal open={open} onOpenChange={change} title="Create a role key" description="People join your organisation by entering this key.">
      <form onSubmit={(event) => void submit(event)} noValidate>
        <div className={styles["field"]}>
          <label className={styles["label"]} htmlFor="mint-role">
            Role it grants
          </label>
          <select
            id="mint-role"
            className={styles["selectFull"]}
            value={role}
            onChange={(event) => isKeyRole(event.target.value) && setRole(event.target.value)}
          >
            {KEY_ROLES.map((r) => (
              <option key={r} value={r}>
                {roleLabel(r)}
              </option>
            ))}
          </select>
        </div>
        <div className={styles["field"]}>
          <label className={styles["label"]} htmlFor="mint-label">
            Label (optional)
          </label>
          <div className={ui["settingsInputWrapper"]}>
            <input id="mint-label" value={label} onChange={(event) => setLabel(event.target.value)} placeholder="e.g. Design interns" maxLength={60} autoComplete="off" />
          </div>
        </div>
        <div className={styles["fieldRow"]}>
          <div className={styles["field"]}>
            <label className={styles["label"]} htmlFor="mint-expires">
              Expires in (hours)
            </label>
            <div className={ui["settingsInputWrapper"]}>
              <input id="mint-expires" inputMode="numeric" value={expiresInHours} onChange={(event) => setExpires(event.target.value)} autoComplete="off" />
            </div>
          </div>
          <div className={styles["field"]}>
            <label className={styles["label"]} htmlFor="mint-uses">
              Number of uses
            </label>
            <div className={ui["settingsInputWrapper"]}>
              <input id="mint-uses" inputMode="numeric" value={maxUses} onChange={(event) => setMaxUses(event.target.value)} autoComplete="off" />
            </div>
          </div>
        </div>
        {hint !== null && (
          <p className={ui["fieldError"]} role="alert">
            {hint}
          </p>
        )}
        <FormError error={mint.error} />
        <div className={ui["settingsCardActions"]}>
          <button type="button" className={ui["btnCancel"]} onClick={() => change(false)} disabled={mint.isPending}>
            Cancel
          </button>
          <button type="submit" className={ui["btnSave"]} disabled={mint.isPending}>
            {mint.isPending ? "Creating…" : "Create key"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
