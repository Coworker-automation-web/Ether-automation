import type { Hono } from "hono";
import type { AppEnv } from "../../src/lib/rbac";
import { INFRA_ROUTES, ROUTES, routeKey, type RouteDecl } from "../../src/routes/_registry";

/** `METHOD /path` for every handler mounted on the app (middleware, registered as ALL, is skipped). */
export function mountedRouteKeys(app: Hono<AppEnv>): string[] {
  return app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path}`);
}

/** Routes mounted on the live app that the registry does not declare. Must always be empty. */
export function unregisteredRoutes(app: Hono<AppEnv>, registry: readonly RouteDecl[] = ROUTES): string[] {
  const declared = new Set(registry.map(routeKey));
  return mountedRouteKeys(app).filter((k) => !declared.has(k));
}

/** Registry entries the live app does not actually serve. Must always be empty. */
export function unmountedRoutes(app: Hono<AppEnv>, registry: readonly RouteDecl[] = ROUTES): string[] {
  const mounted = new Set(mountedRouteKeys(app));
  return registry.map(routeKey).filter((k) => !mounted.has(k));
}

export { INFRA_ROUTES };
