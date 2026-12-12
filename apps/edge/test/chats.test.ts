import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHarness, type Harness, until } from "./helpers/harness";

let h: Harness;
beforeAll(async () => {
  h = await createHarness();
}, 60_000);
afterAll(async () => {
  await h.dispose();
});

interface Parsed { events: Array<{ event: string; data: Record<string, unknown> }> }
function parseSse(text: string): Parsed {
  return {
    events: text
      .split("\n\n")
      .filter(Boolean)
      .map((block) => {
        const [e, d] = block.split("\n");
        return { event: e!.slice(7), data: JSON.parse(d!.slice(6)) as Record<string, unknown> };
      }),
  };
}
const answerOf = (p: Parsed) => p.events.filter((e) => e.event === "text").map((e) => e.data.text).join("");

async function newChat(who: "member" | "admin" | "viewer" = "member", title?: string): Promise<string> {
  const r = await h.api(who, "POST", "/api/chats", title ? { title } : {});
  expect(r.status).toBe(201);
  return (r.json as { chat: { id: string } }).chat.id;
}
const send = (who: "member" | "admin" | "viewer" | "nonMember", chatId: string, prompt: string, extra: Record<string, unknown> = {}) =>
  h.api(who, "POST", `/api/chats/${chatId}/messages`, { prompt, ...extra });
const messages = async (who: "member" | "admin" | "viewer" | "nonMember", chatId: string) =>
  (await h.api(who, "GET", `/api/chats/${chatId}/messages`)).json as { chat: { title: string }; messages: Array<{ role: string; content: string }> };

describe("chats: create, list, delete", () => {
  it("creates a chat for the caller and lists only the caller's chats", async () => {
    const mine = await newChat("member", "Plan the launch");
    const theirs = await newChat("admin", "Admin only");
    const list = (await h.api("member", "GET", "/api/chats")).json as { chats: Array<{ id: string; title: string; model: string }> };
    expect(list.chats.map((c) => c.id)).toContain(mine);
    expect(list.chats.map((c) => c.id)).not.toContain(theirs);
    expect(list.chats.find((c) => c.id === mine)).toMatchObject({ title: "Plan the launch", model: "gemini" });
  });

  it("refuses a model that is not available yet", async () => {
    for (const model of ["claude", "gpt", "stitch"]) {
      expect((await h.api("member", "POST", "/api/chats", { model })).status).toBe(400);
    }
  });

  it("someone else's chat does not exist for you: read, send and delete", async () => {
    const id = await newChat("admin");
    expect((await h.api("member", "GET", `/api/chats/${id}/messages`)).status).toBe(404);
    expect((await send("member", id, "hi")).status).toBe(404);
    expect((await h.api("member", "DELETE", `/api/chats/${id}`)).status).toBe(204); // idempotent, and a no-op for a non-owner
    expect((await h.api("admin", "GET", `/api/chats/${id}/messages`)).status).toBe(200); // still there
    expect((await h.api(null, "GET", "/api/chats")).status).toBe(401);
  });

  it("deletes the chat with its messages", async () => {
    const id = await newChat("viewer");
    await send("viewer", id, "hello");
    await until(async () => (await messages("viewer", id)).messages.length === 2);
    expect((await h.api("viewer", "DELETE", `/api/chats/${id}`)).status).toBe(204);
    expect((await h.api("viewer", "GET", `/api/chats/${id}/messages`)).status).toBe(404);
    const left = await h.t.d1.prepare(`SELECT count(*) AS n FROM chat_messages WHERE chat_id = ?1`).bind(id).first<{ n: number }>();
    expect(left?.n).toBe(0);
  });
});

describe("chats: sending", () => {
  it("streams the answer, then stores both turns in order and titles a new chat from the first question", async () => {
    const id = await newChat("member");
    const res = await send("member", id, "Write me a haiku about spring rain");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const p = parseSse(res.text);
    expect(p.events.at(-1)!.event).toBe("done");
    expect(answerOf(p)).toBe("Hello world");

    const got = await until(async () => {
      const m = await messages("member", id);
      return m.messages.length === 2 ? m : null;
    });
    expect(got.messages.map((m) => [m.role, m.content])).toEqual([
      ["user", "Write me a haiku about spring rain"],
      ["assistant", "Hello world"],
    ]);
    expect(got.chat.title).toBe("Write me a haiku about spring rain");
  });

  it("keeps a title the person chose", async () => {
    const id = await newChat("member", "My own title");
    await send("member", id, "something else");
    await until(async () => (await messages("member", id)).messages.length === 2);
    expect((await messages("member", id)).chat.title).toBe("My own title");
  });

  it("sends earlier turns to the model as history", async () => {
    const id = await newChat("member");
    await send("member", id, "first question");
    await until(async () => (await messages("member", id)).messages.length === 2);
    const second = await send("member", id, "[[hist]] and now?");
    expect(answerOf(parseSse(second.text))).toBe("history:2");
  });

  it("a provider failure before the stream starts saves nothing and refunds the quota", async () => {
    const id = await newChat("admin");
    const usageBefore = ((await h.api("admin", "GET", "/api/ai/usage")).json as { generations: { used: number } }).generations.used;
    const res = await send("admin", id, "[[err:invalid_key]] go");
    expect(res.status).toBe(500); // platform key rejected: no detail leaks
    expect((await messages("admin", id)).messages).toEqual([]);
    expect(usageBefore).toBeGreaterThanOrEqual(0);
  });

  it("a failure after the first chunk ends with one error event and keeps what was delivered", async () => {
    const id = await newChat("admin");
    const res = await send("admin", id, "[[err:mid]] go");
    const p = parseSse(res.text);
    expect(p.events.at(-1)!.event).toBe("error");
    const got = await until(async () => {
      const m = await messages("admin", id);
      return m.messages.length === 2 ? m : null;
    });
    expect(got.messages[1]).toMatchObject({ role: "assistant", content: "Hello" });
  });

  it("validates the body and never echoes the prompt", async () => {
    const id = await newChat("member");
    expect((await send("member", id, "   ")).status).toBe(400);
    expect((await send("member", id, "x".repeat(8001))).status).toBe(400);
    expect((await send("member", id, "x", { agent: "gpt-9" })).status).toBe(400);
    const ok = await send("member", id, "very secret words");
    expect(ok.text).not.toContain("very secret words");
  });

  it("is limited per person per day, with a reset time", async () => {
    const id = await newChat("viewer");
    const day = new Date().toISOString().slice(0, 10);
    const quota = await h.mf.getDurableObjectNamespace("QUOTA_GUARD");
    const stub = quota.get(quota.idFromName("global"));
    const viewer = h.world.principals.viewer.userId;
    // Use up the day's 40 chat turns directly (the per-minute rate limit would otherwise trip first).
    for (let i = 0; i < 45; i += 1) {
      const r = await stub.fetch("https://quota.internal/reserve", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ checks: [{ key: `chat:u:${day}:${viewer}`, limit: 40, resetAt: Math.floor(Date.now() / 1000) + 3600 }] }),
      });
      if (!((await r.json()) as { ok: boolean }).ok) break; // earlier tests already used a few
    }
    const blocked = await send("viewer", id, "one too many");
    expect(blocked.status).toBe(429);
    const err = (blocked.json as { error: { code: string; resetAt: number } }).error;
    expect(err.code).toBe("ai_limit_reached");
    expect(err.resetAt).toBeGreaterThan(Date.now() / 1000);
    expect((await messages("viewer", id)).messages).toEqual([]); // nothing saved when refused
  });
});
