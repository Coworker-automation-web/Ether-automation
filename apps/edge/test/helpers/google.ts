import { toBase64Url } from "../../src/lib/crypto";
import { GOOGLE_JWKS_URL, GOOGLE_TOKEN_URL } from "../../src/lib/google";

export const CLIENT_ID = "test-client.apps.googleusercontent.com";
export const CLIENT_SECRET = "test-secret";

const enc = new TextEncoder();
const b64 = (v: unknown) => toBase64Url(enc.encode(JSON.stringify(v)));

export interface FakeGoogle {
  fetch: typeof fetch;
  /** Mint an id_token like Google would. Claims override the defaults; `nonce` must match the flow. */
  idToken(claims: Record<string, unknown>, opts?: { kid?: string; alg?: string; key?: CryptoKey }): Promise<string>;
  /** Set the token the next /token call returns (and capture what was posted). */
  nextToken: string | null;
  tokenRequests: URLSearchParams[];
  jwksFetches: number;
  failToken: boolean;
}

export async function createFakeGoogle(now: () => number = () => Math.floor(Date.now() / 1000)): Promise<FakeGoogle> {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid: "k1", alg: "RS256", use: "sig" };

  const g: FakeGoogle = {
    nextToken: null,
    tokenRequests: [],
    jwksFetches: 0,
    failToken: false,
    fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url === GOOGLE_JWKS_URL) {
        g.jwksFetches++;
        return new Response(JSON.stringify({ keys: [jwk] }), { headers: { "cache-control": "public, max-age=3600" } });
      }
      if (url === GOOGLE_TOKEN_URL) {
        g.tokenRequests.push(new URLSearchParams(String(init?.body ?? "")));
        if (g.failToken || !g.nextToken) return new Response('{"error":"invalid_grant","error_description":"secret provider text"}', { status: 400 });
        return new Response(JSON.stringify({ id_token: g.nextToken, access_token: "never-used" }));
      }
      return new Response("unexpected", { status: 500 });
    }) as typeof fetch,
    async idToken(claims, opts = {}) {
      const t = now();
      const header = { alg: opts.alg ?? "RS256", kid: opts.kid ?? "k1", typ: "JWT" };
      const payload = {
        iss: "https://accounts.google.com",
        aud: CLIENT_ID,
        sub: "google-sub-1",
        email: "ada@example.com",
        email_verified: true,
        name: "Ada Lovelace",
        picture: "https://lh3.googleusercontent.com/a/ada",
        iat: t,
        exp: t + 3600,
        ...claims,
      };
      const data = `${b64(header)}.${b64(payload)}`;
      const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", opts.key ?? pair.privateKey, enc.encode(data));
      return `${data}.${toBase64Url(new Uint8Array(sig))}`;
    },
  };
  return g;
}

/** Cookie header from a response's Set-Cookie list (only name=value pairs, skipping cleared cookies). */
export function cookiesFrom(res: Response): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of res.headers.getSetCookie()) {
    const [pair, ...attrs] = line.split(";");
    const [name, ...rest] = pair!.split("=");
    const value = rest.join("=");
    if (attrs.some((a) => a.trim().toLowerCase() === "max-age=0") || value === "") delete out[name!.trim()];
    else out[name!.trim()] = value;
  }
  return out;
}
export const cookieHeader = (c: Record<string, string>) => Object.entries(c).map(([k, v]) => `${k}=${v}`).join("; ");
