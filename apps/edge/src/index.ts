import { createApp } from "./app";
import type { Env } from "./env";
import { serveSite } from "./site";

export { WorkspaceRoom } from "./do/WorkspaceRoom";
export { QuotaGuard } from "./do/QuotaGuard";

const api = createApp();

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Response | Promise<Response> {
    const { pathname } = new URL(request.url);
    if (pathname === "/api" || pathname.startsWith("/api/")) return api.fetch(request, env, ctx);
    return serveSite(request, env);
  },
} satisfies ExportedHandler<Env>;
