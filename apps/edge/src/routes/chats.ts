import {
  chatMessagesResponseSchema,
  chatsResponseSchema,
  createChatResponseSchema,
  createChatSchema,
  errorBody,
  formatSseEvent,
  MAX_CHAT_TITLE_CHARS,
  MAX_CHATS_PER_USER,
  MAX_MESSAGES_PER_CHAT,
  sendChatMessageSchema,
  SSE_HEADERS,
} from "@ether/shared";
import { and, desc, eq, sql } from "drizzle-orm";
import type { Context, Handler } from "hono";
import { AGENT_ROUTES } from "../ai/config";
import { type AiEvent, type AiProvider, type AiProviderFactory } from "../ai/provider";
import { chatPrompt } from "../ai/prompts";
import { createDb } from "../db";
import { chatMessages, chats } from "../db/schema";
import { errorResponse } from "../lib/http";
import { ulid } from "../lib/ids";
import type { AppEnv } from "../lib/rbac";
import { recordUsage, refundQuota, utcDay } from "../lib/quota";
import { nowSeconds } from "../lib/time";
import { idParam, parseJson } from "../lib/validate";
import { defer, mapProviderError, prepare } from "./ai";

export interface ChatDeps {
  aiProvider: AiProviderFactory;
}

/** What is sent back to the model: the latest turns that fit, never the whole archive. */
const HISTORY_MAX_MESSAGES = 20;
const HISTORY_MAX_CHARS = 24_000;
/** One stored answer is capped so a runaway stream cannot fill D1. */
const MAX_STORED_ANSWER_CHARS = 32_000;

type Ctx = Context<AppEnv>;

const chatRow = {
  id: chats.id,
  model: chats.model,
  title: chats.title,
  createdAt: chats.createdAt,
  updatedAt: chats.updatedAt,
};

/** The chat only exists for its owner: someone else's id answers 404, same as a missing one. */
async function ownChat(c: Ctx, chatId: string) {
  return createDb(c.env.DB).select(chatRow).from(chats).where(and(eq(chats.id, chatId), eq(chats.userId, c.get("userId")))).get();
}

const titleFrom = (prompt: string): string => {
  const t = prompt.replace(/\s+/g, " ").trim();
  return t.length > MAX_CHAT_TITLE_CHARS ? `${t.slice(0, MAX_CHAT_TITLE_CHARS - 1)}…` : t;
};

