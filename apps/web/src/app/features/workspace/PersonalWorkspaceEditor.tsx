import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { Link } from "react-router-dom";
import { ErrorState } from "../../components/ErrorState";
import { useApi } from "../../lib/client/context";
import { describeError, errorText } from "../../lib/errors";
import { appHomePath } from "../../lib/paths";
import { refreshAccess, useMe, usePersonalWorkspaces } from "../../lib/queries";
import { useRuntimeConfig } from "../../lib/runtime";
import { usePageTitle } from "../../lib/use-page-title";
import ui from "../../lib/ui.module.css";
import orgStyles from "../org/org.module.css";
import WorkspaceApp from "./WorkspaceApp";

export interface PersonalWorkspaceEditorProps {
  readonly workspaceId: string;
}

/**
 * /app/w/:workspaceId. A personal workspace is owner-only: it is found in the caller's own list, so a
 * workspace that is someone else's (or does not exist) reads as "no access", like the server's 404.
 */
export function PersonalWorkspaceEditor({ workspaceId }: PersonalWorkspaceEditorProps) {
  const me = useMe();
  const workspaces = usePersonalWorkspaces();
  const api = useApi();
  const config = useRuntimeConfig();
  const client = useQueryClient();
  const onRefreshAccess = useCallback(() => refreshAccess(client), [client]);

  const workspace = workspaces.data?.find((w) => w.id === workspaceId);
  usePageTitle(workspace ? workspace.title : null);

  if (me.isPending || workspaces.isPending) return <div role="status">Loading…</div>;
  if (me.isError) return <div role="alert">Couldn&apos;t load your account: {errorText(describeError(me.error))}</div>;
  if (workspaces.isError) return <div role="alert">Couldn&apos;t load your workspaces: {errorText(describeError(workspaces.error))}</div>;

  if (!workspace || workspace.ownerUserId !== me.data.user.id) {
    return (
      <div className={orgStyles["page"]}>
        <ErrorState heading="Nothing here" text="We couldn't find that workspace, or you don't have access to it." />
        <div className={orgStyles["headerActions"]}>
          <Link className={`${ui["btnOutline"]} ${orgStyles["linkAction"]}`} to={appHomePath()}>
            Back to your workspaces
          </Link>
        </div>
      </div>
    );
  }

  return (
    <WorkspaceApp
      access={{ workspaceId: workspace.id, scope: "personal", orgId: null, role: null, isOwner: true, aiKeyDelegated: false }}
      user={{ id: me.data.user.id, name: me.data.user.name }}
      api={api}
      config={config}
      queryClient={client}
      refreshAccess={onRefreshAccess}
    />
  );
}
