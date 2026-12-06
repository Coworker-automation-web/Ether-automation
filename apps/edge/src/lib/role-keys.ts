import { normalizeRoleKey, ROLE_KEY_ALPHABET } from "@ether/shared";
import { sha256Hex } from "./crypto";

/** `ETH-XXXX-XXXX-XXXX-XXXX-XXXX`: 20 Crockford base32 characters = 100 bits from the platform RNG. */
export function generateRoleKey(): string {
  // 32 symbols and 256 byte values: `& 31` is exactly uniform (no modulo bias).
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  const chars = [...bytes].map((b) => ROLE_KEY_ALPHABET[b & 31]!);
  const groups = Array.from({ length: 5 }, (_, i) => chars.slice(i * 4, i * 4 + 4).join(""));
  return `ETH-${groups.join("-")}`;
}

/** What is stored and looked up. Keys are high entropy, so an unsalted SHA-256 is enough. */
export const hashRoleKey = (input: string): Promise<string> => sha256Hex(normalizeRoleKey(input));
