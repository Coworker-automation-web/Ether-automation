import { ApiError } from "./errors";
import { LOGIN_PATH } from "./login";

export interface SignOutDeps {
  readonly logout: () => Promise<void>;
  /** Drops every cached query: nothing from this session may outlive it in memory. */
  readonly clearCache: () => void;
  readonly goToLogin: (path: string) => void;
}

/**
 * Ends the session: asks the server to (the cookie is HttpOnly, so only the server can), then
 * forgets everything and leaves for /login with no return path. A 401 means the session is already
 * gone, which is what the person wanted, so it counts as success. Any other failure is thrown and
 * nothing is cleared: the session may still be live, and saying "signed out" would be false.
 */
export async function signOut(deps: SignOutDeps): Promise<void> {
  try {
    await deps.logout();
  } catch (err) {
    if (!(err instanceof ApiError && err.status === 401)) throw err;
  }
  deps.clearCache();
  deps.goToLogin(LOGIN_PATH);
}