export function chatHandlers(deps: ChatDeps) {
  // ---------------------------------------------------------------- GET /api/chats
  const list: Handler<AppEnv> = async (c) => {
    const rows = await createDb(c.env.DB)
      .select(chatRow)
      .from(chats)
      .where(eq(chats.userId, c.get("userId")))
      .orderBy(desc(chats.updatedAt), desc(chats.id))
      .limit(MAX_CHATS_PER_USER);
    return c.json(chatsResponseSchema.parse({ chats: rows }));
  };

  // ---------------------------------------------------------------- POST /api/chats
  const create: Handler<AppEnv> = async (c) => {
    const body = await parseJson(c, createChatSchema);
    if (!body.ok) return body.res;
    const db = createDb(c.env.DB);
    const userId = c.get("userId");
    const count = await db.select({ n: sql<number>`count(*)` }).from(chats).where(eq(chats.userId, userId)).get();
    if ((count?.n ?? 0) >= MAX_CHATS_PER_USER) {
      return errorResponse(c, "conflict", `You can keep up to ${MAX_CHATS_PER_USER} chats. Delete one to start another.`);
    }
    const now = nowSeconds();
    const id = ulid();
    await db.insert(chats).values({ id, userId, model: body.data.model, title: body.data.title, createdAt: now, updatedAt: now });
    const row = await ownChat(c, id);
    return c.json(createChatResponseSchema.parse({ chat: row }), 201);
  };

  // ---------------------------------------------------------------- GET /api/chats/:chatId/messages
  const read: Handler<AppEnv> = async (c) => {
    const chatId = idParam(c, "chatId");
    if (!chatId) return errorResponse(c, "not_found", "Not found");
    const chat = await ownChat(c, chatId);
    if (!chat) return errorResponse(c, "not_found", "Not found");
    const rows = await createDb(c.env.DB)
      .select({ id: chatMessages.id, role: chatMessages.role, content: chatMessages.content, createdAt: chatMessages.createdAt })
      .from(chatMessages)
      .where(eq(chatMessages.chatId, chat.id))
      .orderBy(sql`rowid`)
      .limit(MAX_MESSAGES_PER_CHAT);
    return c.json(chatMessagesResponseSchema.parse({ chat, messages: rows }));
  };

  // ---------------------------------------------------------------- DELETE /api/chats/:chatId
  const remove: Handler<AppEnv> = async (c) => {
    const chatId = idParam(c, "chatId");
    if (!chatId) return errorResponse(c, "not_found", "Not found");
    // Idempotent, and scoped by owner in the statement itself.
    await createDb(c.env.DB).delete(chats).where(and(eq(chats.id, chatId), eq(chats.userId, c.get("userId"))));
    return c.body(null, 204);
  };

  // ---------------------------------------------------------------- POST /api/chats/:chatId/messages  (SSE)
  const send: Handler<AppEnv> = async (c) => {
    const chatId = idParam(c, "chatId");
    if (!chatId) return errorResponse(c, "not_found", "Not found");
    const body = await parseJson(c, sendChatMessageSchema);
    if (!body.ok) return body.res;
    const { agent, prompt, web } = body.data;

    const chat = await ownChat(c, chatId);
    if (!chat) return errorResponse(c, "not_found", "Not found");

    const db = createDb(c.env.DB);
    const prior = await db
      .select({ role: chatMessages.role, content: chatMessages.content })
      .from(chatMessages)
      .where(eq(chatMessages.chatId, chat.id))
      .orderBy(sql`rowid`)
      .limit(MAX_MESSAGES_PER_CHAT);
    if (prior.length >= MAX_MESSAGES_PER_CHAT) {
      return errorResponse(c, "conflict", "This chat is full. Start a new chat to keep going.");
    }

    const prep = await prepare(c, "chat");
    if (!prep.ok) return prep.res;
    const { key, refundKeys } = prep;
    const refund = () => defer(c, refundQuota(c.env, refundKeys));

    const provider: AiProvider = deps.aiProvider(key.apiKey);
    if (web && !provider.supportsWeb) {
      refund();
      return errorResponse(c, "validation", "Web search is not available for this provider");
    }

    // The newest turns that fit the budget, oldest first.
    const history: Array<{ role: "user" | "model"; text: string }> = [];
    let chars = 0;
    for (const m of prior.slice(-HISTORY_MAX_MESSAGES).reverse()) {
      chars += m.content.length;
      if (chars > HISTORY_MAX_CHARS) break;
      history.unshift({ role: m.role === "user" ? "user" : "model", text: m.content });
    }

    const route = AGENT_ROUTES[agent];
    const built = chatPrompt({ agent, userPrompt: prompt, web });
    const abort = new AbortController();
    c.req.raw.signal?.addEventListener("abort", () => abort.abort());
    const iterator = provider
      .stream({ system: built.system, user: built.user, history, model: route.model, maxOutputTokens: route.maxOutputTokens, temperature: route.temperature, web, signal: abort.signal })
      [Symbol.asyncIterator]();

    // Open the upstream before committing to a 200: an immediate provider failure is a normal JSON error
    // and leaves nothing behind in the chat.
    let first: IteratorResult<AiEvent>;
    try {
      first = await iterator.next();
    } catch (err) {
      refund();
      const m = mapProviderError(c, err, key.kind, "chat");
      return errorResponse(c, m.code, m.message, m.resetAt);
    }

    const userId = c.get("userId");
    const startedAt = nowSeconds();
    const userMessageId = ulid();
    // The question is saved as soon as the answer is flowing, in the same batch that retitles a new chat.
    const firstTurn = prior.length === 0 && chat.title === "New chat";
    await db.batch([
      db.insert(chatMessages).values({ id: userMessageId, chatId: chat.id, role: "user", content: prompt, createdAt: startedAt }),
      db.update(chats).set(firstTurn ? { title: titleFrom(prompt), updatedAt: startedAt } : { updatedAt: startedAt }).where(and(eq(chats.id, chat.id), eq(chats.userId, userId))),
    ]);

    const encoder = new TextEncoder();
    let pending: IteratorResult<AiEvent> | undefined = first;
    let answer = "";
    let tokensIn = 0;
    let tokensOut = 0;
    let settled = false;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      if (answer.length === 0) {
        refund(); // nothing was delivered, so nothing is charged
        return;
      }
      const stored = answer.slice(0, MAX_STORED_ANSWER_CHARS);
      defer(
        c,
        (async () => {
          const at = nowSeconds();
          await db.batch([
            db.insert(chatMessages).values({ id: ulid(), chatId: chat.id, role: "assistant", content: stored, createdAt: at }),
            db.update(chats).set({ updatedAt: at }).where(eq(chats.id, chat.id)),
          ]);
          await recordUsage(c.env, {
            day: utcDay(),
            orgId: "personal",
            userId,
            provider: provider.id,
            model: route.model,
            tokensIn: tokensIn || Math.ceil((built.system.length + built.user.length) / 4),
            tokensOut: tokensOut || Math.ceil(answer.length / 4),
          });
        })(),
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
            settle();
            return;
          }
          if (r.value.type === "text") {
            answer += r.value.text;
            controller.enqueue(encoder.encode(formatSseEvent({ event: "text", data: { text: r.value.text } })));
          } else {
            tokensIn = r.value.tokensIn;
            tokensOut = r.value.tokensOut;
          }
        } catch (err) {
          const m = mapProviderError(c, err, key.kind, "chat");
          const { error } = errorBody(m.code, m.message, m.resetAt);
          controller.enqueue(encoder.encode(formatSseEvent({ event: "error", data: { error } })));
          controller.close();
          settle(); // what the person already saw is kept
        }
      },
      cancel() {
        abort.abort();
        void iterator.return?.().catch(() => undefined);
        settle();
      },
    });
    return new Response(stream, { headers: SSE_HEADERS });
  };

  return { list, create, read, remove, send };
}

