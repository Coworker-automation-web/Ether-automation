import { ASSIGNABLE_ROLES, KEY_ROLES, can, canChangeRole, canRemoveMember, canTransferAdmin, type Member, type Role } from "@ether/shared";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState, type FormEvent } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { useApi } from "../lib/client/context";
import { describeError } from "../lib/errors";
import { formatRelativeTime } from "../lib/format";
import { queryKeys, useMe, useMembers, useRoleKeys } from "../lib/queries";
import { showToast } from "../lib/toast";
import { Ico } from "./Ico";
import { ErrorNotice, Loading, initials } from "./bits";

export function OrgSettings() {
  const { orgId = "" } = useParams();
  const me = useMe();
  const m = me.data?.memberships.find((x) => x.orgId === orgId);
  if (me.isPending) return <Loading />;
  if (!m) return <div className="ui-notice error" role="alert"><span>You aren&apos;t a member of this organisation.</span></div>;
  const role = m.role;
  return (
    <div>
      <div className="ap-head">
        <h2 className="ap-h2">{m.orgName}</h2>
        <p className="ap-lede">You are <span className={`ui-pill ${role}`}>{role}</span>{" "}
          <Link className="ap-link" to={`/app/o/${encodeURIComponent(orgId)}/w/${encodeURIComponent(m.publicWorkspaceId)}`}>Open Public Workspace <Ico n="arrow" /></Link>
        </p>
      </div>
      <MembersSection orgId={orgId} role={role} myId={me.data?.user.id ?? ""} />
      {can(role, "key.mint") ? <KeysSection orgId={orgId} /> : null}
      {can(role, "aikey.manage", { aiKeyDelegated: m.aiKeyDelegated }) ? <AiKeySection orgId={orgId} /> : null}
    </div>
  );
}

