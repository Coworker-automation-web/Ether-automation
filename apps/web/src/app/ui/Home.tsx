import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useApi } from "../lib/client/context";
import { formatRelativeTime } from "../lib/format";
import { describeError } from "../lib/errors";
import { useChats, useFiles, useMe, usePersonalWorkspaces } from "../lib/queries";
import { showToast } from "../lib/toast";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "../lib/queries";
import { Ico, ModelGlyph } from "./Ico";
import { Empty, markClass } from "./bits";

function greeting(): string {
  const h = new Date().getHours();
  return h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

export function Home() {
  const me = useMe();
  const chats = useChats();
  const personal = usePersonalWorkspaces();
  const files = useFiles();
  const api = useApi();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [prompt, setPrompt] = useState("");
  const [busy, setBusy] = useState(false);
  const first = me.data?.user.name.split(" ")[0] ?? "";
  const orgs = me.data?.memberships ?? [];
  const now = Math.floor(Date.now() / 1000);

  const start = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    const text = prompt.trim();
    if (!text || busy) return;
    setBusy(true);
    try {
      const chat = await api.createChat();
      await qc.invalidateQueries({ queryKey: queryKeys.chats() });
      nav(`/app/ai/gemini/${encodeURIComponent(chat.id)}`, { state: { first: text } });
    } catch (err) {
      showToast(describeError(err).message);
      setBusy(false);
    }
  };

  const newPersonal = async (): Promise<void> => {
    try {
      const ws = await api.createPersonalWorkspace("Untitled");
      await qc.invalidateQueries({ queryKey: queryKeys.personal() });
      nav(`/app/p/${encodeURIComponent(ws.id)}`);
    } catch (err) {
      showToast(describeError(err).message);
    }
  };

  const stats: ReadonlyArray<readonly [string, string | number, Parameters<typeof Ico>[0]["n"]]> = [
    ["Organisations", orgs.length, "org"],
    ["Projects", (personal.data?.length ?? 0) + orgs.length, "proj"],
    ["Gemini chats", chats.data?.length ?? 0, "chat"],
    ["Files", files.data?.length ?? 0, "files"],
  ];

  return (
    <div>
      <div className="ap-head">
        <h2 className="ap-h2">
          {greeting()}
          {first ? <>, <em>{first}</em></> : null}
        </h2>
        <p className="ap-lede">Everything is free. Ask Gemini, start a document or open a team workspace.</p>
      </div>

      <section className="ui-card ap-omni" aria-label="Ask Gemini">
        <div className="ap-omni-top">
          <h3><i /> Ask anything</h3>
          <div className="ap-models">
            <span className="ui-chip on">Gemini</span>
            <span className="ui-chip soon">Claude <small>Soon</small></span>
            <span className="ui-chip soon">GPT <small>Soon</small></span>
            <span className="ui-chip soon">Stitch <small>Soon</small></span>
          </div>
        </div>
        <form onSubmit={(e) => void start(e)}>
          <label className="wrap">
            <span className="ui-sr">Message for Gemini</span>
            <Ico n="ai" className="" />
            <input className="ui-input" style={{ border: 0, background: "transparent", boxShadow: "none", padding: "11px 0" }} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Ask Gemini to plan, write or explain…" maxLength={4000} />
          </label>
          <button className="ui-btn primary" type="submit" disabled={busy || prompt.trim() === ""}>
            Start chat <Ico n="send" />
          </button>
        </form>
        <p className="hint">Chats are saved so you can come back to them. Free daily limits apply.</p>
      </section>

      <div className="ap-stats">
        {stats.map(([label, value, icon]) => (
          <div className="ap-stat" key={label}>
            <span className="ico"><Ico n={icon} /></span>
            <b>{value}</b>
            <span>{label}</span>
          </div>
        ))}
      </div>

      <div className="ap-quick">
        <button type="button" className="ap-qa" onClick={() => void newPersonal()}>
          <span className="ico"><Ico n="doc" /></span>
          <span><strong>New document</strong><span>Private workspace</span></span>
        </button>
        <Link className="ap-qa" to="/app/orgs">
          <span className="ico"><Ico n="org" /></span>
          <span><strong>Organisations</strong><span>Create or join</span></span>
        </Link>
        <Link className="ap-qa" to="/app/ai/gemini">
          <span className="ico"><Ico n="chat" /></span>
          <span><strong>Chat with Gemini</strong><span>Saved history</span></span>
        </Link>
        <Link className="ap-qa" to="/app/files">
          <span className="ico"><Ico n="upload" /></span>
          <span><strong>Files</strong><span>Upload and share</span></span>
        </Link>
      </div>

      <div className="ap-home">
        <section aria-labelledby="h-ws">
          <div className="ap-row">
            <h3 id="h-ws">Workspaces</h3>
            <Link className="ap-link" to="/app/projects">All projects <Ico n="arrow" /></Link>
          </div>
          {personal.isPending && me.isPending ? null : (personal.data?.length ?? 0) + orgs.length === 0 ? (
            <Empty title="No workspaces yet" action={<button className="ui-btn primary sm" type="button" onClick={() => void newPersonal()}>Create one</button>}>
              Start a private document, or join a team.
            </Empty>
          ) : (
            <div className="ap-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(240px, 1fr))" }}>
              {(personal.data ?? []).slice(0, 3).map((w) => (
                <Link key={w.id} className="ap-tile" to={`/app/p/${encodeURIComponent(w.id)}`}>
                  <span className="top">
                    <span className={`ap-mark ${markClass(w.id)}`}>{w.title.slice(0, 2).toUpperCase()}</span>
                    <span className="nm"><strong>{w.title}</strong><span>Private</span></span>
                  </span>
                  <span className="foot"><span>Updated {formatRelativeTime(now, w.updatedAt)}</span><span className="open">Open <Ico n="arrow" /></span></span>
                </Link>
              ))}
              {orgs.slice(0, 3).map((m) => (
                <Link key={m.orgId} className="ap-tile" to={`/app/o/${encodeURIComponent(m.orgId)}/w/${encodeURIComponent(m.publicWorkspaceId)}`}>
                  <span className="top">
                    <span className={`ap-mark ${markClass(m.orgId)}`}>{m.orgName.slice(0, 2).toUpperCase()}</span>
                    <span className="nm"><strong>{m.orgName}</strong><span>Public Workspace</span></span>
                    <span className={`ui-pill ${m.role}`}>{m.role}</span>
                  </span>
                  <span className="foot"><span>Team</span><span className="open">Open <Ico n="arrow" /></span></span>
                </Link>
              ))}
            </div>
          )}
        </section>

        <section aria-labelledby="h-chats">
          <div className="ap-row">
            <h3 id="h-chats">Recent chats</h3>
            <Link className="ap-link" to="/app/ai/gemini">Open <Ico n="arrow" /></Link>
          </div>
          {(chats.data?.length ?? 0) === 0 ? (
            <Empty title="No chats yet">Ask Gemini something above to start one.</Empty>
          ) : (
            <div className="ap-stack">
              {(chats.data ?? []).slice(0, 5).map((c) => (
                <Link key={c.id} className="ap-chatrow" to={`/app/ai/gemini/${encodeURIComponent(c.id)}`}>
                  <span className="gl"><ModelGlyph model={c.model} /></span>
                  <span className="tx"><strong>{c.title}</strong><span>{formatRelativeTime(now, c.updatedAt)}</span></span>
                </Link>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
