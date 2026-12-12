import { describe, expect, it } from "vitest";
import { serveSite } from "../src/site";

function assets(files: Record<string, string>) {
  return {
    async fetch(req: Request): Promise<Response> {
      const path = new URL(req.url).pathname;
      const body = files[path];
      return body === undefined ? new Response("nope", { status: 404 }) : new Response(body, { headers: { "content-type": "text/html" } });
    },
  };
}
const get = (path: string) => new Request(`https://ether.example${path}`);

describe("serveSite", () => {
  const env = { ASSETS: assets({ "/": "landing", "/login/": "login", "/app/": "app shell", "/favicon.svg": "svg" }) };

  it("serves static files with strict headers", async () => {
    const res = await serveSite(get("/login/"), env);
    expect(await res.text()).toBe("login");
    expect(res.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
  });

  it("answers unknown /app paths with the app page, so deep links and reloads work", async () => {
    for (const p of ["/app", "/app/orgs", "/app/ai/gemini/chat-1", "/app/o/x/w/y"]) {
      const res = await serveSite(get(p), env);
      expect(await res.text(), p).toBe("app shell");
    }
  });

  it("does not turn other unknown paths into pages", async () => {
    expect((await serveSite(get("/nothing"), env)).status).toBe(404);
    expect((await serveSite(get("/application"), env)).status).toBe(404);
  });

  it("refuses writes and is a clean 404 when no assets are bound", async () => {
    expect((await serveSite(new Request("https://ether.example/", { method: "POST" }), env)).status).toBe(405);
    expect((await serveSite(get("/"), {})).status).toBe(404);
  });
});
