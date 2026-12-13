import { ASSIGNABLE_ROLES, type AssignableRole, type Member, type Role } from "@ether/shared";
import { useState } from "react";
import { Avatar } from "../../components/Avatar";
import { ErrorState } from "../../components/ErrorState";
import { Skeleton } from "../../components/Skeleton";
import { ConfirmDialog } from "../../lib/confirm";
import { describeError, errorText } from "../../lib/errors";
import { formatRelativeTime } from "../../lib/format";
import { useChangeRole, useMembers, useRemoveMember, useTransferAdmin } from "../../lib/queries";
import { safeHttpUrl } from "../../lib/safe-url";
import ui from "../../lib/ui.module.css";
import { useNowSeconds } from "../../lib/use-now";
import { FormError } from "./FormError";
import { memberActions, roleLabel } from "./model";
import styles from "./org.module.css";

const isAssignable = (value: string): value is AssignableRole => (ASSIGNABLE_ROLES as readonly string[]).includes(value);

type Pending = { readonly kind: "remove" | "transfer"; readonly member: Member } | null;

export interface MembersSectionProps {
  readonly orgId: string;
  readonly actorRole: Role;
  readonly actorUserId: string;
}

/**
 * Members and what the caller may do to them. Controls come from the shared helpers
 * (canChangeRole, canRemoveMember, canTransferAdmin) and are hidden, not disabled, when not allowed;
 * the server decides regardless.
 */
export function MembersSection({ orgId, actorRole, actorUserId }: MembersSectionProps) {
  const members = useMembers(orgId);
  const change = useChangeRole(orgId);
  const remove = useRemoveMember(orgId);
  const transfer = useTransferAdmin(orgId);
  const now = useNowSeconds();
  const [pending, setPending] = useState<Pending>(null);

  const busyUserId = change.isPending ? change.variables.userId : null;

  const confirm = async (): Promise<void> => {
    if (pending === null) return;
    try {
      if (pending.kind === "remove") await remove.mutateAsync(pending.member.userId);
      else await transfer.mutateAsync(pending.member.userId);
      setPending(null);
    } catch {
      // Shown inside the dialog from the mutation's error.
    }
  };

  const close = (open: boolean): void => {
    if (open) return;
    setPending(null);
    remove.reset();
    transfer.reset();
  };

  return (
    <section className={styles["section"]} aria-labelledby="members-heading">
      <div className={styles["sectionHeader"]}>
        <div>
          <h2 id="members-heading" className={styles["h2"]}>
            Members
          </h2>
          <p className={styles["sectionNote"]}>
            {actorRole === "admin"
              ? "Change roles, remove people, or hand over the Admin role to an Executive."
              : "Everyone in this organisation."}
          </p>
        </div>
      </div>

      <FormError error={change.error} />

      {members.isPending ? (
        <Skeleton label="Loading members" lines={3} />
      ) : members.isError ? (
        <ErrorState
          heading="Couldn't load members"
          text={errorText(describeError(members.error))}
          onRetry={() => void members.refetch()}
        />
      ) : (
        <ul className={styles["list"]}>
          {members.data.map((m) => {
            const isSelf = m.userId === actorUserId;
            const actions = memberActions(actorRole, m, isSelf);
            const busy = busyUserId === m.userId;
            return (
              <li key={m.userId} className={styles["row"]}>
                <Avatar imageUrl={safeHttpUrl(m.picture) ?? undefined} name={m.name} />
                <div className={styles["rowMain"]}>
                  <div className={styles["rowTitle"]}>
                    {m.name}
                    {isSelf && <span className={styles["you"]}> (you)</span>}
                  </div>
                  <div className={styles["rowMeta"]}>
                    {m.email} · joined {formatRelativeTime(now, m.joinedAt)}
                  </div>
                </div>
                <div className={styles["rowActions"]}>
                  {actions.assignableRoles.length > 0 ? (
                    <select
                      className={styles["select"]}
                      aria-label={`Role for ${m.name}`}
                      value={m.role}
                      disabled={busy}
                      onChange={(event) => {
                        const next = event.target.value;
                        if (isAssignable(next) && next !== m.role) change.mutate({ userId: m.userId, role: next });
                      }}
                    >
                      {actions.assignableRoles.map((role) => (
                        <option key={role} value={role}>
                          {roleLabel(role)}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className={styles["pill"]}>{roleLabel(m.role)}</span>
                  )}
                  {actions.canDelegateAiKey && (
                    <label className={styles["check"]}>
                      <input
                        type="checkbox"
                        checked={m.aiKeyDelegated === true}
                        disabled={busy}
                        onChange={(event) =>
                          change.mutate({ userId: m.userId, role: "executive", aiKeyDelegated: event.target.checked })
                        }
                      />
                      <span>Can manage the AI key</span>
                    </label>
                  )}
                  {actions.canTransferAdmin && (
                    <button type="button" className={ui["btnOutline"]} onClick={() => setPending({ kind: "transfer", member: m })}>
                      Make Admin
                    </button>
                  )}
                  {actions.canRemove && (
                    <button type="button" className={ui["btnOutline"]} onClick={() => setPending({ kind: "remove", member: m })}>
                      Remove
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}

      <ConfirmDialog
        open={pending?.kind === "remove"}
        onOpenChange={close}
        title={`Remove ${pending?.member.name ?? "this person"}?`}
        description="They lose access to this organisation immediately, and any workspace they have open closes. They can rejoin with a new role key."
        confirmLabel="Remove"
        pendingLabel="Removing…"
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => void confirm()}
      />
      <ConfirmDialog
        open={pending?.kind === "transfer"}
        onOpenChange={close}
        title={`Make ${pending?.member.name ?? "this person"} the Admin?`}
        description="You become an Executive. Only the Admin can manage members and role keys, and an organisation always has exactly one Admin."
        confirmLabel="Make Admin"
        pendingLabel="Handing over…"
        pending={transfer.isPending}
        error={transfer.error}
        onConfirm={() => void confirm()}
      />
    </section>
  );
}
