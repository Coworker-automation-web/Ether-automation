# @ether/web

Astro 7 + React 19 + TypeScript (strict). The app shell is one static page at `/app`; React Router handles
every `/app/*` URL in the browser. Contracts (routes, schemas, roles, close codes) come from `@ether/shared`
and `docs/CONTRACTS.md`; nothing here re-declares them.

```
pnpm dev                 # http://localhost:4321
pnpm typecheck           # astro check
pnpm test                # vitest (logic: API client, transport, SSE, orgs, history, AI flow)
pnpm test:e2e            # Playwright against a mock-API production build (visual, axe, keyboard, screens)
pnpm size                # build, then fail if the /app shell JS exceeds 150 KB gzip
```

## Two ways to run

| | `PUBLIC_API_MOCK=1` | unset (real edge) |
|---|---|---|
| Backend | in-memory mock inside the page (`src/app/lib/mock.ts`, `fake/`) | the Worker, via the dev proxy below |
| Sign-in | a demo Admin of "Ether Demo" is always signed in | Google sign-in |
| Collaboration | in-memory fake (one tab) | Yjs over `/api/ws/:id` (many tabs, many people) |

`PUBLIC_API_MOCK` is read at build/dev start (`import.meta.env`). The mock serves the same routes through the
same HTTP client, so the real transport code runs in both modes.

```
PUBLIC_API_MOCK=1 pnpm dev      # mock
pnpm dev                        # real edge (needs the edge running, see below)
```

Mock-only conveniences: `?mockRole=admin|executive|member|viewer` on any `/app` URL picks your role; role keys
that work on the join form are in `src/app/lib/fake/orgs.ts` (`MOCK_JOIN_KEYS`: member, viewer, expired,
exhausted, already a member); an organisation name containing `[fail]` makes creation fail. AI prompt triggers
(`[limit]`, `[daily]`, `[fail]`, `[midfail]`, `[xss]`, `[slow]`) are listed in `src/app/lib/fake/api.ts`.

## Real edge: the same-origin dev proxy

The browser must see the app and the API as **one origin**, because the edge:

- sets the session cookie `__Host-ether_session` (`Secure`, `HttpOnly`, `Path=/`, no `Domain`). It is only sent
  back to the origin that set it, and JavaScript never sees it (nothing in the web app reads or stores tokens);
- rejects unsafe requests and the WebSocket upgrade whose `Origin` header is not `APP_ORIGIN`
  (`apps/edge/wrangler.jsonc`: `http://localhost:4321`);
- serves the collaboration socket at `/api/ws/:workspaceId` and redirects sign-in back to `APP_ORIGIN`.

So the web dev server proxies `/api` to `wrangler dev` (`astro.config.mjs`):

```
browser ──► http://localhost:4321 (astro dev)
              ├─ /app, /login, assets            served by Astro
              └─ /api/**  (REST, SSE, WebSocket) proxied to http://localhost:8787 (wrangler dev)
```

`ws: true` is what forwards the WebSocket upgrade, and `changeOrigin` is off so `Origin` and `Host` arrive
unchanged. Set `EDGE_URL` if the Worker is not on `http://localhost:8787`. Always open the app at
`http://localhost:4321`, never at 8787.

### Steps

1. Secrets for local dev, in `apps/edge/.dev.vars` (git-ignored; never commit, never paste into logs):
   `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ENCRYPTION_KEY`. In the Google Cloud console add
   `http://localhost:4321/api/auth/google/callback` as an authorised redirect URI (the callback goes through the proxy).
2. Create the local database once: `pnpm --filter @ether/edge exec wrangler d1 migrations apply ether --local`.
3. `pnpm dev:edge` (Worker on 8787), then `pnpm dev:web` (Astro on 4321), with `PUBLIC_API_MOCK` unset.
4. Open `http://localhost:4321/login`, sign in, and open the Public Workspace in two tabs: edits and cursors sync.

`localhost` counts as a secure context in Chrome and Firefox, so the `Secure` cookie works over plain `http`.
Safari does not; use Chrome or Firefox for local sign-in.

### What the client does with the edge

- **401** anywhere sends the browser to `/login?next=<where you were>`. The login page reads `?error=`
  (`access_denied`, `invalid_state`, `auth_failed`, `email_unverified`) and shows our own copy for each; an unknown
  code gets a generic line and is never echoed. `next` is only forwarded if it is a same-site path.
- **404 means "no access"** (the edge never says whether something exists), and the screens say exactly that.
  **429** shows when to try again (`resetAt`).
- **Collaboration** (`src/app/lib/collab/`): reconnects with backoff (200 ms doubling, capped at 10 s, reset after
  the first sync) except on close codes **4401** (signed out), **4403** (no access), **4410** (removed) and
  **4413** (document too large), which stop and say why. **4409** (role changed) refetches `/api/me`, waits for it,
  then reconnects, so the socket and the UI agree on your role. Viewers get a read-only editor.
  A refused upgrade is a plain HTTP 401/403/404, which browsers report only as close 1006, so after a failed
  connect the transport probes `GET /api/workspaces/:id/history?limit=1` (same guard as the socket) to tell a lost
  session or lost access from a flaky network.
- **History**: list (paged), name a version, restore. The restored document arrives over the socket like any other
  edit; the "Before restore" version the server saves first is shown selected.
- **AI**: `POST /api/ai/generate` is a `text/event-stream` (`text`, `done`, `error` events). Text is previewed
  outside the document and inserted once, through the editor-schema allowlist, in one transaction. Limits and
  failures (`ai_limit_reached`, `daily_limit`, `ai_disabled`, `ai_region_blocked`, `ai_key_invalid`) each have their
  own state. AI keys are shown as their last four characters only.
- **Role keys**: the plaintext is shown once, in the dialog that minted it, and is never stored, listed or put in a
  cache or URL.

## Deploying

Production needs the same shape as the dev proxy: serve the app and route `/api/**` (including WebSocket upgrades) to
the Worker on the same origin, set the Worker's `APP_ORIGIN` to that origin, and answer unknown `/app/*` URLs with
`/app/index.html` (the single-page-application fallback). Build without `PUBLIC_API_MOCK`.

## Layout

```
src/pages/            Astro pages (landing, /login, /app shell)
src/app/components/   shared UI (Topbar, Avatar, Modal pieces, account menu)
src/app/features/     workspace/ (editor, canvas), history/, ai/, org/ (home, members, keys)
src/app/lib/          client/ (HTTP + mock), collab/ (Yjs transport), mock.ts, queries.ts, errors.ts, login.ts
playwright/           e2e + visual baselines captured from prototype/
lighthouse/           Lighthouse CI config and the shell size budget
```

Budgets and rules: the `/app` shell stays under 150 KB gzip (every screen and the editor are lazy chunks), no
`innerHTML`/`dangerouslySetInnerHTML`, no tokens, keys or document text in logs, mocks switchable by `PUBLIC_API_MOCK`.
