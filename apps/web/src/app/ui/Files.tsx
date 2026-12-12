import { MAX_UPLOAD_BYTES } from "@ether/shared";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useApi } from "../lib/client/context";
import { describeError } from "../lib/errors";
import { formatBytes, formatRelativeTime } from "../lib/format";
import { queryKeys, useFiles, useMe } from "../lib/queries";
import { showToast } from "../lib/toast";
import { Ico } from "./Ico";
import { Empty, ErrorNotice, Loading } from "./bits";

export function Files() {
  const files = useFiles();
  const me = useMe();
  const api = useApi();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement | null>(null);
  const [orgId, setOrgId] = useState("");
  const [visibility, setVisibility] = useState<"private" | "published">("private");
  const [busy, setBusy] = useState(false);
  const now = Math.floor(Date.now() / 1000);
  const orgs = (me.data?.memberships ?? []).filter((m) => m.role !== "viewer");
  const target = orgId || orgs[0]?.orgId || "";

  const upload = async (file: File | undefined): Promise<void> => {
    if (!file || !target) return;
    if (file.size > MAX_UPLOAD_BYTES) {
      showToast(`That file is too large (max ${formatBytes(MAX_UPLOAD_BYTES)})`);
      return;
    }
    setBusy(true);
    try {
      await api.uploadToPublicWorkspace(target, file, visibility);
      await qc.invalidateQueries({ queryKey: queryKeys.files() });
      showToast(`Uploaded ${file.name}`);
    } catch (err) {
      showToast(describeError(err).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  };

  return (
    <div>
      <div className="ap-head">
        <h2 className="ap-h2">Your <em>files</em></h2>
        <p className="ap-lede">Files from your organisations. Private files are visible only to you; published files to the whole team.</p>
      </div>

      {orgs.length > 0 ? (
        <section className="ui-card ap-section" aria-label="Upload a file" style={{ marginBottom: 20 }}>
          <div className="ap-form">
            <label className="ui-field">Organisation
              <select value={target} onChange={(e) => setOrgId(e.target.value)}>
                {orgs.map((m) => <option key={m.orgId} value={m.orgId}>{m.orgName}</option>)}
              </select>
            </label>
            <label className="ui-field">Who can see it
              <select value={visibility} onChange={(e) => setVisibility(e.target.value as typeof visibility)}>
                <option value="private">Only me</option>
                <option value="published">The whole team</option>
              </select>
            </label>
            <input ref={input} id="file-input" aria-label="Choose file" type="file" className="ui-sr" onChange={(e) => void upload(e.target.files?.[0])} />
            <button type="button" className="ui-btn primary" disabled={busy} onClick={() => input.current?.click()}>
              <Ico n="upload" /> {busy ? "Uploading…" : "Choose file"}
            </button>
          </div>
          <p className="ap-lede">Up to {formatBytes(MAX_UPLOAD_BYTES)} per file.</p>
        </section>
      ) : null}

      {files.isPending ? <Loading /> : null}
      {files.isError ? <ErrorNotice error={files.error} onRetry={() => void files.refetch()} /> : null}
      {files.data?.length === 0 ? <Empty title="No files yet">Upload a file above to share it with your team.</Empty> : null}
      <div className="ap-files">
        {(files.data ?? []).map((f) => (
          <div className="ap-file" key={f.id}>
            <span className="ico"><Ico n="doc" /></span>
            <span className="tx">
              <strong>{f.filename}</strong>
              <span>{f.orgName} · {f.mine ? "You" : f.uploadedByName} · {formatRelativeTime(now, f.createdAt)}</span>
            </span>
            <span className={`ui-pill ${f.visibility === "published" ? "soft" : "viewer"}`}>{f.visibility === "published" ? "Team" : "Private"}</span>
            <span className="sz">{formatBytes(f.size)}</span>
            <a className="ui-icon-btn" href={api.fileDownloadUrl(f.id)} download aria-label={`Download ${f.filename}`}><Ico n="download" /></a>
          </div>
        ))}
      </div>
    </div>
  );
}
