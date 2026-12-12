import {
  aiGenerateSchema,
  aiSummarizeResponseSchema,
  aiSummarizeSchema,
  aiUsageQuerySchema,
  aiUsageResponseSchema,
  type ErrorCode,
  errorBody,
  formatSseEvent,
  SSE_HEADERS,
} from "@ether/shared";
import { and, eq } from "drizzle-orm";
import type { Context, Handler } from "hono";
import * as Y from "yjs";
import { AGENT_ROUTES, MAX_SUMMARY_CHARS, PLATFORM_KEY_BLOCKED_COUNTRIES, QUOTAS, SUMMARY_ROUTE } from "../ai/config";
import { resolveAiKey, type ResolvedKey } from "../ai/keys";
import { AiProviderError, type AiProvider, type AiProviderFactory, completeText } from "../ai/provider";
import { buildPrompt, summaryPrompt } from "../ai/prompts";
import { createDb } from "../db";
import { snapshots } from "../db/schema";
import { gunzip, toBytes } from "../lib/gzip";
import { errorResponse } from "../lib/http";
import { MAX_DOC_BYTES } from "../lib/limits";
import { getMembership, type AppEnv } from "../lib/rbac";
import { exhaustQuota, nextUtcMidnight, peekQuota, type QuotaCheck, recordUsage, refundQuota, reserveQuota, utcDay } from "../lib/quota";
import { nowSeconds } from "../lib/time";
import { parseJson } from "../lib/validate";
import { fragmentText } from "../lib/yjs-text";

export interface AiDeps {
  /** Production: Gemini. Tests: a fake. */
  aiProvider: AiProviderFactory;
}

type Ctx = Context<AppEnv>;
export type Kind = "generation" | "summary" | "chat";

/** Work that may outlive the response (usage records, refunds, summaries). */
export function defer(c: Ctx, task: Promise<unknown>): void {
  const safe = task.catch((err: unknown) => console.error("background task failed", err instanceof Error ? err.name : "unknown"));
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    void safe; // no execution context (unit tests)
  }
}

const SHORT: Record<Kind, string> = { generation: "gen", summary: "sum", chat: "chat" };
const USER_LIMIT: Record<Kind, number> = { generation: QUOTAS.userGenerationsPerDay, summary: QUOTAS.userSummariesPerDay, chat: QUOTAS.userChatsPerDay };
const PLATFORM_LIMIT: Record<Kind, number> = { generation: QUOTAS.platformGenerationsPerDay, summary: QUOTAS.platformSummariesPerDay, chat: QUOTAS.platformChatsPerDay };

export const keys = {
  userDay: (k: Kind, day: string, userId: string) => `${SHORT[k]}:u:${day}:${userId}`,
  orgDay: (day: string, orgId: string) => `gen:o:${day}:${orgId}`,
  platformDay: (k: Kind, day: string) => `plat:${SHORT[k]}:${day}`,
};

export type Prepared =
  | { ok: true; key: Extract<ResolvedKey, { apiKey: string }>; refundKeys: string[]; orgId: string | null }
  | { ok: false; res: Response };

/**
 * Everything that must hold BEFORE a byte is streamed: a usable key, region rules for the platform key,
 * and an atomic quota reservation (platform pool first, then org, then user). Failures are JSON errors.
 */
