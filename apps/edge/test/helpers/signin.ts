import { expect } from "vitest";
import type { Harness } from "./harness";
import { APP_ORIGIN } from "./world";

export interface Person { key: string; name: string; email: string; cookie: string; userId: string; token: string }

export const cookieValue = (setCookie: string[], name: string): string | undefined => setCookie.find((c) => c.startsWith(`${name}=`));

/** Start -> (fake) Google -> callback -> session. Returns the cookie and the raw Set-Cookie lines for inspection. */
export async function signInThroughGoogle(h: Harness, key: string, name: string) {
  const email = `${key}@example.com`;
  const start = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/auth/google?next=/app`, { redirect: "manual" });
  const location = new URL(start.headers.get("location")!);
  const state = location.searchParams.get("state")!;
  const nonce = location.searchParams.get("nonce")!;
  const flowLine = cookieValue(start.headers.getSetCookie(), "__Host-ether_oauth")!;
  await h.mf.dispatchFetch(`${APP_ORIGIN}/__test/google/token`, { method: "POST", body: JSON.stringify({ sub: `sub-${key}`, email, name, nonce }) });
  const cb = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/auth/google/callback?code=abc&state=${state}`, { redirect: "manual", headers: { cookie: flowLine.split(";")[0]! } });
  const sessionLine = cookieValue(cb.headers.getSetCookie(), "__Host-ether_session")!;
  expect(sessionLine).toBeTruthy();
  const cookie = sessionLine.split(";")[0]!;
  const me = await h.mf.dispatchFetch(`${APP_ORIGIN}/api/me`, { headers: { cookie } });
  const userId = ((await me.json()) as { user: { id: string } }).user.id;
  return { person: { key, name, email, cookie, userId, token: cookie.split("=")[1]! } as Person, flowLine, sessionLine, callback: cb, startRes: start, state, nonce };
}
