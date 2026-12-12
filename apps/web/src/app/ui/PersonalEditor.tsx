import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import { useParams } from "react-router-dom";
import { useApi } from "../lib/client/context";
import { queryKeys, useMe } from "../lib/queries";
import { useRuntimeConfig } from "../lib/runtime";
import WorkspaceApp from "../features/workspace/WorkspaceApp";

export function Component() {
  const { workspaceId } = useParams();
  const me = useMe();
  const api = useApi();
  const config = useRuntimeConfig();
  const client = useQueryClient();
  const stale = useCallback(() => void client.invalidateQueries({ queryKey: queryKeys.me() }), [client]);
  if (!workspaceId) return <div role="alert">Page not found.</div>;
  if (me.isPending) return <div role="status">Loading…</div>;
  if (me.isError) return <div role="alert">Couldn&apos;t load your account: {me.error.message}</div>;
  return (
    <WorkspaceApp
      access={{ workspaceId, scope: "personal", orgId: null, role: null, isOwner: true, aiKeyDelegated: false }}
      user={{ id: me.data.user.id, name: me.data.user.name }}
      api={api}
      config={config}
      queryClient={client}
      onAccessStale={stale}
    />
  );
}
