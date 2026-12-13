import { Link, useParams } from "react-router-dom";
import { ErrorState } from "../../components/ErrorState";
import { Skeleton } from "../../components/Skeleton";
import { describeError, errorText } from "../../lib/errors";
import { orgWorkspacePath } from "../../lib/paths";
import { can } from "../../lib/permissions";
import { useMe } from "../../lib/queries";
import { usePageTitle } from "../../lib/use-page-title";
import ui from "../../lib/ui.module.css";
import { AiKeySection } from "./AiKeySection";
import { KeysSection } from "./KeysSection";
import { MembersSection } from "./MembersSection";
import { roleLabel } from "./model";
import styles from "./org.module.css";

/**
 * /app/o/:orgId/settings. What shows is decided by shared `can()` on the caller's role in /api/me; the
 * server decides what actually works. A 404 anywhere means "no access" and reads as such.
 */
export function OrgSettings() {
  const { orgId } = useParams();
  const me = useMe();
  const membership = me.data?.memberships.find((m) => m.orgId === orgId);
  usePageTitle(membership ? `${membership.orgName} settings` : "Organisation settings");

  if (!orgId) return <NoAccess />;
  if (me.isPending) {
    return (
      <div className={styles["page"]}>
        <Skeleton label="Loading settings" lines={4} />
      </div>
    );
  }
  if (me.isError) {
    return (
      <div className={styles["page"]}>
        <ErrorState heading="Couldn't load your account" text={errorText(describeError(me.error))} onRetry={() => void me.refetch()} />
      </div>
    );
  }
  if (!membership) return <NoAccess />;

  const { role, aiKeyDelegated } = membership;
  const showKeys = can(role, "key.list");
  const showAiKey = can(role, "aikey.manage", { aiKeyDelegated });

  return (
    <div className={styles["page"]}>
      <div className={styles["pageHeader"]}>
        <div>
          <h1 className={styles["h1"]}>{membership.orgName}</h1>
          <p className={styles["lead"]}>Your role: {roleLabel(role)}</p>
        </div>
        <div className={styles["headerActions"]}>
          <Link className={`${ui["btnOutline"]} ${styles["linkAction"]}`} to="/app">
            All workspaces
          </Link>
          <Link className={`${ui["btnPrimary"]} ${styles["linkAction"]}`} to={orgWorkspacePath(membership.orgId, membership.publicWorkspaceId)}>
            Open workspace
          </Link>
        </div>
      </div>

      {can(role, "members.list") && <MembersSection orgId={membership.orgId} actorRole={role} actorUserId={me.data.user.id} />}
      {showKeys && <KeysSection orgId={membership.orgId} />}
      {showAiKey && <AiKeySection orgId={membership.orgId} />}
    </div>
  );
}

/** 404 is how the server says "no access", so the page says both things at once. */
function NoAccess() {
  return (
    <div className={styles["page"]}>
      <ErrorState
        heading="Nothing here"
        text="We couldn't find that organisation, or you don't have access to it."
      />
      <div className={styles["headerActions"]}>
        <Link className={`${ui["btnOutline"]} ${styles["linkAction"]}`} to="/app">
          Back to your workspaces
        </Link>
      </div>
    </div>
  );
}