export async function prepare(c: Ctx, kind: Kind): Promise<Prepared> {
  // Saved chats belong to a person, not a workspace: they always use the platform key.
  const orgId = kind === "chat" ? null : c.get("workspace").orgId;
  const userId = c.get("userId");
  const fail = (code: ErrorCode, message: string, resetAt?: number): Prepared => ({ ok: false, res: errorResponse(c, code, message, resetAt) });

  const key = await resolveAiKey(c.env, createDb(c.env.DB), orgId);
  if (key.kind === "none") return fail("ai_disabled", "AI is not enabled here. An admin can add an organisation key.");
  if (key.kind === "misconfigured") return fail("internal", "Something went wrong");
  if (key.kind === "unusable") return fail("ai_key_invalid", "The organisation's AI key cannot be used. An admin needs to enter it again.");

  const platform = key.kind === "platform";
  if (platform) {
    const country = (c.req.raw as Request & { cf?: { country?: string } }).cf?.country;
    if (country && PLATFORM_KEY_BLOCKED_COUNTRIES.has(country.toUpperCase())) {
      return fail("ai_region_blocked", "The shared AI service is not available in your region. An organisation key can be used instead.");
    }
  }

  const now = nowSeconds();
  const day = utcDay(now);
  const resetAt = nextUtcMidnight(now);
  const checks: QuotaCheck[] = [];
  if (platform) checks.push({ key: keys.platformDay(kind, day), limit: PLATFORM_LIMIT[kind], resetAt });
  if (platform && kind === "generation" && orgId) checks.push({ key: keys.orgDay(day, orgId), limit: QUOTAS.orgGenerationsPerDay, resetAt });
  checks.push({ key: keys.userDay(kind, day, userId), limit: USER_LIMIT[kind], resetAt });

  let reserved;
  try {
    reserved = await reserveQuota(c.env, checks);
  } catch {
    return fail("internal", "Something went wrong"); // cost control fails closed
  }
  if (!reserved.ok) {
    if (reserved.key.startsWith("plat:")) return fail("daily_limit", "The shared AI service has reached its daily limit. It resets at 00:00 UTC.", reserved.resetAt);
    return fail("ai_limit_reached", "You have reached your AI limit for today.", reserved.resetAt);
  }
  return { ok: true, key, refundKeys: checks.map((x) => x.key), orgId };
}

/** The error a provider failure becomes. Quota exhaustion on the platform key also closes the shared pool. */
export function mapProviderError(c: Ctx, err: unknown, key: "org" | "platform", kind: Kind): { code: ErrorCode; message: string; resetAt?: number } {
  const kindOf = err instanceof AiProviderError ? err.kind : "unavailable";
  const resetAt = nextUtcMidnight();
  switch (kindOf) {
    case "invalid_key":
      return key === "org"
        ? { code: "ai_key_invalid", message: "The organisation's AI key was rejected by the provider." }
        : { code: "internal", message: "Something went wrong" };
    case "rate_limited":
      if (key === "platform") {
        const limit = PLATFORM_LIMIT[kind];
        defer(c, exhaustQuota(c.env, { key: keys.platformDay(kind, utcDay()), limit, resetAt }));
        return { code: "daily_limit", message: "The shared AI service has reached its daily limit. It resets at 00:00 UTC.", resetAt };
      }
      return { code: "ai_limit_reached", message: "The organisation's AI provider quota is used up for now.", resetAt };
    case "region":
      return { code: "ai_region_blocked", message: "The AI provider is not available in this region." };
    case "blocked":
      return { code: "validation", message: "The AI provider declined this request." };
    default:
      return { code: "internal", message: "The AI service is unavailable right now." };
  }
}

