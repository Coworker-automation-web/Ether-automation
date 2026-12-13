import type { Org, Workspace } from "@ether/shared";
import { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { EmptyState } from "../../components/EmptyState";
import { ErrorState } from "../../components/ErrorState";
import { Skeleton } from "../../components/Skeleton";
import { describeError, errorText } from "../../lib/errors";
import { formatRelativeTime } from "../../lib/format";
import { orgSettingsPath, orgWorkspacePath, personalWorkspacePath } from "../../lib/paths";
import { usePersonalWorkspaces, useMe } from "../../lib/queries";
import { useNowSeconds } from "../../lib/use-now";
import { usePageTitle } from "../../lib/use-page-title";
import ui from "../../lib/ui.module.css";
import { CreateOrgDialog } from "./CreateOrgDialog";
import { JoinOrgDialog } from "./JoinOrgDialog";
import { roleLabel } from "./model";
import { NewWorkspaceDialog } from "./NewWorkspaceDialog";
import styles from "./org.module.css";

/** /app: the organisations you belong to and your personal workspaces. */
export function AppHome() {
  usePageTitle("Workspaces");
  const navigate = useNavigate();
  const me = useMe();
  const personal = usePersonalWorkspaces();
  const now = useNowSeconds();
  const [dialog, setDialog] = useState<"create-org" | "join-org" | "new-workspace" | null>(null);

  const openOrg = (org: Org): void => void navigate(orgWorkspacePath(org.id, org.publicWorkspaceId));
  const openWorkspace = (workspace: Workspace): void => void navigate(personalWorkspacePath(workspace.id));
  const onOpenChange = (which: NonNullable<typeof dialog>) => (open: boolean) => setDialog(open ? which : null);

  return (
    <div className={styles["page"]}>
      <div className={styles["pageHeader"]}>
        <div>
          <h1 className={styles["h1"]}>Your workspaces</h1>
          <p className={styles["lead"]}>Open a team workspace, or keep your own notes private.</p>
        </div>
        <div className={styles["headerActions"]}>
          <button type="button" className={ui["btnOutline"]} onClick={() => setDialog("join-org")}>
            Join with a key
          </button>
          <button type="button" className={ui["btnPrimary"]} onClick={() => setDialog("create-org")}>
            Create organisation
          </button>
        </div>
      </div>

      <section className={styles["section"]} aria-labelledby="orgs-heading">
        <div className={styles["sectionHeader"]}>
          <div>
            <h2 id="orgs-heading" className={styles["h2"]}>
              Organisations
            </h2>
            <p className={styles["sectionNote"]}>Everyone in an organisation shares its Public Workspace.</p>
          </div>
        </div>
        {me.isPending ? (
          <Skeleton label="Loading your organisations" lines={2} />
        ) : me.isError ? (
          <ErrorState
            heading="Couldn't load your organisations"
            text={errorText(describeError(me.error))}
            onRetry={() => void me.refetch()}
          />
        ) : me.data.memberships.length === 0 ? (
          <EmptyState
            icon="inbox"
            heading="You're not in an organisation yet"
            text="Create one, or join with a role key from your Admin."
          />
        ) : (
          <ul className={styles["list"]}>
            {me.data.memberships.map((m) => (
              <li key={m.orgId} className={styles["row"]}>
                <div className={styles["rowMain"]}>
                  <div className={styles["rowTitle"]}>{m.orgName}</div>
                  <div className={styles["rowMeta"]}>Your role: {roleLabel(m.role)}</div>
                </div>
                <div className={styles["rowActions"]}>
                  <Link className={`${ui["btnOutline"]} ${styles["linkAction"]}`} to={orgSettingsPath(m.orgId)}>
                    Settings
                  </Link>
                  <Link className={`${ui["btnPrimary"]} ${styles["linkAction"]}`} to={orgWorkspacePath(m.orgId, m.publicWorkspaceId)}>
                    Open workspace
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className={styles["section"]} aria-labelledby="personal-heading">
        <div className={styles["sectionHeader"]}>
          <div>
            <h2 id="personal-heading" className={styles["h2"]}>
              Personal workspaces
            </h2>
            <p className={styles["sectionNote"]}>Private to you. Nobody else can open them.</p>
          </div>
          <button type="button" className={ui["btnOutline"]} onClick={() => setDialog("new-workspace")}>
            New workspace
          </button>
        </div>
        {personal.isPending ? (
          <Skeleton label="Loading your personal workspaces" lines={2} />
        ) : personal.isError ? (
          <ErrorState
            heading="Couldn't load your personal workspaces"
            text={errorText(describeError(personal.error))}
            onRetry={() => void personal.refetch()}
          />
        ) : personal.data.length === 0 ? (
          <EmptyState icon="inbox" heading="No personal workspaces yet" text="Create one for notes only you can see." />
        ) : (
          <ul className={styles["list"]}>
            {personal.data.map((w) => (
              <li key={w.id} className={styles["row"]}>
                <div className={styles["rowMain"]}>
                  <div className={styles["rowTitle"]}>{w.title}</div>
                  <div className={styles["rowMeta"]}>Updated {formatRelativeTime(now, w.updatedAt)}</div>
                </div>
                <div className={styles["rowActions"]}>
                  <Link className={`${ui["btnPrimary"]} ${styles["linkAction"]}`} to={personalWorkspacePath(w.id)}>
                    Open
                  </Link>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <CreateOrgDialog open={dialog === "create-org"} onOpenChange={onOpenChange("create-org")} onCreated={openOrg} />
      <JoinOrgDialog open={dialog === "join-org"} onOpenChange={onOpenChange("join-org")} onJoined={openOrg} />
      <NewWorkspaceDialog open={dialog === "new-workspace"} onOpenChange={onOpenChange("new-workspace")} onCreated={openWorkspace} />
    </div>
  );
}
