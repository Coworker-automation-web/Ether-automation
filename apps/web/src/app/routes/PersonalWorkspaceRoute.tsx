import { useParams } from "react-router-dom";
import { PersonalWorkspaceEditor } from "../features/workspace/PersonalWorkspaceEditor";

export function Component() {
  const { workspaceId } = useParams();
  if (!workspaceId) return <div role="alert">Page not found.</div>;
  return <PersonalWorkspaceEditor workspaceId={workspaceId} />;
}
