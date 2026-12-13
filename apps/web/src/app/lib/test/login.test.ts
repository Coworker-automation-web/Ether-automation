import { describe, expect, it } from "vitest";
import { API_ROUTES } from "@ether/shared";
import {
  isSafeNextPath,
  LOGIN_ERROR_CODES,
  loginErrorMessage,
  loginUrl,
  readLoginQuery,
  signInHref,
} from "../login";

const authStart = API_ROUTES.find((r) => r.action === "auth.start")?.path ?? "";

describe("loginErrorMessage", () => {
  it("has its own copy for every code the edge can send", () => {
    const seen = new Set<string>();
    for (const code of LOGIN_ERROR_CODES) {
      const message = loginErrorMessage(code);
      expect(message, code).toBeTruthy();
      seen.add(message ?? "");
    }
    expect(seen.size).toBe(LOGIN_ERROR_CODES.length);
  });

  it("says nothing without an error", () => {
    expect(loginErrorMessage(null)).toBeNull();
    expect(loginErrorMessage("")).toBeNull();
  });

  it("never echoes a code it does not know", () => {
    const hostile = "<img src=x onerror=alert(1)>";
    const message = loginErrorMessage(hostile);
    expect(message).toBe("We couldn't sign you in. Please try again.");
    expect(message).not.toContain("<");
    expect(loginErrorMessage("constructor")).toBe(message);
    expect(loginErrorMessage("__proto__")).toBe(message);
  });
});

describe("isSafeNextPath", () => {
  it("accepts in-app paths, with a query or hash", () => {
    expect(isSafeNextPath("/app")).toBe(true);
    expect(isSafeNextPath("/app/o/o1/w/w1?mockRole=viewer")).toBe(true);
    expect(isSafeNextPath("/app/o/o1/settings#keys")).toBe(true);
  });

  it("rejects anything that could leave the site or is not a path", () => {
    for (const bad of [
      "",
      "app",
      "//evil.example/app",
      "/\\evil.example",
      "https://evil.example",
      "javascript:alert(1)",
      "/app\nSet-Cookie: x=1",
      "/app\u0000",
      "/app\u007f",
    ]) {
      expect(isSafeNextPath(bad), JSON.stringify(bad)).toBe(false);
    }
    expect(isSafeNextPath(null)).toBe(false);
    expect(isSafeNextPath(undefined)).toBe(false);
  });

  it("rejects API paths and the login page itself", () => {
    expect(isSafeNextPath("/api/me")).toBe(false);
    expect(isSafeNextPath("/api")).toBe(false);
    expect(isSafeNextPath("/api/auth/google?next=/app")).toBe(false);
    expect(isSafeNextPath("/login")).toBe(false);
    expect(isSafeNextPath("/login?error=auth_failed")).toBe(false);
    expect(isSafeNextPath("/apple")).toBe(true);
    expect(isSafeNextPath("/login-help")).toBe(true);
  });

  it("enforces the 200 character limit", () => {
    expect(isSafeNextPath(`/${"a".repeat(199)}`)).toBe(true);
    expect(isSafeNextPath(`/${"a".repeat(200)}`)).toBe(false);
  });
});

describe("urls", () => {
  it("loginUrl carries a safe return path, encoded", () => {
    expect(loginUrl("/app/o/o1/w/w1")).toBe("/login?next=%2Fapp%2Fo%2Fo1%2Fw%2Fw1");
    expect(loginUrl("/app?a=1&b=2")).toBe("/login?next=%2Fapp%3Fa%3D1%26b%3D2");
  });

  it("loginUrl drops an unsafe or missing return path", () => {
    expect(loginUrl(null)).toBe("/login");
    expect(loginUrl("//evil.example")).toBe("/login");
    expect(loginUrl("/login")).toBe("/login");
  });

  it("signInHref starts from the contract's auth.start path", () => {
    expect(authStart).toBe("/api/auth/google");
    expect(signInHref(authStart, null)).toBe("/api/auth/google");
    expect(signInHref(authStart, "/app/o/o1/w/w1")).toBe("/api/auth/google?next=%2Fapp%2Fo%2Fo1%2Fw%2Fw1");
    expect(signInHref(authStart, "https://evil.example")).toBe("/api/auth/google");
  });

  it("a return path survives the round trip through the login page", () => {
    const next = "/app/o/o1/w/w1?mockRole=viewer&x=a b";
    const query = new URL(loginUrl(next), "http://localhost").search;
    expect(readLoginQuery(query).next).toBe(next);
  });
});

describe("readLoginQuery", () => {
  it("reads the error and a safe next", () => {
    expect(readLoginQuery("?error=access_denied&next=%2Fapp")).toEqual({ error: "access_denied", next: "/app" });
  });

  it("drops an unsafe next and tolerates an empty query", () => {
    expect(readLoginQuery("?next=%2F%2Fevil.example")).toEqual({ error: null, next: null });
    expect(readLoginQuery("")).toEqual({ error: null, next: null });
  });
});
