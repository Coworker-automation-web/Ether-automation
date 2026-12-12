import type { AiAgent } from "@ether/shared";

/**
 * THE place that maps the named agents to models, plus quotas and regional rules. The browser only ever
 * sends an agent name. Model ids are planning values: confirm them against the provider's current model
 * list before enabling real traffic (Gemini retires models on a schedule).
 */
export interface Route {
  readonly model: string;
  readonly maxOutputTokens: number;
  readonly temperature: number;
}

export const AGENT_ROUTES: Readonly<Record<AiAgent, Route>> = {
  default: { model: "gemini-3.8-flash", maxOutputTokens: 1200, temperature: 0.7 },
  fast: { model: "gemini-3.5-flash-lite", maxOutputTokens: 400, temperature: 0.5 },
  creative: { model: "gemini-3.8-flash", maxOutputTokens: 1500, temperature: 1.0 },
  research: { model: "gemini-3.8-flash", maxOutputTokens: 2200, temperature: 0.3 },
};

/** History summaries: short, cheap, deterministic. */
export const SUMMARY_ROUTE: Route = { model: "gemini-3.5-flash-lite", maxOutputTokens: 160, temperature: 0.2 };

/** Placeholder quotas (architecture section 9): tune against observed usage and real provider limits. */
export const QUOTAS = {
  userGenerationsPerDay: 15,
  userSummariesPerDay: 60,
  /** Saved chats (platform key). Counted apart from document generations. */
  userChatsPerDay: 40,
  platformChatsPerDay: 300,
  /** Platform key only: an organisation that brings its own key is not capped by the platform's pool. */
  orgGenerationsPerDay: 150,
  /** Platform-wide daily capacity for the shared key; beyond it everyone gets daily_limit until 00:00 UTC. */
  platformGenerationsPerDay: 400,
  platformSummariesPerDay: 1500,
} as const;

/**
 * The platform's free-tier key may not be used from these regions under the provider's free-tier terms
 * (EEA, UK, Switzerland at the time of writing). An organisation key is the organisation's own agreement,
 * so it is not blocked. Re-check the terms before launch.
 */
export const PLATFORM_KEY_BLOCKED_COUNTRIES: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE",
  "IS", "LI", "NO", "CH", "GB",
]);

export const MAX_SUMMARY_CHARS = 400;
