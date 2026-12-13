import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { Link } from "react-router-dom";
import { ErrorState } from "../../components/ErrorState";
import { useApi } from "../../lib/client/context";
import { describeError, errorText } from "../../lib/errors";
import { appHomePath } from "../../lib/paths";
import { refreshAccess, useMe, usePublicWorkspace } from "../../lib/queries";
import { useRuntimeConfig } from "../../lib/runtime";
import { usePageTitle } from "../../lib/use-page-title";
import ui from "../../lib/ui.module.css";
import orgStyles from "../org/org.module.css";
import { resolveWorkspace } from "./access";
import WorkspaceApp from "./WorkspaceApp";

export interface WorkspaceEditorProps {
  readonly orgId: string;
  readonly workspaceId: string;
}

/**
 * The organisation workspace route's body: loads who you are, works out your role in this organisation,
 * asks the API for the Public Workspace (its title, and the access check: a 404 means no access) and
 * mounts the editor. It plugs into the host's API, config and query cache (see routes/).
 */
export function WorkspaceEditor({ orgId, workspaceId }: WorkspaceEditorProps) {
  const me = useMe();
  const resolved = me.data ? resolveWorkspace(me.data, orgId, workspaceId) : null;
  // Only ask once the account says there is a membership: no point asking about an organisation that is not yours.
  const publicWorkspace = usePublicWorkspace(orgId, { enabled: resolved !== null });
  const api = useApi();
  const config = useRuntimeConfig();
  const client = useQueryClient();
  // A role change closes the socket (4409); the transport waits for this refetch of /api/me, then reconnects.
  const onRefreshAccess = useCallback(() => refreshAccess(client), [client]);

  const title = publicWorkspace.data?.workspace.title ?? null;
  usePageTitle(title);

  if (me.isPending) return <div role="status">Loading…</div>;
  if (me.isError) return <div role="alert">Couldn&apos;t load your account: {errorText(describeError(me.error))}</div>;
  if (!resolved) return <NoAccess />;

  if (publicWorkspace.isPending) return <div role="status">Loading…</div>;
  if (publicWorkspace.isError) {
    // 404 = no access (by design). Anything else is a failure to load, and says so.
    if (publicWorkspace.error.status === 404) return <NoAccess />;
    return <div role="alert">Couldn&apos;t open this workspace: {errorText(describeError(publicWorkspace.error))}</div>;
  }
  // An organisation has exactly one organisation workspace; any other id in the URL is not it.
  if (publicWorkspace.data.workspace.id !== workspaceId) return <NoAccess />;

  return (
    <WorkspaceApp
      access={resolved.access}
      user={resolved.user}
      api={api}
      config={config}
      queryClient={client}
      refreshAccess={onRefreshAccess}
    />
  );
}

function NoAccess() {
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
