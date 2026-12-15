# ETHER deploy guide

One domain, two parts: **Pages** serves `apps/web` at `https://<domain>/`, a **Worker** (`ether-edge`) serves `https://<domain>/api/*` (incl. WebSockets). Same origin means cookies work and no CORS is needed.

## 1. One-time setup (you)
1. `wrangler login`, then `wrangler d1 create ether` -> copy the `database_id`.
2. Cloudflare: create a **Pages** project for `apps/web`; add a **Worker route** `<domain>/api/*` -> `ether-edge`.
3. Google Cloud: OAuth client (Web). Redirect URIs: `https://<domain>/api/auth/google/callback` and `http://localhost:8787/api/auth/google/callback`.
4. GitHub -> Settings -> Secrets and variables -> Actions:
   - **Secrets:** `CLOUDFLARE_API_TOKEN` (Workers, D1, Pages edit), `CLOUDFLARE_ACCOUNT_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `ENCRYPTION_KEY` (`openssl rand -base64 32`), optional `GEMINI_API_KEY` (shared platform AI key; without it AI works only for orgs that add their own key).
   - **Variables:** `D1_DATABASE_ID`, `APP_ORIGIN` (`https://<domain>`, no trailing slash).
5. Push to `main`. `deploy.yml` runs typecheck + tests, applies D1 migrations, sets secrets, deploys the Worker and the site.

Secrets live only in GitHub and Cloudflare. Never put them in `wrangler.jsonc`, code or logs.

## 2. Local run
`pnpm install && pnpm --filter @ether/edge dev` (port 8787) and `pnpm --filter @ether/web dev`. Local secrets go in `apps/edge/.dev.vars` (git-ignored).

## 3. Smoke test after deploy
Sign in with Google -> create org -> mint a key -> join from a second account/browser -> type in the Public Workspace from both -> name a version -> restore it -> generate with AI -> remove the member (their tab closes, they get 404).

## 4. Rollback
- **Worker:** `wrangler rollback` (or redeploy a previous commit via Actions -> re-run an older run). Durable Object data is untouched.
- **Pages:** Dashboard -> Pages -> Deployments -> "Rollback to this deployment".
- **D1:** migrations are forward-only. Write a new migration that undoes a change; never edit an applied one. Before risky migrations: `wrangler d1 export ether --remote --output backup.sql`. D1 Time Travel restores the last 30 days: `wrangler d1 time-travel restore ether --timestamp <ISO>`.
- **DO classes:** never rename or delete `WorkspaceRoom`/`QuotaGuard` without a `migrations` entry.

## 5. ENCRYPTION_KEY rotation
The key encrypts org AI provider keys (`ai_keys`, AES-GCM). There is no key-id column, so rotation is by re-entry:
1. Generate a new key. Update the GitHub secret `ENCRYPTION_KEY` and redeploy (this overwrites the Worker secret).
2. Old ciphertext no longer decrypts. Orgs see `ai_key_invalid`; each admin re-enters their provider key in Org settings (or `DELETE` then `PUT /api/orgs/:id/ai-keys`).
3. To avoid the gap, notify admins first. Optionally clear old rows: `wrangler d1 execute ether --remote --command "DELETE FROM ai_keys"`.
Nothing else uses this key. Sessions and role keys are hashed, not encrypted.
Rotate immediately if the key may have leaked; also rotate provider keys held in `ai_keys`.

## 6. Other rotations
- `GOOGLE_CLIENT_SECRET`: update in Google, update the GitHub secret, redeploy.
- `GEMINI_API_KEY`: update the secret, redeploy.
- Sign out everyone: `wrangler d1 execute ether --remote --command "DELETE FROM sessions"`.

## 7. Free-tier budget (D1 writes)
Rows written by user action. Nothing is written to D1 per keystroke or per request on hot paths.

| Action | D1 rows written |
|---|---|
| Typing / cursors / presence | 0 (Durable Object SQLite, buffered, ~1 write per >=5 s of activity) |
| Any authenticated request | 0; session expiry is extended at most once per 10 min per user (1 row) |
| Sign in | 1-2 (session, user upsert); expired sessions purged with 1% probability |
| Create org | 3 (org, membership, Public Workspace) |
| Mint / revoke role key | 1 |
| Join with key | 3 (key use, membership, audit) |
| Role change / remove / transfer | 1-3 + audit |
| Auto snapshot | at most 1 batch (snapshot, data, prune, optional audit) per >=5 min of active editing |
| Named version / restore | 2-4 (snapshot, data, audit; restore adds a pre-restore snapshot) |
| AI request | 0 (quota counted in the QuotaGuard DO); usage flushed to `ai_usage` in one batch every 10 min |
| AI summary | 2 (status flip, result) |
| Upload | 3 |

Limits to watch (Workers Free): 100k requests/day, D1 100k rows written/day, 5M read/day, DO SQLite 100k rows written/day. A pilot of tens of users is far inside these. Rate-limit counters (auth 20/min, join 10/10 min) cost DO writes, not D1.
