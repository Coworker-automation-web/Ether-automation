import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../errors";
import { signOut } from "../session";

function deps(logout: () => Promise<void>) {
  const order: string[] = [];
  return {
    order,
    value: {
      logout: vi.fn(async () => {
        order.push("logout");
        await logout();
      }),
      clearCache: vi.fn(() => {
        order.push("clear");
      }),
      goToLogin: vi.fn((path: string) => {
        order.push(`go:${path}`);
      }),
    },
  };
}

describe("signOut", () => {
  it("logs out on the server, then clears the cache, then goes to /login with no return path", async () => {
    const d = deps(async () => undefined);
    await signOut(d.value);
    expect(d.order).toEqual(["logout", "clear", "go:/login"]);
  });

  it("treats a 401 as signed out already", async () => {
    const d = deps(async () => {
      throw new ApiError("unauthenticated", "Sign in", { status: 401 });
    });
    await signOut(d.value);
    expect(d.order).toEqual(["logout", "clear", "go:/login"]);
  });

  it("does not clear or leave when the server could not be reached: the session may still be live", async () => {
    const d = deps(async () => {
      throw new ApiError("internal", "offline", { status: 0 });
    });
    await expect(signOut(d.value)).rejects.toBeInstanceOf(ApiError);
    expect(d.value.clearCache).not.toHaveBeenCalled();
    expect(d.value.goToLogin).not.toHaveBeenCalled();
  });

  it("does not clear or leave on a server error", async () => {
    const d = deps(async () => {
      throw new ApiError("internal", "boom", { status: 500 });
    });
    await expect(signOut(d.value)).rejects.toMatchObject({ status: 500 });
    expect(d.value.goToLogin).not.toHaveBeenCalled();
  });

  it("rethrows a non-API failure untouched", async () => {
    const d = deps(async () => {
      throw new TypeError("bad");
    });
    await expect(signOut(d.value)).rejects.toBeInstanceOf(TypeError);
    expect(d.value.clearCache).not.toHaveBeenCalled();
  });
});
