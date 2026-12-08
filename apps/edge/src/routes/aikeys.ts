import { aiKeysResponseSchema, putAiKeySchema, testAiKeyResponseSchema, testAiKeySchema } from "@ether/shared";
import { and, eq } from "drizzle-orm";
import type { Handler } from "hono";
import { AiProviderError, type AiProviderFactory } from "../ai/provider";
import { createDb } from "../db";
import { aiKeys } from "../db/schema";
import { auditInsert } from "../lib/audit";
import { decryptSecret, encryptSecret } from "../lib/crypto";
import { errorResponse } from "../lib/http";
import type { AppEnv } from "../lib/rbac";
import { parseJson } from "../lib/validate";

/**
 * Organisation AI keys. Only ciphertext + iv + the last four characters are stored; the browser only ever
 * sees the last four. Audit rows carry the provider, never the key.
 */
export function aiKeyHandlers(deps: { aiProvider: AiProviderFactory }) {
  const list: Handler<AppEnv> = async (c) => {
    const rows = await createDb(c.env.DB).select({ provider: aiKeys.provider, last4: aiKeys.last4 }).from(aiKeys).where(eq(aiKeys.orgId, c.get("orgId")));
    return c.json(aiKeysResponseSchema.parse({ keys: rows }));
  };

  const put: Handler<AppEnv> = async (c) => {
    const body = await parseJson(c, putAiKeySchema);
    if (!body.ok) return body.res;
    if (!c.env.ENCRYPTION_KEY) return errorResponse(c, "internal", "Something went wrong");
    const { ciphertext, iv } = await encryptSecret(body.data.apiKey, c.env.ENCRYPTION_KEY);
    const last4 = body.data.apiKey.slice(-4);
    const db = createDb(c.env.DB);
    const orgId = c.get("orgId");
    await db.batch([
      db
        .insert(aiKeys)
        .values({ orgId, provider: body.data.provider, ciphertext, iv, last4 })
        .onConflictDoUpdate({ target: [aiKeys.orgId, aiKeys.provider], set: { ciphertext, iv, last4 } }),
      auditInsert(db, { orgId, actorId: c.get("userId"), action: "aikey.put", target: orgId, meta: { provider: body.data.provider } }),
    ]);
    return c.json(aiKeysResponseSchema.parse({ keys: [{ provider: body.data.provider, last4 }] }));
  };

  /** Removes the organisation's key(s); idempotent. */
  const remove: Handler<AppEnv> = async (c) => {
    const db = createDb(c.env.DB);
    const orgId = c.get("orgId");
    const existing = await db.select({ provider: aiKeys.provider }).from(aiKeys).where(eq(aiKeys.orgId, orgId)).get();
    if (existing) {
      await db.batch([
        db.delete(aiKeys).where(eq(aiKeys.orgId, orgId)),
        auditInsert(db, { orgId, actorId: c.get("userId"), action: "aikey.delete", target: orgId, meta: { provider: existing.provider } }),
      ]);
    }
    return c.body(null, 204);
  };

  /** Tests a typed key (not stored) or, without one, the stored key. The answer never echoes provider text. */
  const test: Handler<AppEnv> = async (c) => {
    const body = await parseJson(c, testAiKeySchema);
    if (!body.ok) return body.res;
    let apiKey = body.data.apiKey;
    if (!apiKey) {
      const row = await createDb(c.env.DB)
        .select({ ciphertext: aiKeys.ciphertext, iv: aiKeys.iv })
        .from(aiKeys)
        .where(and(eq(aiKeys.orgId, c.get("orgId")), eq(aiKeys.provider, body.data.provider)))
        .get();
      if (!row) return c.json(testAiKeyResponseSchema.parse({ ok: false, message: "No key is stored yet" }));
      if (!c.env.ENCRYPTION_KEY) return errorResponse(c, "internal", "Something went wrong");
      try {
        apiKey = await decryptSecret(row.ciphertext, row.iv, c.env.ENCRYPTION_KEY);
      } catch {
        return c.json(testAiKeyResponseSchema.parse({ ok: false, message: "The stored key cannot be read; enter it again" }));
      }
    }
    try {
      const ok = await deps.aiProvider(apiKey).testKey(AbortSignal.timeout(8_000));
      return c.json(testAiKeyResponseSchema.parse({ ok, message: ok ? "The provider accepted this key" : "The provider rejected this key" }));
    } catch (err) {
      const message = err instanceof AiProviderError && err.kind === "rate_limited" ? "The provider is rate limiting this key" : "Could not reach the provider";
      return c.json(testAiKeyResponseSchema.parse({ ok: false, message }));
    }
  };

  return { list, put, remove, test };
}
