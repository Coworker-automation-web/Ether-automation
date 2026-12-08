import { and, eq } from "drizzle-orm";
import type { Db } from "../db";
import { aiKeys } from "../db/schema";
import type { Env } from "../env";
import { decryptSecret } from "../lib/crypto";

export type ResolvedKey =
  | { kind: "org" | "platform"; apiKey: string }
  | { kind: "none" }
  /** The organisation's stored key cannot be used (rotated ENCRYPTION_KEY, corrupt row). */
  | { kind: "unusable" }
  /** ENCRYPTION_KEY is not configured on the Worker. */
  | { kind: "misconfigured" };

/** The organisation's key when it has one, otherwise the platform key. Personal workspaces use the platform key. */
export async function resolveAiKey(env: Env, db: Db, orgId: string | null): Promise<ResolvedKey> {
  if (orgId) {
    const row = await db.select({ ciphertext: aiKeys.ciphertext, iv: aiKeys.iv }).from(aiKeys).where(and(eq(aiKeys.orgId, orgId), eq(aiKeys.provider, "gemini"))).get();
    if (row) {
      if (!env.ENCRYPTION_KEY) return { kind: "misconfigured" };
      try {
        return { kind: "org", apiKey: await decryptSecret(row.ciphertext, row.iv, env.ENCRYPTION_KEY) };
      } catch {
        return { kind: "unusable" };
      }
    }
  }
  return env.GEMINI_API_KEY ? { kind: "platform", apiKey: env.GEMINI_API_KEY } : { kind: "none" };
}
