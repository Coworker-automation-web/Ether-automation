import type { MintRoleKeyResponse } from "@ether/shared";
import { useState } from "react";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Skeleton } from "../../components/Skeleton";
import { ConfirmDialog } from "../../lib/confirm";
import { describeError, errorText } from "../../lib/errors";
import { useRevokeRoleKey, useRoleKeys } from "../../lib/queries";
import ui from "../../lib/ui.module.css";
import { useNowSeconds } from "../../lib/use-now";
import { canRevokeKey, keyStatus, keyStatusLabel, keyUsage, roleLabel } from "./model";
import { MintedKeyDialog } from "./MintedKeyDialog";
import { MintKeyDialog } from "./MintKeyDialog";
import styles from "./org.module.css";

const DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const formatWhen = (sec: number): string => DATE.format(new Date(sec * 1000));

/** Admin only (the parent checks shared `key.list`). Lists key metadata, mints and revokes. */
export function KeysSection({ orgId }: { readonly orgId: string }) {
  const keys = useRoleKeys(orgId);
  const revoke = useRevokeRoleKey(orgId);
  const now = useNowSeconds();
  const [mintOpen, setMintOpen] = useState(false);
  // The only place a minted plaintext lives. Never put in the query cache, storage, a URL or a log.
  const [minted, setMinted] = useState<MintRoleKeyResponse | null>(null);
  const [revoking, setRevoking] = useState<{ readonly id: string; readonly label: string } | null>(null);

  const confirmRevoke = async (): Promise<void> => {
    if (revoking === null) return;
    try {
      await revoke.mutateAsync(revoking.id);
      setRevoking(null);
    } catch {
      // Shown inside the dialog from the mutation's error.
    }
  };

  return (
    <section className={styles["section"]} aria-labelledby="keys-heading">
      <div className={styles["sectionHeader"]}>
        <div>
          <h2 id="keys-heading" className={styles["h2"]}>
            Role keys
          </h2>
          <p className={styles["sectionNote"]}>Keys let people join with a role. A key is shown once, when you create it.</p>
        </div>
        <button type="button" className={ui["btnPrimary"]} onClick={() => setMintOpen(true)}>
          Create key
        </button>
      </div>

      {keys.isPending ? (
        <Skeleton label="Loading role keys" lines={3} />
      ) : keys.isError ? (
        <ErrorState heading="Couldn't load role keys" text={errorText(describeError(keys.error))} onRetry={() => void keys.refetch()} />
      ) : keys.data.length === 0 ? (
        <EmptyState icon="inbox" heading="No role keys yet" text="Create a key to invite someone." />
      ) : (
        <ul className={styles["list"]}>
          {keys.data.map((k) => {
            const status = keyStatus(k, now);
            return (
              <li key={k.id} className={styles["row"]}>
                <div className={styles["rowMain"]}>
                  <div className={styles["rowTitle"]}>{k.label === "" ? `${roleLabel(k.role)} key` : k.label}</div>
                  <div className={styles["rowMeta"]}>
                    {roleLabel(k.role)} · {keyUsage(k)} · {status === "revoked" && k.revokedAt !== null ? `revoked ${formatWhen(k.revokedAt)}` : `expires ${formatWhen(k.expiresAt)}`}
                  </div>
                </div>
                <div className={styles["rowActions"]}>
                  <span className={`${styles["pill"]} ${status === "active" ? styles["pillActive"] : ""}`}>
                    <span className={styles["pillDot"]} aria-hidden="true" />
                    {keyStatusLabel(status)}
                  </span>
                  {canRevokeKey(status) && (
                    <button
                      type="button"
                      className={ui["btnOutline"]}
                      aria-label={`Revoke ${k.label === "" ? `${roleLabel(k.role)} key` : k.label}`}
                      onClick={() => {
                        revoke.reset();
                        setRevoking({ id: k.id, label: k.label === "" ? `${roleLabel(k.role)} key` : k.label });
                      }}
                    >
                      Revoke
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <MintKeyDialog orgId={orgId} open={mintOpen} onOpenChange={setMintOpen} onMinted={setMinted} />
      <MintedKeyDialog minted={minted} onClose={() => setMinted(null)} />
      <ConfirmDialog
        open={revoking !== null}
        onOpenChange={(open) => !open && setRevoking(null)}
        title={`Revoke “${revoking?.label ?? "this key"}”?`}
        description="Nobody can join with it afterwards. People who already joined keep their access."
        confirmLabel="Revoke"
        pendingLabel="Revoking…"
        pending={revoke.isPending}
        error={revoke.error}
        onConfirm={() => void confirmRevoke()}
      />
    </section>
  );
}
