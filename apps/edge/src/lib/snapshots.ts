import type { Snapshot } from "@ether/shared";
import { MAX_BLOB_BYTES, SNAPSHOT_RETENTION } from "./limits";
import { serializeMeta } from "./audit";
import { ulid } from "./ids";

export type SnapshotKind = Snapshot["kind"];

export interface NewSnapshot {
  workspaceId: string;
  kind: SnapshotKind;
  title: string | null;
  /** gzip of the Yjs state; its length is what `bytes` records. */
  data: Uint8Array;
  createdAt: number;
  audit?: { orgId: string | null; actorId: string; action: string };
}

/**
 * One atomic D1 batch: the index row, the bytes, retention pruning for auto/pre_restore, and an optional
 * audit row. Returns the new snapshot. The caller must have checked `data.byteLength <= MAX_BLOB_BYTES`
 * (the table CHECK is the backstop).
 */
export async function insertSnapshot(d1: D1Database, s: NewSnapshot): Promise<Snapshot> {
  if (s.data.byteLength > MAX_BLOB_BYTES) throw new RangeError("snapshot too large");
  const id = ulid();
  const statements = [
    d1
      .prepare(`INSERT INTO snapshots (id, workspace_id, kind, bytes, title, summary_status, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 'none', ?6)`)
      .bind(id, s.workspaceId, s.kind, s.data.byteLength, s.title, s.createdAt),
    d1.prepare(`INSERT INTO snapshot_data (snapshot_id, data) VALUES (?1, ?2)`).bind(id, s.data.slice().buffer),
  ];
  if (s.kind === "auto" || s.kind === "pre_restore") {
    statements.push(
      d1
        .prepare(
          `DELETE FROM snapshots WHERE workspace_id = ?1 AND kind = ?2 AND id NOT IN (SELECT id FROM snapshots WHERE workspace_id = ?1 AND kind = ?2 ORDER BY created_at DESC, id DESC LIMIT ?3)`,
        )
        .bind(s.workspaceId, s.kind, SNAPSHOT_RETENTION[s.kind]),
    );
  }
  if (s.audit) {
    statements.push(
      d1
        .prepare(`INSERT INTO audit_log (id, org_id, actor_id, action, target, meta, created_at) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7)`)
        .bind(ulid(), s.audit.orgId, s.audit.actorId, s.audit.action, id, serializeMeta({ kind: s.kind, bytes: s.data.byteLength }), s.createdAt),
    );
  }
  await d1.batch(statements);
  return { id, kind: s.kind, title: s.title, summary: null, summary_status: "none", bytes: s.data.byteLength, created_at: s.createdAt };
}
