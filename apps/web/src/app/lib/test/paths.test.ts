import { describe, expect, it } from "vitest";
import { orgSettingsPath } from "../paths";

describe("orgSettingsPath", () => {
  it("builds the org settings route", () => {
    expect(orgSettingsPath("org-demo")).toBe("/app/o/org-demo/settings");
  });

  it("encodes the id, so it cannot add path segments or a query", () => {
    expect(orgSettingsPath("a/b?x=1#y")).toBe("/app/o/a%2Fb%3Fx%3D1%23y/settings");
  });
});
