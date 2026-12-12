# ETHER

Free collaborative workspace: a real-time document editor with history, saved Gemini chats, organisation roles
and files. Runs on the Cloudflare free plan (one Worker, D1, Durable Objects) with Google sign-in and the free Gemini API
tier. Claude, GPT and Stitch appear as "coming soon". Setup: [docs/SETUP.md](docs/SETUP.md). Architecture:
[docs/architecture/ETHER_Architecture_v1.1.md](docs/architecture/ETHER_Architecture_v1.1.md), API and route
contracts: [docs/CONTRACTS.md](docs/CONTRACTS.md), who owns what: [docs/ASSIGNMENTS.md](docs/ASSIGNMENTS.md).

## Structure
```
apps/web            Astro + React (Vite, TypeScript strict), pnpm workspace package @ether/web
  src/pages           static pages: landing, login, /app shell, dev-only /dev/*
  src/styles          tokens.css (design variables), base.css, fonts.css
  src/app/components  presentational components, one CSS Module each (props only, no data fetching)
  src/app/features    workspace, ai, history (data and behaviour)
  src/app/ui          app shell and screens: home, organisations, settings, projects, files, Gemini chat
  src/app/lib         API client, mock backend, query setup, collaboration provider
  playwright/         e2e tests (overflow, axe, keyboard), static server
  lighthouse/         Lighthouse CI config and the JS size budget script
apps/edge           Cloudflare Worker (Hono, D1/Drizzle, Durable Objects); src/ai/prompts = prompt text
packages/shared     roles, permissions, Zod schemas
prototype/          the original HTML prototype (reference only)
```

## Commands
Node 22+ and pnpm 10. Run from the repository root unless noted.
```
pnpm install
pnpm dev:web                 # http://localhost:4321
pnpm dev:edge                # http://localhost:8787 (web proxies /api to it)
pnpm typecheck               # astro check + tsc
pnpm test                    # unit tests (vitest) in every package
```
In `apps/web`:
```
pnpm test:e2e                # Playwright: overflow, axe, keyboard (builds with mocks, then serves dist-e2e)
pnpm test:lh                 # build, then Lighthouse CI on / and /login/ (lighthouse/lighthouserc.cjs)
pnpm size                    # build, then fail if /app shell JS exceeds 150 KB gzip (editor chunk excluded)
```
First e2e run on a machine: `pnpm exec playwright install chromium`. Set `CHROME_PATH` to use another Chrome
for Lighthouse. CI is wired separately in `.github/workflows`; call the commands above from there.

## Environment variables (names only)
- Web, build time: `PUBLIC_API_MOCK` (`1` serves the in-memory mock API instead of `/api`),
  `PUBLIC_E2E_PAGES` (`1` also builds the dev-only `/dev/*` pages; set by the e2e server only).
- Edge vars (`wrangler.jsonc`): `APP_ORIGIN`.
- Edge secrets (`wrangler secret put`, or `apps/edge/.dev.vars` locally, never committed):
  `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ENCRYPTION_KEY`.
- Tooling: `CHROME_PATH` (optional), `CI`.

## Dev workflow
1. UI work without the backend: `PUBLIC_API_MOCK=1 pnpm dev:web`. The real client (validation, errors, SSE)
   runs against a typed in-memory backend, so `/app` works with no edge and no sign-in.
2. Full stack: `pnpm dev:edge` in one terminal, `pnpm dev:web` in another (no mock flag).
3. Components: build them presentational, then check every state at `/dev/components` and the composed screen
   at `/dev/workspace`. These pages exist only under `astro dev`; production builds emit no `/dev/*` page.
4. Before pushing: `pnpm typecheck && pnpm test`, then in `apps/web` `pnpm test:e2e`.
5. Visual rule: the landing page and workspace shell must match `prototype/` within 0.5% of pixels at 1440 px.
   If the design changes on purpose, run `pnpm test:e2e:baselines` and commit the new PNGs with the change.

## Conventions
No `innerHTML`, inline scripts, external fonts or hotlinked images. Fonts are self-hosted, icons come from the
`public/icons.svg` sprite via `<Icon name="…" />`. Text contrast meets WCAG AA; every control is keyboard
reachable with a visible focus ring; motion respects `prefers-reduced-motion`.
