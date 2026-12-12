# ETHER contracts

Everything below is exported from **`@ether/shared`** (`packages/shared/src`) and enforced by tests. Build against the exports, not against this page: if the two ever disagree, the code wins and a test fails (`apps/edge/test/docs.contracts.test.ts` checks that this page mentions every action, error code, route and close code).

**Rules for every agent**
- Never re-implement a permission check. Web and edge both call `can()`; the registry derives server guards from it.
- Never send or trust an org/workspace id on its own. The server resolves scope from the caller's membership row.
- Every non-2xx JSON body is `{ "error": { "code", "message", "resetAt"? } }` (`apiErrorSchema`). Branch on `code`, never on `message`.
- Zod schemas in `schemas.ts` are the request/response shapes. Timestamps are Unix **seconds**. Fields are camelCase, except snapshot list items, which are snake_case (`summary_status`, `created_at`) by spec.
- Adding a route: add it to `API_ROUTES` (shared) **and** `apps/edge/src/routes/_registry.ts`. Anything mounted outside the registry fails CI.

## Roles
`ROLES = admin > executive > member > viewer` (`roleAtLeast`). Exactly one Admin per org. Role keys grant `member` (default) or `viewer` only (`KEY_ROLES`), never admin/executive. `canChangeRole`, `canRemoveMember`, `canTransferAdmin` encode the membership invariants (Admin changes only non-admins to non-admin roles; the sole Admin cannot be removed; transfer goes to an existing Executive).

## Permissions: `can(role, action, ctx)` and the route table
`role` is the caller's **current** role in the org (`null` = not an active member). Fails closed. Personal workspaces are owner-only (`ctx.workspaceScope: "personal"`, `ctx.isOwner`); AI-key management reaches an executive only with `ctx.aiKeyDelegated`.

| Action | Rule | Routes |
|---|---|---|
| `auth.start` | public | `GET /api/auth/google` |
| `auth.callback` | public | `GET /api/auth/google/callback` |
| `auth.logout` | session | `POST /api/auth/logout` |
| `me.read` | session | `GET /api/me` |
| `profile.update` | self | `PATCH /api/profile` |
| `org.create` | session | `POST /api/orgs` |
| `org.join` | session | `POST /api/orgs/join` |
| `members.list` | org ≥ viewer | `GET /api/orgs/:orgId/members` |
| `member.remove` | org ≥ admin | `DELETE /api/orgs/:orgId/members/:userId` |
| `role.change` | org ≥ admin | `PATCH /api/orgs/:orgId/members/:userId/role` |
| `admin.transfer` | org ≥ admin | `POST /api/orgs/:orgId/admin/transfer` |
| `key.list` | org ≥ admin | `GET /api/orgs/:orgId/keys` |
| `key.mint` | org ≥ admin | `POST /api/orgs/:orgId/keys` |
| `key.revoke` | org ≥ admin | `DELETE /api/orgs/:orgId/keys/:keyId` |
| `aikey.manage` | org ≥ admin, or executive with AI-key delegation | `GET` `PUT` `DELETE /api/orgs/:orgId/ai-keys`, `POST /api/orgs/:orgId/ai-keys/test` |
| `publicWorkspace.read` | org ≥ viewer | `GET /api/orgs/:orgId/public-workspace` |
| `publicWorkspace.upload` | org ≥ member | `POST /api/orgs/:orgId/public-workspace/uploads` |
| `personal.list` | session | `GET /api/personal/workspaces` |
| `personal.create` | session | `POST /api/personal/workspaces` |
| `ws.connect` | workspace read (any member) | `GET /api/ws/:workspaceId` |
| `history.list` | workspace read (any member) | `GET /api/workspaces/:workspaceId/history` |
| `name-version` | workspace edit (member+) | `POST /api/workspaces/:workspaceId/history` |
| `restore` | workspace edit (member+) | `POST /api/workspaces/:workspaceId/history/:snapshotId/restore` |
| `ai.run` | workspace edit (member+) | `POST /api/ai/generate` (workspace id in body) |
| `ai.summarize` | workspace edit (member+) | `POST /api/ai/summarize` (workspace id in body) |
| `ai.usage` | session | `GET /api/ai/usage` |
| `chat.list` | session (own chats) | `GET /api/chats` |
| `chat.create` | session | `POST /api/chats` |
| `chat.read` | session (own chats) | `GET /api/chats/:chatId/messages` |
| `chat.delete` | session (own chats) | `DELETE /api/chats/:chatId` |
| `chat.send` | session (own chats) | `POST /api/chats/:chatId/messages` |
| `files.list` | session (files of your organisations) | `GET /api/files` |
| `files.download` | session (files of your organisations) | `GET /api/files/:uploadId/download` |