export function aiHandlers(deps: AiDeps) {
  // ---------------------------------------------------------------- POST /api/ai/generate
  const generate: Handler<AppEnv> = async (c) => {
    const body = await parseJson(c, aiGenerateSchema);
    if (!body.ok) return body.res;
    const { tool, agent, prompt, web } = body.data;

    const prep = await prepare(c, "generation");
    if (!prep.ok) return prep.res;
    const { key, refundKeys, orgId } = prep;
    const refund = () => defer(c, refundQuota(c.env, refundKeys));

    const provider: AiProvider = deps.aiProvider(key.apiKey);
    if (web && !provider.supportsWeb) {
      refund();
      return errorResponse(c, "validation", "Web search is not available for this provider");
    }
    const route = AGENT_ROUTES[agent];
    const built = buildPrompt({ tool, agent, userPrompt: prompt, web });

    const abort = new AbortController();
    c.req.raw.signal?.addEventListener("abort", () => abort.abort());
    const iterator = provider
      .stream({ system: built.system, user: built.user, model: route.model, maxOutputTokens: route.maxOutputTokens, temperature: route.temperature, web, signal: abort.signal })
      [Symbol.asyncIterator]();

    // Open the upstream before committing to a 200, so an immediate provider failure is a normal JSON error.
    let first: IteratorResult<import("../ai/provider").AiEvent>;
    try {
      first = await iterator.next();
    } catch (err) {
      refund();
      const m = mapProviderError(c, err, key.kind, "generation");
      return errorResponse(c, m.code, m.message, m.resetAt);
    }

    const encoder = new TextEncoder();
    const userId = c.get("userId");
    let pending: IteratorResult<import("../ai/provider").AiEvent> | undefined = first;
    let produced = 0;
    let tokensIn = 0;
    let tokensOut = 0;
    let settled = false;
    const settle = (failedWithoutOutput: boolean): void => {
      if (settled) return;
      settled = true;
      if (failedWithoutOutput && produced === 0) {
        refund(); // nothing was delivered, so nothing is charged
        return;
      }
      defer(
        c,
        recordUsage(c.env, {
          day: utcDay(),
          orgId: orgId ?? "personal",
          userId,
          provider: provider.id,
          model: route.model,
          tokensIn: tokensIn || Math.ceil((built.system.length + built.user.length) / 4),
          tokensOut: tokensOut || Math.ceil(produced / 4),
        }),
      );
    };

    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const r = pending ?? (await iterator.next());
          pending = undefined;
          if (r.done) {
            controller.enqueue(encoder.encode(formatSseEvent({ event: "done", data: { route: agent, usage: { tokensIn, tokensOut } } })));
            controller.close();
            settle(false);
            return;
          }
          if (r.value.type === "text") {
            produced += r.value.text.length;
            controller.enqueue(encoder.encode(formatSseEvent({ event: "text", data: { text: r.value.text } })));
          } else {
            tokensIn = r.value.tokensIn;
            tokensOut = r.value.tokensOut;
          }
        } catch (err) {
          const m = mapProviderError(c, err, key.kind, "generation");
          const { error } = errorBody(m.code, m.message, m.resetAt);
          controller.enqueue(encoder.encode(formatSseEvent({ event: "error", data: { error } })));
          controller.close();
          settle(true);
        }
      },
      cancel() {
        // The client went away: stop paying for tokens nobody will read.
        abort.abort();
        void iterator.return?.().catch(() => undefined);
        settle(false);
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  };

  // ---------------------------------------------------------------- POST /api/ai/summarize
  const summarize: Handler<AppEnv> = async (c) => {
    const body = await parseJson(c, aiSummarizeSchema);
    if (!body.ok) return body.res;
    const ws = c.get("workspace");
    const db = createDb(c.env.DB);

    // The snapshot must belong to the workspace the guard authorised; anything else does not exist for the caller.
    const snap = await db
      .select({ id: snapshots.id, summary: snapshots.summary, status: snapshots.summaryStatus })
      .from(snapshots)
      .where(and(eq(snapshots.id, body.data.snapshotId), eq(snapshots.workspaceId, ws.id)))
      .get();
    if (!snap) return errorResponse(c, "not_found", "Not found");
    if (snap.status === "done" || snap.status === "pending") {
      return c.json(aiSummarizeResponseSchema.parse({ summary: snap.summary ?? "", summary_status: snap.status }));
    }

    const prep = await prepare(c, "summary");
    if (!prep.ok) return prep.res;
    const { key, refundKeys, orgId } = prep;
    const refund = () => defer(c, refundQuota(c.env, refundKeys));

    // none|failed -> pending, once: a concurrent request that loses the race gets the current state.
    const flipped = await c.env.DB.prepare(`UPDATE snapshots SET summary_status = 'pending' WHERE id = ?1 AND workspace_id = ?2 AND summary_status IN ('none', 'failed')`)
      .bind(snap.id, ws.id)
      .run();
    if ((flipped.meta.changes ?? 0) === 0) {
      refund();
      return c.json(aiSummarizeResponseSchema.parse({ summary: "", summary_status: "pending" }));
    }

    const userId = c.get("userId");
    const provider = deps.aiProvider(key.apiKey);
    const run = async (): Promise<void> => {
      let summary = "";
      let ok = false;
      let usage = { tokensIn: 0, tokensOut: 0 };
      try {
        const row = await c.env.DB.prepare(`SELECT data FROM snapshot_data WHERE snapshot_id = ?1`).bind(snap.id).first<{ data: unknown }>();
        if (row) {
          const doc = new Y.Doc();
          Y.applyUpdate(doc, await gunzip(toBytes(row.data), MAX_DOC_BYTES * 2));
          const prompt = summaryPrompt(fragmentText(doc));
          const out = await completeText(provider, {
            system: prompt.system,
            user: prompt.user,
            model: SUMMARY_ROUTE.model,
            maxOutputTokens: SUMMARY_ROUTE.maxOutputTokens,
            temperature: SUMMARY_ROUTE.temperature,
            web: false,
            signal: AbortSignal.timeout(30_000),
          });
          summary = out.text.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_CHARS);
          usage = out;
          ok = summary.length > 0;
        }
      } catch (err) {
        console.error("summary failed", err instanceof Error ? err.name : "unknown");
        if (err instanceof AiProviderError && err.kind === "rate_limited" && key.kind === "platform") {
          await exhaustQuota(c.env, { key: keys.platformDay("summary", utcDay()), limit: QUOTAS.platformSummariesPerDay, resetAt: nextUtcMidnight() });
        }
      }
      await c.env.DB.prepare(`UPDATE snapshots SET summary = ?1, summary_status = ?2 WHERE id = ?3 AND workspace_id = ?4 AND summary_status = 'pending'`)
        .bind(ok ? summary : null, ok ? "done" : "failed", snap.id, ws.id)
        .run();
      if (ok) {
        await recordUsage(c.env, { day: utcDay(), orgId: orgId ?? "personal", userId, provider: provider.id, model: SUMMARY_ROUTE.model, ...usage });
      } else {
        await refundQuota(c.env, refundKeys);
      }
    };
    defer(c, run());
    return c.json(aiSummarizeResponseSchema.parse({ summary: "", summary_status: "pending" }));
  };

  // ---------------------------------------------------------------- GET /api/ai/usage[?orgId=]
  const usage: Handler<AppEnv> = async (c) => {
    const q = aiUsageQuerySchema.safeParse(Object.fromEntries(new URL(c.req.url).searchParams));
    if (!q.success) return errorResponse(c, "validation", "Invalid query");
    const userId = c.get("userId");

    let orgId: string | null = null;
    if (q.data.orgId !== undefined) {
      const m = await getMembership(createDb(c.env.DB), q.data.orgId, userId); // scope comes from the membership row
      if (!m) return errorResponse(c, "not_found", "Not found");
      orgId = q.data.orgId;
    }
    const now = nowSeconds();
    const day = utcDay(now);
    const wanted = [keys.userDay("generation", day, userId), keys.userDay("summary", day, userId), ...(orgId ? [keys.orgDay(day, orgId)] : [])];
    let counts: Awaited<ReturnType<typeof peekQuota>>;
    try {
      counts = await peekQuota(c.env, wanted);
    } catch {
      return errorResponse(c, "internal", "Something went wrong");
    }
    const used = (k: string) => counts[k]?.count ?? 0;
    return c.json(
      aiUsageResponseSchema.parse({
        day,
        generations: { used: used(wanted[0]!), limit: QUOTAS.userGenerationsPerDay },
        summaries: { used: used(wanted[1]!), limit: QUOTAS.userSummariesPerDay },
        ...(orgId ? { orgGenerations: { used: used(wanted[2]!), limit: QUOTAS.orgGenerationsPerDay } } : {}),
        resetAt: nextUtcMidnight(now),
      }),
    );
  };

  return { generate, summarize, usage };
}
