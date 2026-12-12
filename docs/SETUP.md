# Free setup guide

Ether runs on the Cloudflare **free plan** with Google sign-in and the **free Gemini API tier**. One Worker serves both
the website and the API, so there is a single URL and nothing to pay for. Claude, GPT and Stitch are shown as "coming
soon" in the app; Gemini is the only live model.

You need: a Cloudflare account, a Google account, and Node 22 with pnpm 10.

## 1. Create the database
```
cd apps/edge
pnpm exec wrangler login
pnpm exec wrangler d1 create ether
```
Copy the `database_id` it prints. Do not commit it: the deploy workflow reads it from the `D1_DATABASE_ID` variable and
replaces the `REPLACE_WITH_D1_ID` placeholder at deploy time. For a local deploy, edit `wrangler.jsonc` temporarily.

## 2. Google sign-in (free)
1. Open Google Cloud Console, **APIs & Services > Credentials**, and create an **OAuth client ID** of type *Web application*.
2. Add this authorised redirect URI (replace the host with your Worker URL, shown after the first deploy, for example
   `https://ether-edge.<your-subdomain>.workers.dev`):
   `https://<your-worker-host>/api/auth/google/callback`
3. Note the **Client ID** and **Client secret**. On the consent screen, add yourself as a test user until you publish the app.

## 3. Gemini key (free)
Create a key in **Google AI Studio** (aistudio.google.com/apikey). The free tier needs no card. It is used for the shared
chat and for organisations without a key of their own. Free quotas are small and Google can change them, so Ether
limits each person per day (40 chats and 15 generations) and shows a clear message when a limit is reached.

In some regions (EEA, UK, Switzerland) the free tier cannot be used with a shared platform key. People there can still use
Ether if their Admin adds an organisation key under **Organisation settings > Gemini API key**.

## 4. Secrets
Generate an encryption key and set the secrets. They are stored by Cloudflare and never go in the repository.
```
openssl rand -base64 32          # use the output as ENCRYPTION_KEY
cd apps/edge
pnpm exec wrangler secret put GOOGLE_CLIENT_ID
pnpm exec wrangler secret put GOOGLE_CLIENT_SECRET
pnpm exec wrangler secret put ENCRYPTION_KEY
pnpm exec wrangler secret put GEMINI_API_KEY
```
If the Worker does not exist yet, run step 5 first (secrets attach to a deployed Worker), then set the secrets.

## 5. Deploy
From the repository root:
```
pnpm install
pnpm --filter @ether/web build         # builds the site into apps/web/dist
cd apps/edge
pnpm exec wrangler d1 migrations apply ether --remote
pnpm exec wrangler deploy --var "APP_ORIGIN:https://<your-worker-host>"
```
`APP_ORIGIN` must be the exact https origin people open. Sign-in cookies and the cross-site request check depend on it.

Or use GitHub: set the secrets `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`,
`ENCRYPTION_KEY`, optionally `GEMINI_API_KEY`, and the variables `D1_DATABASE_ID` and `APP_ORIGIN`, then run the
**Deploy Ether** workflow by hand.

## 6. First sign-in
Open the site and choose **Continue with Google**. Create an organisation on the **Organisations** page; you become its
Admin. Create passkeys under **Organisation settings** to invite people (a passkey is shown once, so copy it).

## Free-plan limits worth knowing
- Workers Free: 100,000 requests per day. Durable Objects (SQLite) are included on the free plan.
- D1 Free: 5 million rows read and 100,000 rows written per day, 5 GB storage.
- Files are stored in D1 (no paid object storage), so uploads are capped at about 1.5 MB each.
- Gemini free tier: roughly 10 requests per minute and 1,500 per day for the shared key, subject to Google's changes.

## Try the interface without any backend
```
PUBLIC_API_MOCK=1 pnpm --filter @ether/web dev
```
This serves an in-memory demo (sign-in is skipped, chats get canned replies).
