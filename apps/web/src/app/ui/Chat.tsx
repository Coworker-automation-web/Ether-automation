import { AI_AGENTS, AI_MODEL_FAMILIES, type AiAgent, type ChatMessage } from "@ether/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import { Link, useLocation, useNavigate, useParams } from "react-router-dom";
import { useApi } from "../lib/client/context";
import { describeError, fromApiError, isAbortError } from "../lib/errors";
import { ERROR_STATUS } from "@ether/shared";
import { formatRelativeTime, formatResetTime } from "../lib/format";
import { queryKeys, useChat, useChats } from "../lib/queries";
import { showToast } from "../lib/toast";
import { Ico, ModelGlyph } from "./Ico";
import { Markdown } from "./Markdown";
import { ErrorNotice, Loading } from "./bits";

const AGENT_LABEL: Record<AiAgent, string> = { default: "Default", fast: "Fast", creative: "Creative", research: "Research" };
const SUGGESTIONS = ["Plan a product launch in 5 steps", "Explain Durable Objects simply", "Draft a friendly project update"];

export function AiRoute() {
  const { model = "gemini" } = useParams();
  const family = AI_MODEL_FAMILIES.find((m) => m.id === model);
  if (!family) return <div className="ui-notice error" role="alert">That model doesn&apos;t exist.</div>;
  if (!family.available) {
    return (
      <div className="ui-card ch-soon">
        <div className="ch-glyph"><ModelGlyph model={family.id} /></div>
        <h2>{family.name} is coming soon</h2>
        <p>Ether is free and runs on Gemini today. {family.name} will appear here when it is released, with the same saved chats.</p>
        <Link className="ui-btn primary" to="/app/ai/gemini">Chat with Gemini</Link>
      </div>
    );
  }
  return <GeminiChat />;
}

