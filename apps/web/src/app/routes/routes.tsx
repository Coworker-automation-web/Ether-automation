import { Outlet, type RouteObject } from "react-router-dom";
import { Shell } from "../ui/Shell";
import { AiRoute } from "../ui/Chat";
import { Files } from "../ui/Files";
import { Home } from "../ui/Home";
import { OrgSettings } from "../ui/OrgSettings";
import { Orgs } from "../ui/Orgs";
import { Projects } from "../ui/Projects";
import { NotFound, RouteError, RouteLoading } from "./boundaries";

/**
 * Paths under /app: home, orgs, org settings, projects, files, ai/:model[/:chatId], o/:orgId/w/:workspaceId
 * (organisation workspace) and p/:workspaceId (private workspace). The two editors load lazily, so the
 * editor and its libraries stay out of the first load.
 */
export const routes: RouteObject[] = [
  {
    path: "/app",
    element: <Shell />,
    errorElement: <RouteError />,
    hydrateFallbackElement: <RouteLoading />,
    children: [
      { index: true, element: <Home /> },
      { path: "orgs", element: <Orgs /> },
      { path: "projects", element: <Projects /> },
      { path: "files", element: <Files /> },
      { path: "ai", element: <Outlet />, children: [
        { index: true, element: <AiRoute /> },
        { path: ":model", element: <AiRoute /> },
        { path: ":model/:chatId", element: <AiRoute /> },
      ] },
      { path: "o/:orgId/w/:workspaceId", lazy: () => import("./WorkspaceRoute") },
      { path: "p/:workspaceId", lazy: () => import("../ui/PersonalEditor") },
      { path: "o/:orgId/settings", element: <OrgSettings /> },
      { path: "*", element: <NotFound /> },
    ],
  },
];
