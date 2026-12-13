import { describe, expect, it } from "vitest";
import { appHomePath, orgSettingsPath, orgWorkspacePath, personalWorkspacePath } from "../paths";

describe("orgSettingsPath", () => {
  it("builds the org settings route", () => {
    expect(orgSettingsPath("org-demo")).toBe("/app/o/org-demo/settings");
  });

  it("encodes the id, so it cannot add path segments or a query", () => {
    expect(orgSettingsPath("a/b?x=1#y")).toBe("/app/o/a%2Fb%3Fx%3D1%23y/settings");
  });
});

describe("workspace paths", () => {
  it("builds the organisation and personal workspace routes", () => {
    expect(appHomePath()).toBe("/app");
    expect(orgWorkspacePath("org-demo", "ws-public-demo")).toBe("/app/o/org-demo/w/ws-public-demo");
    expect(personalWorkspacePath("ws-1")).toBe("/app/w/ws-1");
  });

  it("encodes every id", () => {
    expect(orgWorkspacePath("a/b", "c?d")).toBe("/app/o/a%2Fb/w/c%3Fd");
    expect(personalWorkspacePath("../x")).toBe("/app/w/..%2Fx");
  });
});
