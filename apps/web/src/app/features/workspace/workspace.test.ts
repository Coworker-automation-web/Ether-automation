import { can, ROLES } from "@ether/shared";
import { describe, expect, it } from "vitest";
import type { WorkspaceAccess } from "../../lib/contracts";
import { authzContext, capabilitiesFor, resolveWorkspace } from "./access";
import { canvasMessage } from "./canvasState";
import { AGENTS, agentOption, agentRoute, DEFAULT_PLACEHOLDER, doneMessage, generateGate, TOOLS, toAiTool, toolOption } from "./tools";

const org = (role: WorkspaceAccess["role"], extra: Partial<WorkspaceAccess> = {}): WorkspaceAccess => ({
  workspaceId: "w1",
  scope: "organisation",
  orgId: "o1",
  role,
  isOwner: false,
  aiKeyDelegated: false,
  ...extra,
});
const personal = (isOwner: boolean): WorkspaceAccess => ({
  workspaceId: "w2",
  scope: "personal",
  orgId: null,
  role: null,
  isOwner,
  aiKeyDelegated: false,
});

describe("capabilitiesFor (delegates to shared can())", () => {
  it("viewers can read but not edit, restore or run AI", () => {
    const c = capabilitiesFor(org("viewer"));
    expect(c).toMatchObject({ canConnect: true, canListHistory: true, canEdit: false, canRestore: false, canRunAi: false, canUpload: false });
  });

  it("members can edit, restore, run and summarise AI and upload, but not manage keys", () => {
    const c = capabilitiesFor(org("member"));
    expect(c).toMatchObject({ canEdit: true, canRestore: true, canRunAi: true, canSummarize: true, canUpload: true, canManageAiKey: false });
  });

  it("only admins, or delegated executives, manage the AI key", () => {
    expect(capabilitiesFor(org("admin")).canManageAiKey).toBe(true);
    expect(capabilitiesFor(org("executive")).canManageAiKey).toBe(false);
    expect(capabilitiesFor(org("executive", { aiKeyDelegated: true })).canManageAiKey).toBe(true);
    expect(capabilitiesFor(org("member", { aiKeyDelegated: true })).canManageAiKey).toBe(false);
  });

  it("personal workspaces are owner-only and have no keys or public uploads", () => {
    expect(capabilitiesFor(personal(true))).toMatchObject({ canConnect: true, canEdit: true, canRunAi: true, canManageAiKey: false, canUpload: false });
    expect(Object.values(capabilitiesFor(personal(false))).every((v) => v === false)).toBe(true);
  });

  it("fails closed for non-members of an organisation", () => {
    expect(Object.values(capabilitiesFor(org(null))).every((v) => v === false)).toBe(true);
  });

  it("builds the exact context shared can() expects", () => {
    const access = personal(true);
    expect(authzContext(access)).toEqual({ signedIn: true, workspaceScope: "personal", isOwner: true, aiKeyDelegated: false });
    expect(can(access.role, "ai.run", authzContext(access))).toBe(true);
  });
});

describe("tools and agents", () => {
  it("only contract tools can generate; image and more render but do not", () => {
    expect(toAiTool("write")).toBe("write");
    expect(toAiTool("plan")).toBe("plan");
    expect(toAiTool("blueprint")).toBe("blueprint");
    expect(toAiTool("image")).toBeNull();
    expect(toAiTool("more")).toBeNull();
  });

  it("keeps the prototype's labels and per-tool placeholders", () => {
    expect(TOOLS.map((t) => t.label)).toEqual(["Write", "Generate Image", "Create Plan", "Build Blueprint", "More"]);
    expect(toolOption("plan").placeholder).toContain("step-by-step");
    expect(DEFAULT_PLACEHOLDER).toBe("Start typing or choose a tool above...");
    expect(doneMessage("write")).toBe("Document draft created");
  });

  it("covers every shared agent", () => {
    expect(AGENTS.map((a) => a.value)).toEqual(["default", "fast", "creative", "research"]);
    expect(agentOption("fast").label).toBe("Fast Agent");
  });
});

