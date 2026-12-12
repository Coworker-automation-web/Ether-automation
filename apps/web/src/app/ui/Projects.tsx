import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useApi } from "../lib/client/context";
import { describeError } from "../lib/errors";
import { formatRelativeTime } from "../lib/format";
import { queryKeys, useMe, usePersonalWorkspaces } from "../lib/queries";
import { showToast } from "../lib/toast";
import { Ico } from "./Ico";
import { ErrorNotice, Loading } from "./bits";
import { Modal } from "./Modal";

export function Projects() {
  const me = useMe();
  const personal = usePersonalWorkspaces();
  const api = useApi();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const now = Math.floor(Date.now() / 1000);

  const create = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    try {
      const ws = await api.createPersonalWorkspace(title.trim() || "Untitled");
      await qc.invalidateQueries({ queryKey: queryKeys.personal() });
      setOpen(false);
      setTitle("");
      nav(`/app/p/${encodeURIComponent(ws.id)}`);
    } catch (err) {
      showToast(describeError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="ap-head" style={{ display: "flex", justifyContent: "space-between", gap: 16, flexWrap: "wrap", alignItems: "flex-end" }}>
        <div>
          <h2 className="ap-h2">Your <em>projects</em></h2>
          <p className="ap-lede">Every project is a live workspace with history and AI.</p>
        </div>
        <button type="button" className="ui-btn primary" onClick={() => setOpen(true)}><Ico n="plus" /> New private project</button>
      </div>

      <div className="ap-row"><h3>Team projects</h3></div>
      {me.isPending ? <Loading rows={1} /> : null}
      {me.isError ? <ErrorNotice error={me.error} onRetry={() => void me.refetch()} /> : null}
      <div className="ap-grid">
        {(me.data?.memberships ?? []).map((m, i) => (
          <Link key={m.orgId} className="ap-proj" to={`/app/o/${encodeURIComponent(m.orgId)}/w/${encodeURIComponent(m.publicWorkspaceId)}`}>
            <span className={`th t${i % 4}`}><span className="ui-pill">{m.role}</span></span>
            <span className="bd"><strong>Public Workspace</strong><span>{m.orgName}</span></span>
          </Link>
        ))}
      </div>

      <div className="ap-row"><h3>Private projects</h3></div>
      {personal.isPending ? <Loading rows={1} /> : null}
      {personal.isError ? <ErrorNotice error={personal.error} onRetry={() => void personal.refetch()} /> : null}
      <div className="ap-grid">
        {(personal.data ?? []).map((w, i) => (
          <Link key={w.id} className="ap-proj" to={`/app/p/${encodeURIComponent(w.id)}`}>
            <span className={`th t${(i + 2) % 4}`}><span className="ui-pill">Private</span></span>
            <span className="bd"><strong>{w.title}</strong><span>Updated {formatRelativeTime(now, w.updatedAt)}</span></span>
          </Link>
        ))}
      </div>

      <Modal open={open} onOpenChange={setOpen} title="New private project" description="Only you can see it.">
        <form onSubmit={(e) => void create(e)} style={{ display: "grid", gap: 14 }}>
          <label className="ui-field">Title
            <input value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} placeholder="Untitled" autoFocus />
          </label>
          <div className="actions">
            <button type="button" className="ui-btn ghost" onClick={() => setOpen(false)}>Cancel</button>
            <button type="submit" className="ui-btn primary" disabled={busy}>Create</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
