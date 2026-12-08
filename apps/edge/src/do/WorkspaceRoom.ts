import { DurableObject } from "cloudflare:workers";
import { canWriteRoom, ROOM_HEADERS, type RoomRole, roomRoleSchema, WS_CLOSE, YJS } from "@ether/shared";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";
import { createDb } from "../db";
import type { Env } from "../env";
import { gunzip, gzip, sha256Bytes, toBytes } from "../lib/gzip";
import {
  MAX_AWARENESS_IDS_PER_SOCKET,
  MAX_AWARENESS_STATE_CHARS,
  MAX_DOC_BYTES,
  MAX_NAMED_SNAPSHOTS,
  MAX_ROOM_MESSAGE_BYTES,
  ROOM_COMPACT_AFTER_BYTES,
  ROOM_COMPACT_AFTER_ROWS,
  ROOM_REVALIDATE_SECONDS,
} from "../lib/limits";
import { ulid } from "../lib/ids";
import { currentRoomRole } from "../lib/room-access";
import type { RoomEvent, RoomRestoreResult, RoomSnapshotResult } from "../lib/room";
import { DEFAULT_ROOM_CONFIG, nextDueMs, type RoomConfig, snapshotDue } from "../lib/room-schedule";
import { insertSnapshot, type SnapshotKind } from "../lib/snapshots";
import { nowSeconds } from "../lib/time";

const MSG_SYNC = 0;
const MSG_AWARENESS = 1;
const MAX_AWARENESS_ENTRIES = 8;

/** Survives hibernation (<= 2 KiB). Everything the room knows about a socket is here, set from ROOM_HEADERS. */
interface Attachment {
  /** user id */
  u: string;
  /** room role at connect time (changes close the socket with 4409) */
  r: RoomRole;
  /** connection id, used as the Yjs transaction origin */
  c: string;
  /** awareness client ids this socket owns, with their last clock */
  a: Array<[number, number]>;
}

type SnapshotOutcome = { ok: true; snapshot: Awaited<ReturnType<typeof insertSnapshot>> } | { ok: false; code: "payload_too_large" | "unchanged" };

const json = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function readAttachment(ws: WebSocket): Attachment | null {
  const raw: unknown = ws.deserializeAttachment();
  if (typeof raw !== "object" || raw === null) return null;
  const a = raw as Partial<Attachment>;
  if (typeof a.u !== "string" || typeof a.c !== "string" || !Array.isArray(a.a)) return null;
  const role = roomRoleSchema.safeParse(a.r);
  return role.success ? { u: a.u, r: role.data, c: a.c, a: a.a } : null;
}

function safeClose(ws: WebSocket, code: number, reason: string): void {
  try {
    ws.close(code, reason);
  } catch {
    /* already closed */
  }
}

/**
 * One live room per workspace. The Worker authorises and forwards ROOM_HEADERS; the room trusts only those.
 * Yjs sync + presence run on the Hibernation API. The document is persisted to DO storage in batches
 * (incremental rows, compacted periodically); snapshots go to D1 in one batch each, debounced.
 */
export class WorkspaceRoom extends DurableObject<Env> {
  private readonly doc = new Y.Doc();
  private workspaceId: string | null = null;
  private pending: Uint8Array[] = [];
  private firstPendingAt = 0;
  private rows = 0;
  private rowBytes = 0;
  /** Upper bound of the persisted state size: compacted size plus every update since. */
  private approx = 0;
  private lastUpdateAt = 0;
  /** Seconds; 0 = nothing unsaved since the last snapshot. Persisted so an evicted room still snapshots. */
  private dirtySince = 0;
  private lastSnapshotAt = 0;
  private lastSnapshotHash: string | null = null;
  private updateCount = 0;
  private alarmAt: number | null = null;
  private snapshotting = false;
  private readonly awareness = new Map<number, { clock: number; state: string }>();
  private readonly checked = new Map<string, number>();