Plus `GET /api/health` (public, unauthenticated, infra only).

**A denial becomes a status like this** (verified for every route by `routes.permissions.test.ts`):
- not signed in → **401** `unauthenticated`
- active member whose role is too low → **403** `forbidden`
- not an active member of that org (never joined, other org, removed), or someone else's personal workspace → **404** `not_found`, identical to a missing resource, so ids cannot be probed
- unsafe method or WebSocket upgrade with a missing/foreign `Origin` → **403** `bad_origin`, checked before the session
- a route that is declared but not built yet answers **501** (code `internal`) once the guards have passed

The UI may hide controls with `can()`; that is a convenience, never the enforcement.

## Errors: code → HTTP status (`ERROR_STATUS`, `httpStatusFor`, `errorBody`)
| Status | Codes |
|---|---|
| 400 | `validation`, `key_invalid`, `ai_key_invalid` |
| 401 | `unauthenticated` |
| 403 | `forbidden`, `bad_origin`, `ai_disabled`, `ai_region_blocked` |
| 404 | `not_found` |
| 409 | `conflict`, `already_member`, `last_admin` |
| 410 | `key_expired`, `key_exhausted` |
| 413 | `payload_too_large` |
| 422 | `invalid_transfer_target` |
| 429 | `rate_limited`, `ai_limit_reached` (both carry `resetAt`; `Retry-After` on HTTP) |
| 500 | `internal` |
| 503 | `daily_limit` (carries `resetAt`, 00:00 UTC) |

Malformed, unknown and revoked role keys all answer `key_invalid` (no enumeration).

## Request/response details (built routes)
- **Sign-in:** `GET /api/auth/google[?next=/path]` redirects to Google (PKCE S256, state, nonce in a 10-minute `__Host-ether_oauth` cookie). The callback always ends in a 302: success to `APP_ORIGIN` + `next` (same-site paths only, default `/app`); failure to `/login?error=<code>` with `code` one of `access_denied`, `invalid_state`, `auth_failed`, `email_unverified`. Missing server config is a JSON 500 `internal`. `POST /api/auth/logout` is 204.
- **`PATCH /api/profile`** body `{name}` returns `{user}` (`updateProfileResponseSchema`). It only ever changes the session's own user.
- **`PATCH /api/orgs/:orgId/members/:userId/role`** body `{role, aiKeyDelegated?}`: `role` is always sent; `aiKeyDelegated` applies to executives only (omit = keep; reset to false for any other role). Members carry `aiKeyDelegated`. Targeting the Admin answers 409 `last_admin`; so does removing the Admin (`DELETE .../members/:userId`, 204).
- **`POST /api/orgs/:orgId/admin/transfer`** body `{toUserId}`: the target must be another active Executive, else 422 `invalid_transfer_target`. The old Admin becomes an Executive.
- **`POST /api/orgs/join`** checks in this order: unknown/malformed/revoked key → `key_invalid`; already an active member → `already_member` (key not consumed); expired → `key_expired`; used up → `key_exhausted`. A removed member may rejoin with a fresh key. Creating an org is 201; minting a key is 201 and the only time the plaintext is sent (`Cache-Control: no-store`); revoking is 204 and idempotent.
- **Uploads** (`POST /api/orgs/:orgId/public-workspace/uploads`): `multipart/form-data`, field `file` (required), `visibility` = `private` (default) | `published`. Allowed types, checked against the file's bytes: PNG, JPEG, GIF, WebP, PDF, and UTF-8 `text/plain|markdown|csv`. Larger than `MAX_UPLOAD_BYTES` → 413; wrong or disallowed type → 400 `validation`. JSON bodies over 16 KB → 413.
- Personal workspaces: at most 50 per user (409 `conflict` beyond that).

