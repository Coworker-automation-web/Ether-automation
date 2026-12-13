import { useState } from "react";
import { ConfirmDialog } from "../../lib/confirm";
import { useDeleteAiKey } from "../../lib/queries";
import ui from "../../lib/ui.module.css";
import { SettingsDialog } from "../ai/SettingsDialog";
import { useAiKeys } from "../ai/hooks";
import styles from "./org.module.css";

const PROVIDER_LABELS: Readonly<Record<string, string>> = { gemini: "Gemini" };

/**
 * The organisation's own AI key (shared `aikey.manage`: the Admin, or an Executive the Admin delegated to).
 * Only the last four characters are ever shown. Adding or replacing a key reuses the settings dialog.
 */
export function AiKeySection({ orgId }: { readonly orgId: string }) {
  const keys = useAiKeys(orgId, true);
  const remove = useDeleteAiKey(orgId);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);

  const confirmRemove = async (): Promise<void> => {
    try {
      await remove.mutateAsync();
      setConfirmOpen(false);
    } catch {
      // Shown inside the dialog from the mutation's error.
    }
  };

  const stored = keys.data ?? [];

  return (
    <section className={styles["section"]} aria-labelledby="aikey-heading">
      <div className={styles["sectionHeader"]}>
        <div>
          <h2 id="aikey-heading" className={styles["h2"]}>
            AI key
          </h2>
          <p className={styles["sectionNote"]}>
            Without your own key, this organisation uses Ether's free daily capacity. Add a key to lift that limit.
          </p>
        </div>
        <div className={styles["rowActions"]}>
          {stored.length > 0 && (
            <button
              type="button"
              className={ui["btnOutline"]}
              onClick={() => {
                remove.reset();
                setConfirmOpen(true);
              }}
            >
              Remove key
            </button>
          )}
          <button type="button" className={ui["btnOutline"]} onClick={() => setSettingsOpen(true)}>
            {stored.length > 0 ? "Replace key" : "Add your own key"}
          </button>
        </div>
      </div>

      {keys.isError ? (
        <p className={ui["fieldError"]} role="alert">
          Couldn't load the key. Try again in a moment.
        </p>
      ) : (
        <ul className={styles["list"]}>
          {stored.map((k) => (
            <li key={k.provider} className={styles["row"]}>
              <div className={styles["rowMain"]}>
                <div className={styles["rowTitle"]}>{PROVIDER_LABELS[k.provider] ?? k.provider} key</div>
                <div className={styles["rowMeta"]}>Ends in {k.last4}</div>
              </div>
            </li>
          ))}
        </ul>
      )}

      <SettingsDialog open={settingsOpen} onOpenChange={setSettingsOpen} orgId={orgId} canManageKey />
      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Remove the AI key?"
        description="The organisation goes back to Ether's free daily capacity. You can add a key again at any time."
        confirmLabel="Remove key"
        pendingLabel="Removing…"
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => void confirmRemove()}
      />
    </section>
  );
}
