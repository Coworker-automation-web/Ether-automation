/**
 * Sign-in helpers: where to send the browser, what the login page says when sign-in fails.
 *
 * No imports: the static login page bundles this file, and it must not pull in the app (or zod).
 * The only contract value it needs, the path that starts sign-in, is passed in by the caller,
 * which reads it from API_ROUTES.
 */

export const LOGIN_PATH = "/login";

/**
 * Failure codes the edge puts in /login?error=<code> (docs/CONTRACTS.md, "Sign-in").
 * TODO(shared): the codes live in docs/CONTRACTS.md and apps/edge only; move to @ether/shared.
 */
export const LOGIN_ERROR_CODES = ["access_denied", "invalid_state", "auth_failed", "email_unverified"] as const;
export type LoginErrorCode = (typeof LOGIN_ERROR_CODES)[number];

const LOGIN_ERROR_MESSAGES: Readonly<Record<LoginErrorCode, string>> = {
  access_denied: "Sign-in was cancelled. Continue with Google to try again.",
  invalid_state: "That sign-in link expired. Continue with Google to start again.",
  auth_failed: "We couldn't complete sign-in. Please try again.",
  email_unverified: "Your Google email isn't verified. Verify it with Google, then try again.",
};

const GENERIC_LOGIN_ERROR = "We couldn't sign you in. Please try again.";

function isLoginErrorCode(code: string): code is LoginErrorCode {
  return (LOGIN_ERROR_CODES as readonly string[]).includes(code);
}

/**
 * The sentence for `?error=`. Only the copy above is ever shown: a code we do not know gets the
 * generic line and the raw value is dropped, so the query string can never put text on the page.
 */
export function loginErrorMessage(code: string | null): string | null {
  if (code === null || code === "") return null;
  return isLoginErrorCode(code) ? LOGIN_ERROR_MESSAGES[code] : GENERIC_LOGIN_ERROR;
}

const MAX_NEXT_LENGTH = 200;

/**
 * A path the sign-in redirect may return to. This is a pre-check so we never send a value the edge
 * would discard; the edge applies its own same-site rule and stays the authority
 * (docs/CONTRACTS.md: same-site paths only, default /app). Mirrors it: starts with one "/", at most
 * 200 characters, no backslash or control characters, and not an API path.
 * TODO(shared): export the rule from @ether/shared so both sides use one definition.
 */
export function isSafeNextPath(value: string | null | undefined): value is string {
  if (typeof value !== "string" || value.length === 0 || value.length > MAX_NEXT_LENGTH) return false;
  if (!value.startsWith("/") || value.startsWith("//")) return false;
  for (let i = 0; i < value.length; i++) {
    const c = value.charCodeAt(i);
    if (c <= 0x1f || c === 0x7f || value[i] === "\\") return false;
  }
  const pathname = value.split(/[?#]/, 1)[0] ?? "";
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  // The login page is not somewhere to come back to.
  if (pathname === LOGIN_PATH || pathname.startsWith(`${LOGIN_PATH}/`)) return false;
  return true;
}

/** `/login`, carrying where the person was when it ended, if that is a safe place to return to. */
export function loginUrl(returnTo: string | null | undefined): string {
  return isSafeNextPath(returnTo) ? `${LOGIN_PATH}?next=${encodeURIComponent(returnTo)}` : LOGIN_PATH;
}

/** The sign-in start URL (`authStartPath` is the `auth.start` route), carrying `next` when it is safe. */
export function signInHref(authStartPath: string, next: string | null | undefined): string {
  return isSafeNextPath(next) ? `${authStartPath}?next=${encodeURIComponent(next)}` : authStartPath;
}

/** What the login page reads from its own query string. */
export function readLoginQuery(search: string): { readonly error: string | null; readonly next: string | null } {
  const params = new URLSearchParams(search);
  const next = params.get("next");
  return { error: params.get("error"), next: isSafeNextPath(next) ? next : null };
}