describe("canvasMessage", () => {
  const base = { closed: null, failed: false, synced: true, connection: {} as never };
  it("shows connecting until the room has synced", () => {
    expect(canvasMessage({ ...base, synced: false }, "ph")).toEqual({ text: "Connecting…", blocksEditor: false });
    expect(canvasMessage({ ...base, connection: null }, "ph").text).toBe("Connecting…");
  });

  it("shows the tool placeholder once ready", () => {
    expect(canvasMessage(base, "ph")).toEqual({ text: "ph", blocksEditor: false });
  });

  it("blocks the editor with designed copy for each terminal state", () => {
    expect(canvasMessage({ ...base, closed: "unauthenticated" }, "ph")).toMatchObject({ blocksEditor: true });
    expect(canvasMessage({ ...base, closed: "forbidden" }, "ph").text).toContain("access");
    expect(canvasMessage({ ...base, closed: "revoked" }, "ph").text).toContain("no longer have access");
    expect(canvasMessage({ ...base, closed: "tooLarge" }, "ph")).toMatchObject({ blocksEditor: true, action: "reload" });
    expect(canvasMessage({ ...base, failed: true }, "ph").blocksEditor).toBe(true);
  });

  it("offers sign-in only when the session ended, and nothing when access was lost", () => {
    expect(canvasMessage({ ...base, closed: "unauthenticated" }, "ph").action).toBe("sign-in");
    expect(canvasMessage({ ...base, closed: "forbidden" }, "ph").action).toBeUndefined();
    expect(canvasMessage({ ...base, closed: "revoked" }, "ph").action).toBeUndefined();
  });
});

describe("resolveWorkspace", () => {
  const me = {
    user: { id: "u1", email: "a@b.co", name: "Ada", picture: null },
    memberships: [{ orgId: "o1", orgName: "Org", role: "member" as const, publicWorkspaceId: "pw", aiKeyDelegated: true }],
  };

  it("builds access and user from /api/me and the route ids", () => {
    expect(resolveWorkspace(me, "o1", "w9")).toEqual({
      user: { id: "u1", name: "Ada" },
      access: { workspaceId: "w9", scope: "organisation", orgId: "o1", role: "member", isOwner: false, aiKeyDelegated: true },
    });
  });

  it("is null when the user is not in that organisation", () => {
    expect(resolveWorkspace(me, "other", "w9")).toBeNull();
    expect(resolveWorkspace({ ...me, memberships: [] }, "o1", "w9")).toBeNull();
  });
});

describe("generateGate (ai.run, from the shared permission table)", () => {
  it("agrees with can(role, 'ai.run') for every role", () => {
    for (const role of ROLES) {
      const allowed = can(role, "ai.run", authzContext(org(role)));
      expect(capabilitiesFor(org(role)).canRunAi, role).toBe(allowed);
      expect(generateGate(allowed, "write").available, role).toBe(allowed);
    }
  });

  it("closes Generate for a viewer, with a reason a tooltip can show", () => {
    const viewer = capabilitiesFor(org("viewer"));
    expect(viewer.canRunAi).toBe(false);
    expect(generateGate(viewer.canRunAi, "write")).toEqual({ available: false, reason: "Your role can't use AI in this workspace" });
  });

  it("is open for a role that may run AI", () => {
    expect(generateGate(true, "write")).toEqual({ available: true, reason: undefined });
    expect(generateGate(true, "plan").available).toBe(true);
    expect(generateGate(true, "blueprint").available).toBe(true);
  });

  it("explains a tool that cannot generate yet, only once the role allows it", () => {
    expect(generateGate(true, "image")).toEqual({ available: false, reason: "Generate Image isn't available yet" });
    expect(generateGate(false, "image").reason).toBe("Your role can't use AI in this workspace");
  });
});

describe("agentRoute", () => {
  it("keeps a known route name from the server and otherwise the requested one, never a model id", () => {
    expect(agentRoute("fast", "default")).toBe("fast");
    expect(agentRoute(undefined, "creative")).toBe("creative");
    expect(agentRoute("gemini-2.5-pro", "research")).toBe("research");
    expect(agentRoute("<script>", "default")).toBe("default");
  });
});

describe("generateGate once the server has said AI is off", () => {
  it("keeps Generate unavailable and says why, ahead of the tool check", () => {
    expect(generateGate(true, "write", "AI isn't available in your region.")).toEqual({
      available: false,
      reason: "AI isn't available in your region.",
    });
  });

  it("a role that cannot run AI keeps its own reason", () => {
    expect(generateGate(false, "write", "AI is turned off for this workspace.").reason).toBe("Your role can't use AI in this workspace");
  });

  it("changes nothing when there is no such reason", () => {
    expect(generateGate(true, "write", null)).toEqual({ available: true, reason: undefined });
    expect(generateGate(true, "write")).toEqual({ available: true, reason: undefined });
  });
});
