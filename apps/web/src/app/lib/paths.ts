/** In-app paths (see routes/routes.tsx). Ids are encoded, so an id can never add path segments. */
export const orgSettingsPath = (orgId: string): string => `/app/o/${encodeURIComponent(orgId)}/settings`;
