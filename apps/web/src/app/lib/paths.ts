/** In-app paths (see routes/routes.tsx). Ids are encoded, so an id can never add path segments. */
const enc = encodeURIComponent;

export const appHomePath = (): string => "/app";
export const orgSettingsPath = (orgId: string): string => `/app/o/${enc(orgId)}/settings`;
export const orgWorkspacePath = (orgId: string, workspaceId: string): string => `/app/o/${enc(orgId)}/w/${enc(workspaceId)}`;
export const personalWorkspacePath = (workspaceId: string): string => `/app/w/${enc(workspaceId)}`;
