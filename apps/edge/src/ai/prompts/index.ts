import type { AiAgent, AiTool } from "@ether/shared";
import { AGENT_PROMPTS } from "./agents";
import { GENERAL_RULES, MARKDOWN_FORMAT, WEB_OFF, WEB_ON } from "./common";
import { fill } from "./template";
import type { Prompt } from "./summary";
import { TOOL_PROMPTS } from "./tools";

export { summaryPrompt, titlePrompt, type Prompt } from "./summary";
export { chatPrompt } from "./chat";
export { UNTRUSTED_RULE } from "./common";

const SYSTEM = `{{role}}

Output format: {{format}}
Structure: {{structure}}
Length: {{length}}
Style: {{style}}
{{web}}

Rules:
{{rules}}`;

export type BuildPromptInput = {
  tool: AiTool;
  agent: AiAgent;
  /** The user's request, already validated for length by the route. */
  userPrompt: string;
  /** Web access is on for this request. */
  web: boolean;
};

/** System and user messages for one generation. Text only; the router chooses the model. */
export function buildPrompt({ tool, agent, userPrompt, web }: BuildPromptInput): Prompt {
  const user = userPrompt.trim();
  if (user === "") throw new Error("buildPrompt: userPrompt is empty");
  const toolPrompt = TOOL_PROMPTS[tool];
  const agentPrompt = AGENT_PROMPTS[agent];
  const system = fill(SYSTEM, {
    role: toolPrompt.role,
    format: MARKDOWN_FORMAT,
    structure: toolPrompt.structure,
    length: agentPrompt.length,
    style: agentPrompt.style,
    web: web ? WEB_ON : WEB_OFF,
    rules: GENERAL_RULES.map((rule) => `- ${rule}`).join("\n"),
  });
  return { system, user };
}