function MembersSection({ orgId, role, myId }: { orgId: string; role: Role; myId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const nav = useNavigate();
  const members = useMembers(orgId);
  const refresh = (): Promise<void> => qc.invalidateQueries({ queryKey: queryKeys.members(orgId) });
  const fail = (err: unknown): void => {
    showToast(describeError(err).message);
  };
  const now = Math.floor(Date.now() / 1000);

  const change = (mem: Member, next: Role): void => {
    if (next === "admin") return;
    api.changeRole(orgId, mem.userId, next).then(refresh, fail);
  };
  const remove = (mem: Member): void => {
    if (!window.confirm(`Remove ${mem.name} from this organisation?`)) return;
    api.removeMember(orgId, mem.userId).then(refresh, fail);
  };
  const transfer = (mem: Member): void => {
    if (!window.confirm(`Make ${mem.name} the Admin? You will become an executive.`)) return;
    api.transferAdmin(orgId, mem.userId).then(async () => {
      await Promise.all([refresh(), qc.invalidateQueries({ queryKey: queryKeys.me() })]);
      nav(`/app/orgs`);
    }, fail);
  };

  return (
    <section className="ui-card ap-section" aria-labelledby="mem-h">
      <h3 id="mem-h">Members</h3>
      {members.isPending ? <Loading rows={2} /> : null}
      {members.isError ? <ErrorNotice error={members.error} onRetry={() => void members.refetch()} /> : null}
      {members.data ? (
        <div className="ap-scroll">
          <table className="ap-table">
            <thead><tr><th>Member</th><th>Role</th><th>Joined</th><th><span className="ui-sr">Actions</span></th></tr></thead>
            <tbody>
              {members.data.map((mem) => {
                const self = mem.userId === myId;
                const editable = !self && mem.role !== "admin" && canChangeRole(role, mem.role, "member");
                return (
                  <tr key={mem.userId}>
                    <td>
                      <div className="who">
                        <span className="ap-avatar">{mem.picture ? <img src={mem.picture} alt="" referrerPolicy="no-referrer" /> : initials(mem.name)}</span>
                        <div><strong>{mem.name}{self ? " (you)" : ""}</strong><span>{mem.email}</span></div>
                      </div>
                    </td>
                    <td>
                      {editable ? (
                        <select aria-label={`Role for ${mem.name}`} value={mem.role} onChange={(e) => change(mem, e.target.value as Role)}>
                          {ASSIGNABLE_ROLES.filter((r) => canChangeRole(role, mem.role, r)).concat(mem.role as never).filter((v, i, a) => a.indexOf(v) === i).map((r) => (
                            <option key={r} value={r}>{r}</option>
                          ))}
                        </select>
                      ) : (
                        <span className={`ui-pill ${mem.role}`}>{mem.role}</span>
                      )}
                    </td>
                    <td>{formatRelativeTime(now, mem.joinedAt)}</td>
                    <td>
                      <div className="ap-actions" style={{ justifyContent: "flex-end" }}>
                        {!self && canTransferAdmin(role, mem.role) ? (
                          <button type="button" className="ui-btn ghost sm" onClick={() => transfer(mem)}>Make admin</button>
                        ) : null}
                        {!self && canRemoveMember(role, mem.role) ? (
                          <button type="button" className="ui-btn danger sm" onClick={() => remove(mem)}>Remove</button>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function KeysSection({ orgId }: { orgId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const keys = useRoleKeys(orgId, true);
  const [role, setRole] = useState<(typeof KEY_ROLES)[number]>("member");
  const [label, setLabel] = useState("");
  const [hours, setHours] = useState(72);
  const [uses, setUses] = useState(1);
  const [minted, setMinted] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = Math.floor(Date.now() / 1000);
  const refresh = (): Promise<void> => qc.invalidateQueries({ queryKey: queryKeys.roleKeys(orgId) });

  const mint = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await api.mintRoleKey(orgId, { role, label, expiresInHours: hours, maxUses: uses });
      setMinted(r.key);
      await refresh();
    } catch (err) {
      showToast(describeError(err).message);
    } finally {
      setBusy(false);
    }
  };
  const copy = async (): Promise<void> => {
    if (!minted) return;
    try {
      await navigator.clipboard.writeText(minted);
      showToast("Passkey copied");
    } catch {
      showToast("Select the passkey and copy it manually");
    }
  };

  return (
    <section className="ui-card ap-section" aria-labelledby="key-h">
      <h3 id="key-h">Passkeys</h3>
      <p>A passkey lets someone join with a role. It is shown once, so copy it before closing this page.</p>
      <form className="ap-form" onSubmit={(e) => void mint(e)}>
        <label className="ui-field">Role
          <select value={role} onChange={(e) => setRole(e.target.value as typeof role)}>
            {KEY_ROLES.map((r) => <option key={r} value={r}>{r}</option>)}
          </select>
        </label>
        <label className="ui-field">Label
          <input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={60} placeholder="e.g. Design team" />
        </label>
        <label className="ui-field">Expires in (hours)
          <input type="number" min={1} max={720} value={hours} onChange={(e) => setHours(Number(e.target.value) || 1)} />
        </label>
        <label className="ui-field">Max uses
          <input type="number" min={1} max={100} value={uses} onChange={(e) => setUses(Number(e.target.value) || 1)} />
        </label>
        <button className="ui-btn primary" type="submit" disabled={busy}><Ico n="key" /> Create passkey</button>
      </form>
      {minted ? (
        <div className="ui-notice ok" role="status" style={{ flexDirection: "column", gap: 8 }}>
          <strong>New passkey. It will not be shown again.</strong>
          <div className="ap-keybox"><code>{minted}</code>
            <button type="button" className="ui-btn ghost sm" onClick={() => void copy()}><Ico n="copy" /> Copy</button>
          </div>
        </div>
      ) : null}
      {keys.isPending ? <Loading rows={1} /> : null}
      {keys.isError ? <ErrorNotice error={keys.error} onRetry={() => void keys.refetch()} /> : null}
      {keys.data && keys.data.length > 0 ? (
        <div className="ap-scroll">
          <table className="ap-table">
            <thead><tr><th>Label</th><th>Role</th><th>Uses</th><th>Status</th><th><span className="ui-sr">Actions</span></th></tr></thead>
            <tbody>
              {keys.data.map((k) => {
                const status = k.revokedAt ? "Revoked" : k.expiresAt < now ? "Expired" : k.uses >= k.maxUses ? "Used up" : "Active";
                return (
                  <tr key={k.id}>
                    <td>{k.label || "Untitled"}</td>
                    <td><span className={`ui-pill ${k.role}`}>{k.role}</span></td>
                    <td>{k.uses}/{k.maxUses}</td>
                    <td>{status}</td>
                    <td style={{ textAlign: "right" }}>
                      {status === "Active" ? (
                        <button type="button" className="ui-btn danger sm" onClick={() => void api.revokeRoleKey(orgId, k.id).then(refresh, (err: unknown) => showToast(describeError(err).message))}>Revoke</button>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}
    </section>
  );
}

function AiKeySection({ orgId }: { orgId: string }) {
  const api = useApi();
  const qc = useQueryClient();
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const keysQ = useQuery({ queryKey: queryKeys.aiKeys(orgId), queryFn: () => api.listAiKeys(orgId) });
  const last4 = keysQ.data?.[0]?.last4;
  const stored = last4 ? `Current key ends in ${last4}.` : "No key stored yet.";
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setBusy(true);
    try {
      const test = await api.testAiKey(orgId, { provider: "gemini", apiKey });
      if (!test.ok) {
        showToast(test.message ?? "That key was rejected");
        return;
      }
      await api.putAiKey(orgId, apiKey);
      setApiKey("");
      await qc.invalidateQueries({ queryKey: queryKeys.aiKeys(orgId) });
      showToast("Gemini key saved");
    } catch (err) {
      showToast(describeError(err).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ui-card ap-section" aria-labelledby="ai-h">
      <h3 id="ai-h">Gemini API key</h3>
      <p>Add a free key from Google AI Studio to give this organisation its own Gemini quota. {stored}</p>
      <form className="ap-form" onSubmit={(e) => void save(e)}>
        <label className="ui-field" style={{ gridColumn: "1 / -1" }}>API key
          <input type="password" autoComplete="off" value={apiKey} onChange={(e) => setApiKey(e.target.value)} placeholder="AIza…" />
          <small>The key is tested, then stored encrypted. Only the last 4 characters are ever shown.</small>
        </label>
        <button className="ui-btn primary" type="submit" disabled={busy || apiKey.trim().length < 20}>Test and save</button>
      </form>
    </section>
  );
}
