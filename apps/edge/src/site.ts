import { errorBody } from "@ether/shared";

/**
 * Serves the built web app (Workers static assets) from the same origin as the API, so the session cookie
 * is first-party and no CORS is needed. Only `/app/*` falls back to the app page; every other unknown path is a 404.
 */

// The site loads only its own scripts, styles and fonts. Astro inlines small island bootstrap scripts, hence
// 'unsafe-inline' for scripts and styles. Profile pictures come from Google, so images allow https.
const SITE_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: https:",
  "font-src 'self'",
  "connect-src 'self' wss: ws:",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

export interface SiteEnv {
  ASSETS?: { fetch(request: Request): Promise<Response> };
}

function withSecurityHeaders(res: Response): Response {
  const out = new Response(res.body, res);
  out.headers.set("content-security-policy", SITE_CSP);
  out.headers.set("x-content-type-options", "nosniff");
  out.headers.set("x-frame-options", "DENY");
  out.headers.set("referrer-policy", "strict-origin-when-cross-origin");
  out.headers.set("strict-transport-security", "max-age=63072000; includeSubDomains");
  return out;
}

export async function serveSite(request: Request, env: SiteEnv): Promise<Response> {
  if (!env.ASSETS) {
    return Response.json(errorBody("not_found", "Not found"), { status: 404 });
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD" } });
  }
  const url = new URL(request.url);
  let res = await env.ASSETS.fetch(request);
  if (res.status === 404 && (url.pathname === "/app" || url.pathname.startsWith("/app/"))) {
    res = await env.ASSETS.fetch(new Request(new URL("/app/", url), request));
  }
  return withSecurityHeaders(res);
}