## Sessions and Origin
Cookie `__Host-ether_session` (HttpOnly, Secure, SameSite=Lax, 30 days, sliding). Same origin for web and API. Every `POST`/`PUT`/`PATCH`/`DELETE` and every WebSocket upgrade must carry `Origin` equal to the site origin; the browser does this on its own.

## AI stream: `POST /api/ai/generate` → SSE (`SSE_HEADERS`, `formatSseEvent`)
Grammar: zero or more `text` events, then exactly one terminal `done` **or** `error`. Each event is `event: <name>\ndata: <one-line JSON>\n\n`.
- `event: text` → `{ "text": string }` (`sseTextDataSchema`)
- `event: done` → `{ "route"?: string, "usage"?: { tokensIn, tokensOut } }` (`sseDoneDataSchema`)
- `event: error` → the same `{ error: { code, message, resetAt? } }` body as HTTP (`sseErrorDataSchema`)

Failures before the stream starts (auth, validation, limits) are ordinary JSON errors with the HTTP status. `agent` is a named route (`AI_AGENTS`), never a model id. Prompt ≤ `MAX_PROMPT_CHARS` (8000).

## WebSocket: `GET /api/ws/:workspaceId` (`wsPath`)
Upgrade with the same session cookie and a valid `Origin`. The Worker authorises (`ws.connect`), **deletes any client-supplied `x-ether-*` headers**, then forwards `ROOM_HEADERS` to the room: `x-ether-user-id`, `x-ether-role` (`RoomRole` = a role, or `owner` for a personal workspace), `x-ether-workspace-id`. The room trusts them completely. Viewers receive updates and presence, but their document updates are dropped (`canWriteRoom`).

Close codes (`WS_CLOSE`): `4401` unauthenticated, `4403` forbidden, `4410` membership removed while connected, `4409` role changed (reconnect to pick up the new access), `4413` a message (> 1 000 000 bytes) or the document (> 1 500 000 bytes) is too large. Do **not** auto-reconnect on 4401, 4403, 4410 or 4413 (4413 would resend the same data).

**Framing** is standard y-protocols as spoken by `y-websocket`: byte 0 = `0` sync (step1/step2/update) or `1` awareness. The room sends sync step 1 on connect, answers step 1 with step 2, and echoes awareness to everyone including the sender (y-websocket treats traffic as a heartbeat). A socket may only publish awareness for client ids it owns (at most 4, state ≤ 2048 chars); presence of a closing socket is removed for the others. Text frames and unknown message types are ignored. A connected user is re-checked against D1 about every 5 minutes as a backstop; a removed user is closed with `4410`, a changed role with `4409`.

## History: snapshots and restore
- `GET /api/workspaces/:workspaceId/history?limit=&before=` → `{ snapshots, nextCursor }` newest first (`historyQuerySchema`, default 30, max 100). Pass `nextCursor` back as `before`; it is `null` on the last page. Items are snake_case (`summary_status`, `created_at`).
- Auto snapshots are taken by the room, only when the document changed: not sooner than 5 minutes after the previous one, after 30 s without edits, and at the latest 30 minutes after the first unsaved edit. Kept per workspace: 30 `auto`, 20 `pre_restore`; `named` versions are kept (max 200). Bytes are gzip of the Yjs state; larger than `MAX_BLOB_BYTES` (1 800 000) is skipped (named → 413 `payload_too_large`).
- `POST .../history` `{ title }` → 201 `{ snapshot }` (kind `named`). 409 `conflict` at the cap of 200 or while another save is running.
- `POST .../history/:snapshotId/restore` → `{ restoredSnapshotId, preRestoreSnapshotId }`. A `pre_restore` snapshot of the live document is taken **first** (if it cannot be stored, nothing changes: 413). The live `content` fragment is then replaced in one Yjs transaction, so connected clients receive it as an ordinary update over the socket; the `canvas` map is left untouched. A snapshot of another workspace is 404.

