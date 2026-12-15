# Final split

| Area | Owner |
|---|---|
| `packages/shared` (schemas, permissions, collab wire constants), `apps/edge` (Worker, DOs, D1, AI proxy, quota), `.github/workflows`, `docs/CONTRACTS.md`, `docs/DEPLOY.md` | Sonnet 5.5 |
| `apps/web` logic: editor, collab client, history/restore UI, AI output flow, API client, org screens | Antigravity Opus 4.6 |
| `apps/web` visual layer: tokens, components, CSS, states | Antigravity Flash |
| Cloudflare / Google / GitHub setup, domain, secrets | Chinmoy |

Rules
- Contract changes happen only in `packages/shared` + `docs/CONTRACTS.md` (a test keeps them in sync). Anyone needing a change reports it to the owner; no workarounds.
- Nobody edits another owner's area.
- Every change: `pnpm install --frozen-lockfile && pnpm typecheck && pnpm test && pnpm build`, and `pnpm audit --prod --audit-level high`.

Status
- Steps 1-3 done (auth/orgs, rooms/history/AI/quota, web wiring). Step 5 (e2e, security, docs) done. Step 4 (setup) and Step 6 (deploy + live test) open.
- No 501 stubs remain; no TODOs in edge or shared.

Later (after deploy): "sheet" workspace kind (small spreadsheets, school and shop templates).