  constructor(ctx: DurableObjectState, env: Env, private readonly cfg: RoomConfig = DEFAULT_ROOM_CONFIG) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => this.load());
  }

  // ---------------------------------------------------------------- storage

  private load(): void {
    const sql = this.ctx.storage.sql;
    sql.exec(`CREATE TABLE IF NOT EXISTS room_updates (seq INTEGER PRIMARY KEY AUTOINCREMENT, data BLOB NOT NULL)`);
    sql.exec(`CREATE TABLE IF NOT EXISTS room_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    for (const row of sql.exec<{ data: ArrayBuffer }>(`SELECT data FROM room_updates ORDER BY seq`)) {
      const bytes = new Uint8Array(row.data);
      Y.applyUpdate(this.doc, bytes, "load");
      this.rows += 1;
      this.rowBytes += bytes.byteLength;
    }
    this.approx = this.rowBytes;
    const meta = new Map<string, string>();
    for (const row of sql.exec<{ k: string; v: string }>(`SELECT k, v FROM room_meta`)) meta.set(row.k, row.v);
    this.workspaceId = meta.get("workspace_id") ?? null;
    this.dirtySince = Number(meta.get("dirty_since") ?? "0");
    this.lastSnapshotAt = Number(meta.get("last_snapshot_at") ?? "0");
    this.lastSnapshotHash = meta.get("last_snapshot_hash") ?? null;

    this.doc.on("update", (update: Uint8Array, origin: unknown) => this.onDocUpdate(update, origin));
  }

  private setMeta(key: string, value: string): void {
    this.ctx.storage.sql.exec(
      `INSERT INTO room_meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`,
      key,
      value,
    );
  }

  private onDocUpdate(update: Uint8Array, origin: unknown): void {
    if (origin === "load") return;
    if (this.pending.length === 0) this.firstPendingAt = Date.now();
    this.pending.push(update);
    this.approx += update.byteLength;
    this.lastUpdateAt = Date.now();
    this.updateCount += 1;
    if (this.dirtySince === 0) this.dirtySince = nowSeconds();

    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MSG_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    this.broadcast(encoding.toUint8Array(encoder), typeof origin === "string" ? origin : undefined);
  }

  /** Writes buffered updates as one row. Compacts when the incremental tail grows. */
  private flush(): void {
    if (this.pending.length === 0) return;
    const merged = this.pending.length === 1 ? this.pending[0]! : Y.mergeUpdates(this.pending);
    this.pending = [];
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(`INSERT INTO room_updates (data) VALUES (?)`, merged);
      this.setMeta("dirty_since", String(this.dirtySince));
    });
    this.rows += 1;
    this.rowBytes += merged.byteLength;
    if (this.rows > ROOM_COMPACT_AFTER_ROWS || this.rowBytes > ROOM_COMPACT_AFTER_BYTES) this.compact();
  }

  /** Replaces every stored row with the full state. The state already contains any buffered updates. */
  private compact(): void {
    const state = Y.encodeStateAsUpdate(this.doc);
    this.pending = [];
    this.ctx.storage.transactionSync(() => {
      this.ctx.storage.sql.exec(`DELETE FROM room_updates`);
      this.ctx.storage.sql.exec(`INSERT INTO room_updates (data) VALUES (?)`, state);
      this.setMeta("dirty_since", String(this.dirtySince));
    });
    this.rows = 1;
    this.rowBytes = state.byteLength;
    this.approx = state.byteLength;
  }

  private hasCapacity(extra: number): boolean {
    if (this.approx + extra <= MAX_DOC_BYTES) return true;
    this.compact(); // tombstones may account for the difference
    return this.approx + extra <= MAX_DOC_BYTES;
  }

  // ---------------------------------------------------------------- alarm: flush + auto snapshot

  private nextDue(): number | null {
    return nextDueMs(this.scheduleState(), this.cfg);
  }

  private scheduleState() {
    return {
      now: Date.now(),
      pendingSince: this.pending.length > 0 ? this.firstPendingAt : null,
      dirtySince: this.dirtySince,
      lastSnapshotAt: this.lastSnapshotAt,
      lastUpdateAt: this.lastUpdateAt,
    };
  }

  private async scheduleAlarm(): Promise<void> {
    const at = this.nextDue();
    if (at === null) return;
    if (this.alarmAt !== null && this.alarmAt > Date.now() && this.alarmAt <= at) return;
    this.alarmAt = at;
    await this.ctx.storage.setAlarm(at);
  }

  override async alarm(): Promise<void> {
    this.alarmAt = null;
    this.flush();
    if (this.workspaceId && snapshotDue(this.scheduleState(), this.cfg)) {
      try {
        const out = await this.snapshot("auto", null, true, null);
        if (!out.ok && out.code === "payload_too_large") this.lastSnapshotAt = nowSeconds(); // back off, do not spin
      } catch (err) {
        console.error("auto snapshot failed", err instanceof Error ? err.name : "unknown");
        this.lastSnapshotAt = nowSeconds(); // a failing D1 must not turn the alarm into a busy loop
      }
    }
    await this.scheduleAlarm();
  }

  // ---------------------------------------------------------------- snapshots

  /**
   * Encodes synchronously (a consistent state), then writes to D1 in one batch. `requireChange` skips the
   * write when the state equals the last snapshot (auto only). Never writes more than MAX_BLOB_BYTES.
   */
  private async snapshot(
    kind: SnapshotKind,
    title: string | null,
    requireChange: boolean,
    audit: { orgId: string | null; actorId: string; action: string } | null,
  ): Promise<SnapshotOutcome> {
    if (!this.workspaceId) throw new Error("room has no workspace");
    if (this.snapshotting) return { ok: false, code: "unchanged" };
    this.snapshotting = true;
    try {
      const state = Y.encodeStateAsUpdate(this.doc);
      const countAtEncode = this.updateCount;
      const hash = await sha256Bytes(state);
      if (requireChange && hash === this.lastSnapshotHash) {
        this.markClean(countAtEncode, hash, nowSeconds());
        return { ok: false, code: "unchanged" };
      }
      const data = await gzip(state);
      if (data.byteLength > this.cfg.maxBlobBytes) return { ok: false, code: "payload_too_large" };
      const createdAt = nowSeconds();
      const snapshot = await insertSnapshot(this.env.DB, {
        workspaceId: this.workspaceId,
        kind,
        title,
        data,
        createdAt,
        ...(audit ? { audit } : {}),
      });
      this.markClean(countAtEncode, hash, createdAt);
      return { ok: true, snapshot };
    } finally {
      this.snapshotting = false;
    }
  }

  private markClean(countAtEncode: number, hash: string, at: number): void {
    this.lastSnapshotHash = hash;
    this.lastSnapshotAt = at;
    if (this.updateCount === countAtEncode) this.dirtySince = 0;
    this.ctx.storage.transactionSync(() => {
      this.setMeta("last_snapshot_hash", hash);
      this.setMeta("last_snapshot_at", String(at));
      this.setMeta("dirty_since", String(this.dirtySince));
    });
  }

  private async countNamed(): Promise<number> {
    const row = await this.env.DB.prepare(`SELECT COUNT(*) AS n FROM snapshots WHERE workspace_id = ?1 AND kind = 'named'`)
      .bind(this.workspaceId)
      .first<{ n: number }>();
    return row?.n ?? 0;
  }

  private async nameVersion(title: string, audit: { orgId: string | null; actorId: string }): Promise<RoomSnapshotResult> {
    if ((await this.countNamed()) >= MAX_NAMED_SNAPSHOTS) return { ok: false, code: "conflict" };
    const out = await this.snapshot("named", title, false, { ...audit, action: "snapshot.name" });
    return out.ok ? out : { ok: false, code: out.code };
  }

  private async restore(snapshotId: string, audit: { orgId: string | null; actorId: string }): Promise<RoomRestoreResult> {
    const workspaceId = this.workspaceId;
    if (!workspaceId) return { ok: false, code: "not_found" };
    const row = await this.env.DB.prepare(
      `SELECT d.data AS data FROM snapshots s JOIN snapshot_data d ON d.snapshot_id = s.id WHERE s.id = ?1 AND s.workspace_id = ?2`,
    )
      .bind(snapshotId, workspaceId)
      .first<{ data: unknown }>();
    if (!row) return { ok: false, code: "not_found" };

    let source: Y.Doc;
    try {
      source = new Y.Doc();
      Y.applyUpdate(source, await gunzip(toBytes(row.data), MAX_DOC_BYTES * 2));
    } catch {
      return { ok: false, code: "internal" };
    }

    // The safety copy comes first; if it cannot be stored the live document is left alone.
    const pre = await this.snapshot("pre_restore", null, false, { ...audit, action: "snapshot.pre_restore" });
    if (!pre.ok) return { ok: false, code: pre.code === "unchanged" ? "internal" : "payload_too_large" };

    const live = this.doc.getXmlFragment(YJS.TEXT_FRAGMENT);
    const next = source.getXmlFragment(YJS.TEXT_FRAGMENT)
      .toArray()
      .filter((n): n is Y.XmlElement | Y.XmlText => n instanceof Y.XmlElement || n instanceof Y.XmlText)
      .map((n) => n.clone());
    // One transaction: connected clients receive it as an ordinary update. The "canvas" map is not touched.
    this.doc.transact(() => {
      live.delete(0, live.length);
      live.insert(0, next);
    }, "restore");
    this.flush();
    this.compact();
    await this.scheduleAlarm();

    await this.env.DB.prepare(`INSERT INTO audit_log (id, org_id, actor_id, action, target, meta, created_at) VALUES (?1, ?2, ?3, 'snapshot.restore', ?4, ?5, ?6)`)
      .bind(ulid(), audit.orgId, audit.actorId, snapshotId, JSON.stringify({ preRestoreSnapshotId: pre.snapshot.id }), nowSeconds())
      .run();
    return { ok: true, restoredSnapshotId: snapshotId, preRestoreSnapshotId: pre.snapshot.id };
  }

  // ---------------------------------------------------------------- HTTP entry points

  override async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === "/ws") return this.upgrade(request);
    // Internal endpoints are reached only through the Worker's Durable Object binding, never with an upgrade.
    if (request.headers.get("upgrade") !== null || request.method !== "POST") return new Response("Not found", { status: 404 });

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return json({ error: "bad body" }, 400);
    }
    if (typeof body !== "object" || body === null) return json({ error: "bad body" }, 400);
    const b = body as Record<string, unknown>;

    switch (url.pathname) {
      case "/internal/notify":
        return json({ closed: this.notify(b as unknown as RoomEvent) });
      case "/internal/snapshot": {
        const audit = this.parseAudit(b);
        if (typeof b.workspaceId !== "string" || typeof b.title !== "string" || !audit) return json({ error: "bad body" }, 400);
        this.bindWorkspace(b.workspaceId);
        return json(await this.nameVersion(b.title, audit));
      }
      case "/internal/restore": {
        const audit = this.parseAudit(b);
        if (typeof b.workspaceId !== "string" || typeof b.snapshotId !== "string" || !audit) return json({ error: "bad body" }, 400);
        this.bindWorkspace(b.workspaceId);
        return json(await this.restore(b.snapshotId, audit));
      }
      default:
        return new Response("Not found", { status: 404 });
    }
  }

  private parseAudit(b: Record<string, unknown>): { orgId: string | null; actorId: string } | null {
    const a = b.audit;
    if (typeof a !== "object" || a === null) return null;
    const { orgId, actorId } = a as { orgId?: unknown; actorId?: unknown };
    if (typeof actorId !== "string" || (orgId !== null && typeof orgId !== "string")) return null;
    return { orgId: orgId ?? null, actorId };
  }

  /** The room learns which workspace it serves from the Worker once, and refuses any other afterwards. */
  private bindWorkspace(id: string): boolean {
    if (this.workspaceId === null) {
      this.workspaceId = id;
      this.setMeta("workspace_id", id);
    }
    return this.workspaceId === id;
  }

  private notify(event: RoomEvent): number {
    if ((event.type !== "membership_removed" && event.type !== "role_changed") || typeof event.userId !== "string") return 0;
    const code = event.type === "membership_removed" ? WS_CLOSE.accessRevoked : WS_CLOSE.roleChanged;
    let closed = 0;
    for (const ws of this.ctx.getWebSockets()) {
      const att = readAttachment(ws);
      if (att?.u !== event.userId) continue;
      this.dropSocket(ws, att);
      safeClose(ws, code, event.type);
      closed += 1;
    }
    return closed;
  }

  private upgrade(request: Request): Response {
    if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") return new Response("Expected a WebSocket upgrade", { status: 426 });
    const pair = new WebSocketPair();
    const [client, server] = [pair[0], pair[1]];
    this.ctx.acceptWebSocket(server);

    const userId = request.headers.get(ROOM_HEADERS.userId);
    const workspaceId = request.headers.get(ROOM_HEADERS.workspaceId);
    const role = roomRoleSchema.safeParse(request.headers.get(ROOM_HEADERS.role));
    if (!userId || !workspaceId) {
      safeClose(server, WS_CLOSE.unauthenticated, "unauthenticated");
    } else if (!role.success || !this.bindWorkspace(workspaceId)) {
      safeClose(server, WS_CLOSE.forbidden, "forbidden");
    } else {
      const att: Attachment = { u: userId, r: role.data, c: ulid(), a: [] };
      server.serializeAttachment(att);
      this.checked.set(userId, Date.now());
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.writeSyncStep1(encoder, this.doc);
      server.send(encoding.toUint8Array(encoder));
      if (this.awareness.size > 0) server.send(this.awarenessMessage([...this.awareness].map(([id, v]) => [id, v.clock, v.state])));
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  // ---------------------------------------------------------------- hibernation handlers

  override async webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): Promise<void> {
    const att = readAttachment(ws);
    if (!att) return safeClose(ws, WS_CLOSE.unauthenticated, "unauthenticated");
    if (typeof message === "string") return; // the protocol is binary only
    if (message.byteLength > MAX_ROOM_MESSAGE_BYTES) return safeClose(ws, WS_CLOSE.tooLarge, "message too large");
    if (!(await this.stillAllowed(ws, att))) return;

    try {
      const decoder = decoding.createDecoder(new Uint8Array(message));
      const type = decoding.readVarUint(decoder);
      if (type === MSG_SYNC) await this.onSync(ws, att, decoder);
      else if (type === MSG_AWARENESS) this.onAwareness(ws, att, decoder);
      // other message types (auth, query-awareness) are ignored
    } catch {
      /* malformed frame: dropped, never echoed */
    }
  }

  override async webSocketClose(ws: WebSocket, code: number, reason: string): Promise<void> {
    const att = readAttachment(ws);
    if (att) {
      this.dropSocket(ws, att);
      this.flushIfAlone(att);
    }
    safeClose(ws, code === 1005 || code === 1006 || code === 1015 ? 1000 : code, reason.slice(0, 100));
  }

  override async webSocketError(ws: WebSocket): Promise<void> {
    const att = readAttachment(ws);
    if (att) {
      this.dropSocket(ws, att);
      this.flushIfAlone(att);
    }
  }

  /** When the last collaborator leaves, buffered edits are written at once rather than waiting for the timer. */
  private flushIfAlone(closing: Attachment): void {
    const others = this.ctx.getWebSockets().filter((w) => readAttachment(w)?.c !== closing.c);
    if (others.length === 0) this.flush();
  }

  // ---------------------------------------------------------------- protocol

  private async onSync(ws: WebSocket, att: Attachment, decoder: decoding.Decoder): Promise<void> {
    const syncType = decoding.readVarUint(decoder);
    if (syncType === syncProtocol.messageYjsSyncStep1) {
      const encoder = encoding.createEncoder();
      encoding.writeVarUint(encoder, MSG_SYNC);
      syncProtocol.readSyncStep1(decoder, encoder, this.doc);
      ws.send(encoding.toUint8Array(encoder));
      return;
    }
    if (syncType !== syncProtocol.messageYjsSyncStep2 && syncType !== syncProtocol.messageYjsUpdate) return;
    const update = decoding.readVarUint8Array(decoder);
    if (!canWriteRoom(att.r)) return; // viewers read and send presence only
    if (!this.hasCapacity(update.byteLength)) return safeClose(ws, WS_CLOSE.tooLarge, "document too large");
    Y.applyUpdate(this.doc, update, att.c);
    await this.scheduleAlarm();
  }

  private onAwareness(ws: WebSocket, att: Attachment, decoder: decoding.Decoder): void {
    const inner = decoding.createDecoder(decoding.readVarUint8Array(decoder));
    const count = decoding.readVarUint(inner);
    if (count > MAX_AWARENESS_ENTRIES) return;
    const entries: Array<[number, number, string]> = [];
    for (let i = 0; i < count; i += 1) {
      const id = decoding.readVarUint(inner);
      const clock = decoding.readVarUint(inner);
      const state = decoding.readVarString(inner);
      if (state.length > MAX_AWARENESS_STATE_CHARS) return;
      entries.push([id, clock, state]);
    }

    // A socket may only speak for the ids it owns; an id owned by another socket is never accepted.
    const owned = new Map<number, string>();
    for (const other of this.ctx.getWebSockets()) {
      const o = readAttachment(other);
      if (o && o.c !== att.c) for (const [id] of o.a) owned.set(id, o.c);
    }
    const mine = new Map(att.a);
    for (const [id] of entries) {
      if (owned.has(id)) return;
      if (!mine.has(id) && mine.size >= MAX_AWARENESS_IDS_PER_SOCKET) return;
      mine.set(id, 0);
    }
    for (const [id, clock, state] of entries) {
      mine.set(id, clock);
      if (state === "null") this.awareness.delete(id);
      else this.awareness.set(id, { clock, state });
    }
    ws.serializeAttachment({ ...att, a: [...mine] } satisfies Attachment);
    // Echoed to everyone, the sender included: y-websocket treats any traffic as proof the link is alive.
    this.broadcast(this.awarenessMessage(entries));
  }

  private awarenessMessage(entries: Array<readonly [number, number, string]>): Uint8Array {
    const inner = encoding.createEncoder();
    encoding.writeVarUint(inner, entries.length);
    for (const [id, clock, state] of entries) {
      encoding.writeVarUint(inner, id);
      encoding.writeVarUint(inner, clock);
      encoding.writeVarString(inner, state);
    }
    const outer = encoding.createEncoder();
    encoding.writeVarUint(outer, MSG_AWARENESS);
    encoding.writeVarUint8Array(outer, encoding.toUint8Array(inner));
    return encoding.toUint8Array(outer);
  }

  /** Removes the presence a socket owned and tells the others. */
  private dropSocket(_ws: WebSocket, att: Attachment): void {
    if (att.a.length === 0) return;
    const removals = att.a.map(([id, clock]) => [id, clock + 1, "null"] as const);
    for (const [id] of att.a) this.awareness.delete(id);
    // The closing socket is still listed by getWebSockets(); it is skipped by connection id.
    this.broadcast(this.awarenessMessage(removals), att.c);
  }

  private broadcast(message: Uint8Array, exceptConn?: string): void {
    for (const ws of this.ctx.getWebSockets()) {
      const att = readAttachment(ws);
      if (!att || att.c === exceptConn) continue;
      try {
        ws.send(message);
      } catch {
        /* the socket is closing */
      }
    }
  }

  /**
   * Backstop for a failed notifyRoom: a user who keeps talking is re-checked against D1 every few minutes.
   * A removed user is closed with 4410, a changed role with 4409. A D1 error never closes anyone.
   */
  private async stillAllowed(ws: WebSocket, att: Attachment): Promise<boolean> {
    const now = Date.now();
    const last = this.checked.get(att.u);
    if (last !== undefined && now - last < ROOM_REVALIDATE_SECONDS * 1000) return true;
    this.checked.set(att.u, now - (ROOM_REVALIDATE_SECONDS - 30) * 1000); // on an error, try again in 30 s
    if (!this.workspaceId) return true;
    let role: RoomRole | null;
    try {
      role = await currentRoomRole(createDb(this.env.DB), this.workspaceId, att.u);
    } catch {
      return true;
    }
    this.checked.set(att.u, Date.now());
    if (role === att.r) return true;
    this.dropSocket(ws, att);
    safeClose(ws, role === null ? WS_CLOSE.accessRevoked : WS_CLOSE.roleChanged, role === null ? "membership_removed" : "role_changed");
    return false;
  }
}
