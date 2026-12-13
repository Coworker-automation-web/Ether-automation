import { ASSIGNABLE_ROLES, ROLES, ROLE_KEY_DEFAULT_EXPIRY_HOURS, ROLE_KEY_DEFAULT_MAX_USES, type Role } from "@ether/shared";
import { describe, expect, it } from "vitest";
import {
  canRevokeKey,
  checkJoinKey,
  checkOrgName,
  checkWorkspaceTitle,
  keyStatus,
  keyStatusLabel,
  keyUsage,
  memberActions,
  parseMintForm,
  roleLabel,
} from "./model";

const NOW = 1_800_000_000;

describe("memberActions", () => {
  it("lets only an Admin act, and never on themselves", () => {
    for (const actor of ROLES) {
      for (const target of ROLES) {
        const actions = memberActions(actor, { role: target }, false);
        if (actor !== "admin") {
          expect(actions, `${actor} on ${target}`).toEqual({
            assignableRoles: [],
            canRemove: false,
            canTransferAdmin: false,
            canDelegateAiKey: false,
          });
        }
        expect(memberActions(actor, { role: target }, true).assignableRoles).toEqual([]);
        expect(memberActions(actor, { role: target }, true).canRemove).toBe(false);
      }
    }
  });

  it("an Admin may re-role and remove non-admins, and the Admin row is untouchable", () => {
    expect(memberActions("admin", { role: "member" }, false)).toMatchObject({
      assignableRoles: [...ASSIGNABLE_ROLES],
      canRemove: true,
      canTransferAdmin: false,
      canDelegateAiKey: false,
    });
    expect(memberActions("admin", { role: "admin" }, false)).toEqual({
      assignableRoles: [],
      canRemove: false,
      canTransferAdmin: false,
      canDelegateAiKey: false,
    });
  });

  it("only an Executive can be handed the Admin role, and only Executives carry the AI-key delegation", () => {
    for (const target of ROLES) {
      const actions = memberActions("admin", { role: target }, false);
      expect(actions.canTransferAdmin, target).toBe(target === "executive");
      expect(actions.canDelegateAiKey, target).toBe(target === "executive");
    }
  });
});

describe("keyStatus", () => {
  const key = { revokedAt: null, expiresAt: NOW + 3600, uses: 0, maxUses: 2 };

  it("is active until revoked, expired or used up", () => {
    expect(keyStatus(key, NOW)).toBe("active");
    expect(keyStatus({ ...key, expiresAt: NOW }, NOW)).toBe("expired");
    expect(keyStatus({ ...key, uses: 2 }, NOW)).toBe("used_up");
    expect(keyStatus({ ...key, revokedAt: NOW - 5 }, NOW)).toBe("revoked");
  });

  it("revoked beats expired beats used up", () => {
    expect(keyStatus({ revokedAt: 1, expiresAt: NOW - 1, uses: 5, maxUses: 5 }, NOW)).toBe("revoked");
    expect(keyStatus({ revokedAt: null, expiresAt: NOW - 1, uses: 5, maxUses: 5 }, NOW)).toBe("expired");
  });

  it("offers revoke only for a live key, and words usage and status plainly", () => {
    expect(canRevokeKey("active")).toBe(true);
    for (const status of ["expired", "used_up", "revoked"] as const) expect(canRevokeKey(status)).toBe(false);
    expect(keyStatusLabel("used_up")).toBe("Used up");
    expect(keyUsage({ uses: 1, maxUses: 1 })).toBe("1 of 1 use");
    expect(keyUsage({ uses: 2, maxUses: 5 })).toBe("2 of 5 uses");
  });
});

describe("checkJoinKey", () => {
  it("accepts a well-formed key however it was typed, and sends it normalised", () => {
    const result = checkJoinKey("  eth-memb-er00-0000-0000-0000 ");
    expect(result).toEqual({ ok: true, roleKey: "ETH-MEMB-ER00-0000-0000-0000" });
  });

  it("rejects a malformed key with the key_invalid copy, without any request", () => {
    for (const bad of ["", "hello", "ETH-1234", "ETH-MEMB-ER00-0000-0000-000U"]) {
      const result = checkJoinKey(bad);
      expect(result.ok, bad).toBe(false);
      if (!result.ok) expect(result.message).toMatch(/isn't valid/);
    }
  });
});

describe("parseMintForm", () => {
  const form = { role: "member", label: " Interns ", expiresInHours: "48", maxUses: "5" };

  it("builds the shared input", () => {
    expect(parseMintForm(form)).toEqual({ ok: true, input: { role: "member", label: "Interns", expiresInHours: 48, maxUses: 5 } });
  });

  it("starts from the contract's defaults", () => {
    expect(ROLE_KEY_DEFAULT_EXPIRY_HOURS).toBeGreaterThan(0);
    expect(ROLE_KEY_DEFAULT_MAX_USES).toBeGreaterThan(0);
    const result = parseMintForm({ role: "viewer", label: "", expiresInHours: String(ROLE_KEY_DEFAULT_EXPIRY_HOURS), maxUses: String(ROLE_KEY_DEFAULT_MAX_USES) });
    expect(result.ok).toBe(true);
  });

  it("refuses roles a key cannot grant and numbers the schema rejects", () => {
    for (const role of ["admin", "executive", ""] satisfies string[]) {
      expect(parseMintForm({ ...form, role }).ok, role).toBe(false);
    }
    for (const bad of [{ expiresInHours: "0" }, { maxUses: "0" }, { maxUses: "100000" }, { expiresInHours: "9999999" }]) {
      expect(parseMintForm({ ...form, ...bad }).ok, JSON.stringify(bad)).toBe(false);
    }
  });

  it("refuses text that is not a whole number before the schema sees it", () => {
    for (const bad of ["", "1.5", "-1", "1e3", "abc", " "]) {
      const result = parseMintForm({ ...form, maxUses: bad });
      expect(result.ok, JSON.stringify(bad)).toBe(false);
      if (!result.ok) expect(result.message).toMatch(/whole numbers/);
    }
  });
});

describe("names", () => {
  it("trims organisation names and applies the shared bounds", () => {
    expect(checkOrgName("  Acme Labs ")).toEqual({ ok: true, name: "Acme Labs" });
    expect(checkOrgName("A").ok).toBe(false);
    expect(checkOrgName("   ").ok).toBe(false);
  });

  it("requires a workspace title", () => {
    expect(checkWorkspaceTitle("  Notes ")).toEqual({ ok: true, name: "Notes" });
    expect(checkWorkspaceTitle("  ").ok).toBe(false);
  });

  it("labels every role", () => {
    const labels = ROLES.map((role: Role) => roleLabel(role));
    expect(new Set(labels).size).toBe(ROLES.length);
  });
});