function GeminiChat() {
  const { chatId } = useParams();
  const nav = useNavigate();
  const api = useApi();
  const qc = useQueryClient();
  const chats = useChats();
  const chat = useChat(chatId ?? null);
  const loc = useLocation();
  const firstPrompt = (loc.state as { first?: string } | null)?.first;

  const [text, setText] = useState("");
  const [agent, setAgent] = useState<AiAgent>("default");
  const [web, setWeb] = useState(false);
  const [pending, setPending] = useState<{ user: string; reply: string } | null>(null);
  const [error, setError] = useState<unknown>(null);
  const abort = useRef<AbortController | null>(null);
  const bottom = useRef<HTMLDivElement | null>(null);
  const autoSent = useRef<string | null>(null);
  const now = Math.floor(Date.now() / 1000);

  useEffect(() => () => abort.current?.abort(), []);
  useEffect(() => {
    setPending(null);
    setError(null);
  }, [chatId]);
  useEffect(() => {
    bottom.current?.scrollIntoView({ block: "end" });
  }, [pending?.reply, chat.data?.messages.length]);

  const send = useCallback(
    async (id: string, prompt: string): Promise<void> => {
      setError(null);
      setPending({ user: prompt, reply: "" });
      const ctrl = new AbortController();
      abort.current = ctrl;
      let reply = "";
      try {
        for await (const ev of api.sendChatMessage(id, { prompt, agent, web }, ctrl.signal)) {
          if (ev.event === "text") {
            reply += ev.data.text;
            setPending({ user: prompt, reply });
          } else if (ev.event === "error") {
            throw fromApiError(ev.data, ERROR_STATUS[ev.data.error.code]);
          }
        }
      } catch (err) {
        if (!isAbortError(err)) setError(err);
      } finally {
        abort.current = null;
        await Promise.all([qc.invalidateQueries({ queryKey: queryKeys.chat(id) }), qc.invalidateQueries({ queryKey: queryKeys.chats() })]);
        setPending(null);
      }
    },
    [api, agent, web, qc],
  );

  // A chat started from the Home box carries its first message in the navigation state.
  useEffect(() => {
    if (chatId && firstPrompt && autoSent.current !== chatId && chat.data && chat.data.messages.length === 0) {
      autoSent.current = chatId;
      nav(loc.pathname, { replace: true, state: null });
      void send(chatId, firstPrompt);
    }
  }, [chatId, firstPrompt, chat.data, send, nav, loc.pathname]);

  const newChat = async (): Promise<string | null> => {
    try {
      const c = await api.createChat();
      await qc.invalidateQueries({ queryKey: queryKeys.chats() });
      return c.id;
    } catch (err) {
      showToast(describeError(err).message);
      return null;
    }
  };

  const onSubmit = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    const prompt = text.trim();
    if (!prompt || pending) return;
    setText("");
    let id = chatId ?? null;
    if (!id) {
      id = await newChat();
      if (!id) {
        setText(prompt);
        return;
      }
      nav(`/app/ai/gemini/${encodeURIComponent(id)}`, { replace: true });
    }
    await send(id, prompt);
  };

  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>): void => {
    if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void onSubmit();
    }
  };

  const remove = async (id: string): Promise<void> => {
    try {
      await api.deleteChat(id);
      await qc.invalidateQueries({ queryKey: queryKeys.chats() });
      if (id === chatId) nav("/app/ai/gemini");
    } catch (err) {
      showToast(describeError(err).message);
    }
  };

  const messages: ChatMessage[] = chat.data?.messages ?? [];
  const showEmpty = messages.length === 0 && !pending;
  const err = error ? describeError(error) : null;

  return (
    <div className="ch">
      <div className="ch-main">
        <div className="ch-head">
          <span className="ch-glyph"><ModelGlyph model="gemini" /></span>
          <div className="nm">
            <strong>{chat.data?.chat.title ?? "Gemini"}</strong>
            <span>Free Gemini model</span>
          </div>
          <div className="opts">
            <label className="ui-sr" htmlFor="agent">Agent</label>
            <select id="agent" value={agent} onChange={(e) => setAgent(e.target.value as AiAgent)}>
              {AI_AGENTS.map((a) => (
                <option key={a} value={a}>{AGENT_LABEL[a]} agent</option>
              ))}
            </select>
            <button type="button" className="ch-switch" aria-pressed={web} onClick={() => setWeb((v) => !v)}>
              <Ico n="globe" className="" /> Web
            </button>
          </div>
        </div>

        <div className="ch-thread" aria-live="polite">
          {chatId && chat.isPending ? <Loading rows={2} /> : null}
          {chatId && chat.isError ? <ErrorNotice error={chat.error} onRetry={() => void chat.refetch()} /> : null}
          {showEmpty && !(chatId && chat.isPending) ? (
            <div className="ch-empty">
              <h2>What can I help with?</h2>
              <p>Ask Gemini anything. Your chats are saved here.</p>
              <div className="ch-suggest">
                {SUGGESTIONS.map((s) => (
                  <button key={s} type="button" onClick={() => setText(s)}>{s}</button>
                ))}
              </div>
            </div>
          ) : null}
          {messages.map((m) => (
            <Bubble key={m.id} role={m.role} text={m.content} />
          ))}
          {pending ? (
            <>
              {messages.at(-1)?.content === pending.user && messages.at(-1)?.role === "user" ? null : <Bubble role="user" text={pending.user} />}
              <Bubble role="assistant" text={pending.reply} streaming />
            </>
          ) : null}
          {err ? (
            <div className="ui-notice error" role="alert">
              <Ico n="alert" />
              <span>
                {err.message}
                {err.resetAt ? ` Resets around ${formatResetTime(err.resetAt)}.` : ""}
              </span>
            </div>
          ) : null}
          <div ref={bottom} />
        </div>

        <form className="ch-composer" onSubmit={(e) => void onSubmit(e)}>
          <label className="ui-sr" htmlFor="chat-input">Message</label>
          <textarea id="chat-input" rows={1} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKey} placeholder="Message Gemini…" maxLength={4000} />
          {pending ? (
            <button type="button" className="ch-send" aria-label="Stop" onClick={() => abort.current?.abort()}>
              <Ico n="close" />
            </button>
          ) : (
            <button type="submit" className="ch-send" aria-label="Send" disabled={text.trim() === ""}>
              <Ico n="send" />
            </button>
          )}
        </form>
      </div>

      <aside className="ch-side" aria-label="Chat history">
        <div className="ch-side-top">
          <h3>History</h3>
          <button
            type="button"
            className="ui-btn ghost sm"
            onClick={() => {
              setText("");
              nav("/app/ai/gemini");
            }}
          >
            <Ico n="plus" /> New
          </button>
        </div>
        <div className="ch-list">
          {chats.isPending ? <Loading rows={3} /> : null}
          {chats.isError ? <ErrorNotice error={chats.error} onRetry={() => void chats.refetch()} /> : null}
          {chats.data?.length === 0 ? <p className="ap-lede" style={{ padding: 8 }}>No saved chats yet.</p> : null}
          {(chats.data ?? []).map((c) => (
            <div key={c.id} className="ch-item" aria-current={c.id === chatId}>
              <Link className="tx" to={`/app/ai/gemini/${encodeURIComponent(c.id)}`} style={{ textDecoration: "none", color: "inherit" }}>
                <strong>{c.title}</strong>
                <span>{formatRelativeTime(now, c.updatedAt)}</span>
              </Link>
              <button type="button" className="del" aria-label={`Delete chat ${c.title}`} onClick={() => void remove(c.id)}>
                <Ico n="trash" />
              </button>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}

function Bubble({ role, text, streaming = false }: { role: "user" | "assistant"; text: string; streaming?: boolean }) {
  return (
    <div className={`ch-msg ${role}`}>
      <span className="ch-av" aria-hidden="true">{role === "user" ? "You" : <Ico n="ai" />}</span>
      <div className={`ch-bubble${streaming ? " ch-cursor" : ""}`}>{role === "user" ? text : <Markdown text={text} />}</div>
    </div>
  );
}
