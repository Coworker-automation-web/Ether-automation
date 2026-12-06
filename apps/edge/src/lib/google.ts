import { fromBase64Url, randomSecret, toBase64Url } from "./crypto";

export const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
export const GOOGLE_JWKS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

export interface GoogleDeps {
  fetch: typeof fetch;
  /** Unix seconds. */
  now: () => number;
}

/** Internal failure; the message is for logs and tests only and is never shown to the user. */
export class GoogleError extends Error {
  constructor(readonly reason: string) {
    super(reason);
    this.name = "GoogleError";
  }
}

export interface GoogleProfile {
  sub: string;
  email: string;
  emailVerified: boolean;
  name: string;
  picture: string | null;
}

export async function pkceChallenge(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return toBase64Url(new Uint8Array(digest));
}

export const newPkceVerifier = (): string => randomSecret(32); // 43 chars, within RFC 7636's 43..128

export function buildAuthUrl(p: { clientId: string; redirectUri: string; state: string; nonce: string; challenge: string }): string {
  const u = new URL(GOOGLE_AUTH_URL);
  u.search = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: "code",
    scope: "openid email profile",
    state: p.state,
    nonce: p.nonce,
    code_challenge: p.challenge,
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  return u.toString();
}

async function fetchJson(deps: GoogleDeps, url: string, init?: RequestInit): Promise<{ body: unknown; headers: Headers }> {
  const res = await deps.fetch(url, { ...init, signal: AbortSignal.timeout(8000) });
  if (!res.ok) throw new GoogleError(`http_${res.status}`);
  const text = await res.text();
  if (text.length > 200_000) throw new GoogleError("response_too_large");
  try {
    return { body: JSON.parse(text), headers: res.headers };
  } catch {
    throw new GoogleError("bad_json");
  }
}

export async function exchangeCode(
  deps: GoogleDeps,
  p: { clientId: string; clientSecret: string; redirectUri: string; code: string; verifier: string },
): Promise<string> {
  const { body } = await fetchJson(deps, GOOGLE_TOKEN_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code: p.code,
      client_id: p.clientId,
      client_secret: p.clientSecret,
      redirect_uri: p.redirectUri,
      grant_type: "authorization_code",
      code_verifier: p.verifier,
    }),
  });
  const idToken = typeof body === "object" && body !== null ? (body as Record<string, unknown>).id_token : undefined;
  if (typeof idToken !== "string") throw new GoogleError("no_id_token");
  return idToken;
}

// ---- JWKS (cached per fetch implementation, refreshed at most once a minute on an unknown kid) ----

interface JwksCache {
  keys: Map<string, JsonWebKey>;
  expiresAt: number;
  fetchedAt: number;
}
const caches = new WeakMap<typeof fetch, JwksCache>();

async function loadJwks(deps: GoogleDeps): Promise<JwksCache> {
  const { body, headers } = await fetchJson(deps, GOOGLE_JWKS_URL);
  const list = typeof body === "object" && body !== null ? (body as { keys?: unknown }).keys : undefined;
  if (!Array.isArray(list)) throw new GoogleError("bad_jwks");
  const keys = new Map<string, JsonWebKey>();
  for (const k of list as Array<JsonWebKey & { kid?: string }>) {
    if (k && k.kty === "RSA" && typeof k.kid === "string") keys.set(k.kid, k);
  }
  const maxAge = Number(/max-age=(\d+)/.exec(headers.get("cache-control") ?? "")?.[1] ?? 3600);
  const now = deps.now();
  const cache = { keys, fetchedAt: now, expiresAt: now + Math.min(Math.max(maxAge, 60), 86_400) };
  caches.set(deps.fetch, cache);
  return cache;
}

async function signingKey(deps: GoogleDeps, kid: string): Promise<JsonWebKey> {
  let cache = caches.get(deps.fetch);
  if (!cache || cache.expiresAt <= deps.now()) cache = await loadJwks(deps);
  let key = cache.keys.get(kid);
  if (!key && deps.now() - cache.fetchedAt >= 60) key = (await loadJwks(deps)).keys.get(kid);
  if (!key) throw new GoogleError("unknown_kid");
  return key;
}

function parsePart(part: string): Record<string, unknown> {
  try {
    const v: unknown = JSON.parse(new TextDecoder().decode(fromBase64Url(part)));
    if (typeof v === "object" && v !== null && !Array.isArray(v)) return v as Record<string, unknown>;
  } catch {
    /* fall through */
  }
  throw new GoogleError("bad_jwt");
}

const LEEWAY_SECONDS = 60;

/** Verifies signature (RS256 against Google's JWKS) and the claims that matter; returns the profile. */
export async function verifyIdToken(deps: GoogleDeps, idToken: string, expect: { clientId: string; nonce: string }): Promise<GoogleProfile> {
  if (idToken.length > 8192) throw new GoogleError("jwt_too_large");
  const parts = idToken.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) throw new GoogleError("bad_jwt");
  const [h, p, s] = parts as [string, string, string];

  const header = parsePart(h);
  if (header.alg !== "RS256" || typeof header.kid !== "string") throw new GoogleError("bad_alg");

  const jwk = await signingKey(deps, header.kid);
  const key = await crypto.subtle.importKey("jwk", jwk, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  const valid = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, fromBase64Url(s), new TextEncoder().encode(`${h}.${p}`));
  if (!valid) throw new GoogleError("bad_signature");

  const c = parsePart(p);
  const now = deps.now();
  if (typeof c.iss !== "string" || !ISSUERS.has(c.iss)) throw new GoogleError("bad_iss");
  const aud = Array.isArray(c.aud) ? c.aud : [c.aud];
  if (!aud.includes(expect.clientId)) throw new GoogleError("bad_aud");
  if (aud.length > 1 && c.azp !== expect.clientId) throw new GoogleError("bad_azp");
  if (typeof c.exp !== "number" || c.exp + LEEWAY_SECONDS <= now) throw new GoogleError("expired");
  if (typeof c.iat !== "number" || c.iat - LEEWAY_SECONDS > now) throw new GoogleError("bad_iat");
  if (c.nonce !== expect.nonce) throw new GoogleError("bad_nonce");
  if (typeof c.sub !== "string" || c.sub.length === 0 || c.sub.length > 255) throw new GoogleError("bad_sub");
  if (typeof c.email !== "string" || !c.email.includes("@") || c.email.length > 320) throw new GoogleError("bad_email");

  const email = c.email;
  const name = typeof c.name === "string" && c.name.trim() ? c.name.trim() : email.split("@")[0]!;
  const picture = typeof c.picture === "string" && /^https:\/\//.test(c.picture) && c.picture.length <= 2048 ? c.picture : null;
  return {
    sub: c.sub,
    email,
    emailVerified: c.email_verified === true || c.email_verified === "true",
    name: name.slice(0, 80),
    picture,
  };
}