## AI (`POST /api/ai/generate`, `POST /api/ai/summarize`, `GET /api/ai/usage`)
- Key: the organisation's key (AES-GCM, `ENCRYPTION_KEY`) if it has one, else the platform key. No key at all → 403 `ai_disabled`. An unusable stored key → 400 `ai_key_invalid`.
- Before the stream starts (all JSON errors): `ai_region_blocked` (platform key only, by `cf.country`), `ai_limit_reached` 429 with `resetAt` (your daily quota; the organisation's quota applies to the platform key only), `daily_limit` 503 with `resetAt` = 00:00 UTC (the shared key's pool, also set when the provider reports its quota spent). The reservation is atomic and is refunded when nothing was delivered.
- After the stream starts, failures are an SSE `error` event followed by close. Closing the connection aborts the upstream request.
- `POST /api/ai/summarize` `{ workspaceId, snapshotId }` → `{ summary, summary_status }`. The snapshot must belong to that workspace (else 404). Answers at once with `pending` (or the stored `done` summary); the summary is written in the background (`none|failed → pending → done|failed`). Poll history to see it.
- `GET /api/ai/usage[?orgId=]` → `aiUsageResponseSchema`; `orgGenerations` only when `orgId` is one of the caller's active memberships (else 404).
- Quotas (placeholders, `ai/config.ts`): 15 generations and 60 summaries per user per day, 150 generations per organisation per day (platform key), plus a shared daily pool.

## Saved chats (`/api/chats`)
Chats belong to one person (no org, no workspace). Every chat route scopes by the session's user inside the query, so another person's chat id answers 404 like a missing one. Only `gemini` exists today (`CHAT_MODELS`); `AI_MODEL_FAMILIES` lists Claude, GPT and Stitch as `available: false` for the UI's "coming soon" state, and the API refuses them (400 `validation`).
- `GET /api/chats` → `{ chats }` newest first (max `MAX_CHATS_PER_USER` = 100). `POST /api/chats` `{ model?, title? }` → 201 `{ chat }`; 409 `conflict` at the cap. `DELETE /api/chats/:chatId` → 204, idempotent.
- `GET /api/chats/:chatId/messages` → `{ chat, messages }` oldest first (max `MAX_MESSAGES_PER_CHAT` = 200).
- `POST /api/chats/:chatId/messages` `{ prompt, agent?, web? }` streams SSE exactly like `/api/ai/generate`. The server sends the latest turns of the chat to the model as history (at most 20 messages, 24 000 characters). The question is saved when the answer starts flowing and the answer when the stream ends; if the stream breaks or the client leaves, what was already delivered is kept. A failure before the stream starts saves nothing and refunds the quota. The first message retitles a chat still called "New chat". A full chat (200 messages) answers 409 `conflict`.
- Chats always use the platform key (so `ai_region_blocked` and the shared `daily_limit` pool apply) and a separate daily counter: 40 chat turns per user per day, 300 for the platform (`QUOTAS.userChatsPerDay`, `platformChatsPerDay`).

## Files (`/api/files`)
`GET /api/files` → `{ files }` (max 200, newest first): uploads in the Public Workspace of every organisation the caller is an **active** member of, only `published` ones plus the caller's own `private` ones. Each item adds `orgId`, `orgName`, `uploadedByName` and `mine`. `GET /api/files/:uploadId/download` answers the bytes with the stored (byte-checked) content type, `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and `Cache-Control: private, no-store`; a file the caller may not see is 404.

## Organisation AI keys (`/api/orgs/:orgId/ai-keys`)
`GET` → `{ keys: [{ provider, last4 }] }`. `PUT { provider, apiKey }` stores the key (ciphertext + iv + last four) and answers the same list shape. `DELETE` → 204 (idempotent). `POST .../test { provider?, apiKey? }` tests the typed key (not stored) or, without one, the stored key → `{ ok, message? }`; it never echoes provider text. The key itself is never returned by any route.

## Yjs document (`YJS`)
One `Y.Doc` per workspace. `Y.XmlFragment` named **`content`** holds the TipTap document (`YJS.TEXT_FRAGMENT`). The `Y.Map` named **`canvas`** is reserved for phase 4 canvas objects: do not use it yet (`YJS.CANVAS_MAP`).

## Limits and formats
- Role key: `ETH-XXXX-XXXX-XXXX-XXXX-XXXX`, Crockford base32 (`ROLE_KEY_REGEX`, `normalizeRoleKey`). Default 7 days (`ROLE_KEY_DEFAULT_EXPIRY_HOURS` = 168) and 1 use. Plaintext is shown once; only a hash is stored.
- Upload ≤ `MAX_UPLOAD_BYTES` (1 500 000). There is no object storage: uploads and snapshots live in D1.
- Ids are ULIDs (26 chars); schemas accept any 1–64 char string (`idSchema`).
