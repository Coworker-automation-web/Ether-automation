import { useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import { useApi } from "../lib/client/context";
import { describeError } from "../lib/errors";
import { queryKeys, useMe } from "../lib/queries";
import { showToast } from "../lib/toast";
import { Ico } from "./Ico";
import { ErrorNotice, Loading, markClass } from "./bits";
import { Modal } from "./Modal";

export function Orgs() {
  const me = useMe();
  const api = useApi();
  const qc = useQueryClient();
  const nav = useNavigate();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [joinError, setJoinError] = useState<string | null>(null);
  const [createError, setCreateError] = useState<string | null>(null);

  const create = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setCreateError(null);
    try {
      const org = await api.createOrg(name);
      await qc.invalidateQueries({ queryKey: queryKeys.me() });
      setCreating(false);
      setName("");
      showToast(`Created ${org.name}`);
      nav(`/app/o/${encodeURIComponent(org.id)}/settings`);
    } catch (err) {
      setCreateError(describeError(err).message);
    } finally {
      setBusy(false);
    }
  };

  const join = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || key.trim() === "") return;
    setBusy(true);
    setJoinError(null);
    try {
      const r = await api.joinOrg(key);
      await qc.invalidateQueries({ queryKey: queryKeys.me() });
      setKey("");
      showToast(`Joined ${r.org.name} as ${r.role}`);
    } catch (err) {
      setJoinError(describeError(err).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="ap-head">
        <h2 className="ap-h2">Your <em>organisations</em></h2>
        <p className="ap-lede">Each organisation has its own Public Workspace, members, roles and files.</p>
      </div>

      {me.isPending ? <Loading /> : null}
      {me.isError ? <ErrorNotice error={me.error} onRetry={() => void me.refetch()} /> : null}

      {me.data ? (
        <div className="ap-grid">
          {me.data.memberships.map((m) => (
            <article key={m.orgId} className="ui-card ap-org">
              <div className="top">
                <span className={`ap-mark ${markClass(m.orgId)}`}>{m.orgName.slice(0, 2).toUpperCase()}</span>
                <div className="nm"><strong>{m.orgName}</strong><span>Public Workspace</span></div>
                <span className={`ui-pill ${m.role}`}>{m.role}</span>
              </div>
              <div className="ap-actions">
                <Link className="ui-btn primary" to={`/app/o/${encodeURIComponent(m.orgId)}/w/${encodeURIComponent(m.publicWorkspaceId)}`}>Open</Link>
                <Link className="ui-btn ghost" to={`/app/o/${encodeURIComponent(m.orgId)}/settings`}>
                  <Ico n="settings" /> Manage
                </Link>
              </div>
            </article>
          ))}
          <button type="button" className="ui-card ap-org ap-create" onClick={() => setCreating(true)}>
            <span className="ico"><Ico n="plus" /></span>
            <h3>Create organisation</h3>
            <p>You become its Admin and can invite your team with passkeys.</p>
          </button>
        </div>
      ) : null}

      <section className="ui-card ap-join" aria-labelledby="join-h">
        <form className="l" onSubmit={(e) => void join(e)}>
          <h3 id="join-h">Join with a passkey</h3>
          <p>Paste the passkey an Admin sent you. It looks like <b>ETH-XXXX-XXXX-XXXX-XXXX-XXXX</b>.</p>
          <div className="row">
            <label className="ui-sr" htmlFor="passkey">Passkey</label>
            <input id="passkey" className="ui-input" value={key} onChange={(e) => setKey(e.target.value)} placeholder="ETH-…" autoComplete="off" spellCheck={false} />
            <button className="ui-btn primary" type="submit" disabled={busy || key.trim() === ""}>Join</button>
          </div>
          {joinError ? <div className="ui-notice error" role="alert"><Ico n="alert" /><span>{joinError}</span></div> : null}
        </form>
        <div className="r" aria-hidden="true">
          <div>
            Passkey
            <code>ETH-7K2M-Q9XA-…</code>
            Gives you a role in the team
          </div>
        </div>
      </section>

      <Modal open={creating} onOpenChange={setCreating} title="Create organisation" description="Pick a name. You can rename nothing later, so choose well.">
        <form onSubmit={(e) => void create(e)} style={{ display: "grid", gap: 14 }}>
          <label className="ui-field">
            Name
            <input value={name} onChange={(e) => setName(e.target.value)} minLength={2} maxLength={80} required autoFocus />
          </label>
          {createError ? <div className="ui-notice error" role="alert"><span>{createError}</span></div> : null}
          <div className="actions">
            <button type="button" className="ui-btn ghost" onClick={() => setCreating(false)}>Cancel</button>
            <button type="submit" className="ui-btn primary" disabled={busy || name.trim().length < 2}>Create</button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
