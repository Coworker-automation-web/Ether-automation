import { Hono } from "hono";
import { secureHeaders } from "hono/secure-headers";
import { errorBody, httpStatusFor } from "@ether/shared";
import { isOriginAllowed } from "./lib/origin";
import type { AppEnv } from "./lib/rbac";
import { mountRoutes, ROUTES, type RouteDecl } from "./routes/_registry";

/**
 * Builds the Worker app. Kept free of Durable Object imports so Node tests can load it.
 * API routes come ONLY from the registry; do not call app.get/post/... here.
 */
export function createApp(routes: readonly RouteDecl[] = ROUTES): Hono<AppEnv> {
  const app = new Hono<AppEnv>();

  app.use(
    "*",
    secureHeaders({
      strictTransportSecurity: "max-age=63072000; includeSubDomains",
      xContentTypeOptions: "nosniff",
      xFrameOptions: "DENY",
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
    }),
  );

  // API responses are per-user and must never be stored by a browser cache or an intermediary.
  app.use("/api/*", async (c, next) => {
    await next();
    if (!c.res.headers.has("cache-control")) c.res.headers.set("cache-control", "no-store");
  });

  // Runs before every guard: a cross-site request is rejected before any session or D1 work.
  app.use("/api/*", async (c, next) => {
    if (!isOriginAllowed(c.req.raw, c.env.APP_ORIGIN)) {
      return c.json(errorBody("bad_origin", "Origin not allowed"), httpStatusFor("bad_origin"));
    }
    await next();
  });

  mountRoutes(app, routes);

  app.notFound((c) => c.json(errorBody("not_found", "Not found"), httpStatusFor("not_found")));
  // Never leak messages or stacks; log the error name only (messages can contain user data).
  app.onError((err, c) => {
    console.error("unhandled error", err instanceof Error ? err.name : "unknown");
    return c.json(errorBody("internal", "Something went wrong"), httpStatusFor("internal"));
  });

  return app;
}
