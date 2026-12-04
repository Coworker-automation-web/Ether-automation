import { stripUnsafeChars } from "../../lib/safe-text";

export const MAX_ATTRIBUTION_NAME = 60;
const FALLBACK_NAME = "a collaborator";

/**
 * Name shown on AI blocks. Plain text only. The name comes from the shared document as often as from this
 * client, so controls and bidi overrides are removed (they could reorder the label), whitespace is collapsed
 * and the length is capped.
 */
export function attributionName(name: string): string {
  const cleaned = stripUnsafeChars(name).replace(/\s+/g, " ").trim();
  if (cleaned === "") return FALLBACK_NAME;
  return cleaned.length > MAX_ATTRIBUTION_NAME ? `${stripUnsafeChars(cleaned.slice(0, MAX_ATTRIBUTION_NAME - 1))}…` : cleaned;
}

/** Architecture §9: AI output is attributed "AI, requested by <name>". */
export function attributionLabel(name: string): string {
  return `AI, requested by ${attributionName(name)}`;
}
