import react from "@astrojs/react";
import { defineConfig } from "astro/config";

// Dev only: the app is one static page at /app and React Router handles every /app/* URL in the
// browser, so a reload on a deep link must be answered with that page. Production hosts need the
// equivalent single-page-application fallback.
const appFallback = {
  name: "ether-app-fallback",
  configureServer(server) {
    server.middlewares.use((req, _res, next) => {
      const [path = "", query] = (req.url ?? "").split("?");
      if (path.startsWith("/app/")) req.url = query === undefined ? "/app" : `/app?${query}`;
      next();
    });
  },
};

// Dev only: the app and the edge must look like ONE origin to the browser (see README, "Real edge").
// The edge sets a __Host- session cookie, checks the Origin header of unsafe requests and of the
// collaboration socket against APP_ORIGIN (http://localhost:4321), and the socket lives at /api/ws/:id.
//  - `ws: true` forwards the WebSocket upgrade (without it the collaboration socket never connects).
//  - `changeOrigin` stays off so the browser's Origin and Host reach the edge unchanged.
const edge = { target: process.env.EDGE_URL ?? "http://localhost:8787", ws: true, changeOrigin: false };

export default defineConfig({
  integrations: [react()],
  server: { port: 4321 },
  vite: { plugins: [appFallback], server: { proxy: { "^/api(?:/|$)": edge } } },
});
