import { Outlet, type RouteObject } from "react-router-dom";
import { NotFound, RouteError, RouteLoading } from "./boundaries";

/**
 * Paths: /app, /app/o/:orgId/w/:workspaceId, /app/o/:orgId/settings, /app/w/:workspaceId (personal).
 * Every screen is loaded lazily, so the dialogs, the editor and their libraries stay out of the first load.
 */
export const routes: RouteObject[] = [
  {
    path: "/app",
    element: <Outlet />,
    errorElement: <RouteError />,
    hydrateFallbackElement: <RouteLoading />,
    children: [
      { index: true, lazy: () => import("./AppHomeRoute") },
      { path: "o/:orgId/w/:workspaceId", lazy: () => import("./WorkspaceRoute") },
      { path: "o/:orgId/settings", lazy: () => import("./OrgSettingsRoute") },
      { path: "w/:workspaceId", lazy: () => import("./PersonalWorkspaceRoute") },
      { path: "*", element: <NotFound /> },
    ],
  },
];
