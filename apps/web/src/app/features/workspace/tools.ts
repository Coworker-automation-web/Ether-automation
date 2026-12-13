import { AI_AGENTS, type AiAgent, type AiTool } from "@ether/shared";
import type { UiTool } from "../../lib/contracts";

export interface ToolOption {
  readonly value: UiTool;
  readonly label: string;
  readonly placeholder: string;
}

// Labels and placeholder copy are the prototype's.
export const TOOLS: readonly ToolOption[] = [
  { value: "write", label: "Write", placeholder: "Start typing or draft your ideas here..." },
  { value: "image", label: "Generate Image", placeholder: "Describe the image you want to generate with Ether..." },
  { value: "plan", label: "Create Plan", placeholder: "Enter your objective to generate a step-by-step execution plan..." },
  { value: "blueprint", label: "Build Blueprint", placeholder: "Define system architecture or technical blueprint components..." },
  { value: "more", label: "More", placeholder: "Choose from additional AI models and workflow templates..." },
];

export const DEFAULT_PLACEHOLDER = "Start typing or choose a tool above...";

export function toolOption(tool: UiTool): ToolOption {
  return TOOLS.find((t) => t.value === tool) ?? TOOLS[0]!;
}

/** Only tools in the shared contract can generate; the rest render but are not wired (TODO(shared)). */
export function toAiTool(tool: UiTool): AiTool | null {
  return tool === "write" || tool === "plan" || tool === "blueprint" ? tool : null;
}

export interface AgentOption {
  readonly value: AiAgent;
  readonly label: string;
  readonly glyph: string;
}

export const AGENTS: readonly AgentOption[] = [
  { value: "default", label: "Default Agent", glyph: "✦" },
  { value: "fast", label: "Fast Agent", glyph: "⚡" },
  { value: "creative", label: "Creative Agent", glyph: "🎨" },
  { value: "research", label: "Research Agent", glyph: "🔬" },
];

export function agentOption(agent: AiAgent): AgentOption {
  return AGENTS.find((a) => a.value === agent) ?? AGENTS[0]!;
}

export interface GenerateGate {
  readonly available: boolean;
  /** Why not, in words for a tooltip or toast. */
  readonly reason: string | undefined;
}

/**
 * Whether Generate may run: the caller's `ai.run` right (from the shared permission table, via
 * capabilitiesFor) and a tool the backend can generate for.
 */
/**
 * Whether Generate can be used, and if not, why. `unavailableReason` is set once the server has said AI is
 * off here (`ai_disabled`, `ai_region_blocked`): asking again would fail the same way, so the button says why.
 */
export function generateGate(canRunAi: boolean, tool: UiTool, unavailableReason: string | null = null): GenerateGate {
  if (!canRunAi) return { available: false, reason: "Your role can't use AI in this workspace" };
  if (unavailableReason !== null) return { available: false, reason: unavailableReason };
  if (toAiTool(tool) === null) return { available: false, reason: `${toolOption(tool).label} isn't available yet` };
  return { available: true, reason: undefined };
}

/** The route that served a request, as stored on the AI block: a known agent route, else the one that was asked for. */
export function agentRoute(served: string | undefined, requested: AiAgent): AiAgent {
  return AI_AGENTS.find((agent) => agent === served) ?? requested;
}

const DONE_TOAST: Record<AiTool, string> = {
  write: "Document draft created",
  plan: "Plan created",
  blueprint: "Blueprint created",
};

export function doneMessage(tool: AiTool): string {
  return DONE_TOAST[tool];
}
