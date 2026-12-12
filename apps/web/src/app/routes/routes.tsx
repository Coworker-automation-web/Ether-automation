import { Outlet, type RouteObject } from "react-router-dom";
import { Shell } from "../ui/Shell";
import { Home } from "../ui/Home";
import { NotFound, RouteError, RouteLoading } from "./boundaries";

const aiRoute = async () => ({ Component: (await import("../ui/Chat")).AiRoute });

/**
 * Paths under /app: home, orgs, org settings, projects, files, ai/:model[/:chatId], o/:orgId/w/:workspaceId
 * (organisation workspace) and p/:workspaceId (private workspace). Every screen except Home loads lazily, so
 * the editor, dialogs and chat stay out of the first load.
 */
export const routes: RouteObject[] = [
  {
    path: "/app",
    element: <Shell />,
    errorElement: <RouteError />,
    hydrateFallbackElement: <RouteLoading />,
    children: [
      { index: true, element: <Home /> },
      { path: "orgs", lazy: async () => ({ Component: (await import("../ui/Orgs")).Orgs }) },
      { path: "projects", lazy: async () => ({ Component: (await import("../ui/Projects")).Projects }) },
      { path: "files", lazy: async () => ({ Component: (await import("../ui/Files")).Files }) },
      {
        path: "ai",
        element: <Outlet />,
        children: [
          { index: true, lazy: aiRoute },
          { path: ":model", lazy: aiRoute },
          { path: ":model/:chatId", lazy: aiRoute },
        ],
      },
      { path: "o/:orgId/w/:workspaceId", lazy: () => import("./WorkspaceRoute") },
      { path: "p/:workspaceId", lazy: () => import("../ui/PersonalEditor") },
      { path: "o/:orgId/settings", lazy: async () => ({ Component: (await import("../ui/OrgSettings")).OrgSettings }) },
      { path: "*", element: <NotFound /> },
    ],
  },
];
