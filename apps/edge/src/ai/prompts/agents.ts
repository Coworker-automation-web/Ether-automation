import type { AiAgent } from "@ether/shared";

type AgentPrompt = {
  /** Length guidance for the answer. */
  length: string;
  /** Tone and working style. */
  style: string;
};

/** Agents are named routes. Nothing here says which model serves them. */
export const AGENT_PROMPTS: Readonly<Record<AiAgent, AgentPrompt>> = {
  default: {
    length: "Aim for 150 to 300 words unless the request asks for a different length.",
    style: "Clear, balanced and practical.",
  },
  fast: {
    length: "Be brief: at most 120 words, and stop as soon as the request is met.",
    style: "Direct. No introductions, no alternatives, no explanations unless asked.",
  },
  creative: {
    length: "Aim for 250 to 400 words unless the request asks for a different length.",
    style: "Vivid and original, with varied sentence rhythm. Offer a fresh angle rather than the obvious one.",
  },
  research: {
    length: "Be thorough: up to 700 words, organised under ## headings, unless the request asks otherwise.",
    style:
      "Careful and neutral. Separate established facts from assumptions, state uncertainty, and never invent " +
      "sources, quotes, numbers or links.",
  },
};
