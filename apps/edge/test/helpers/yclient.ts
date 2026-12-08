import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import type { WebSocket as MfSocket } from "miniflare";
import * as syncProtocol from "y-protocols/sync";
import * as Y from "yjs";

/** A minimal y-websocket-compatible client: enough to prove the room's wire behaviour. */
export class YClient {
  readonly doc = new Y.Doc();
  readonly awareness: Array<Array<[number, number, string]>> = [];
  closeCode: number | null = null;
  synced = false;
  received = 0;

  constructor(private readonly ws: MfSocket) {
    ws.addEventListener("message", (ev: { data: unknown }) => this.onMessage(ev.data));
    ws.addEventListener("close", (ev: { code: number }) => {
      this.closeCode = ev.code;
    });
    this.doc.on("update", (update: Uint8Array, origin: unknown) => {
      if (origin === this) return;
      const e = encoding.createEncoder();
      encoding.writeVarUint(e, 0);
      syncProtocol.writeUpdate(e, update);
      this.send(encoding.toUint8Array(e));
    });
    const e = encoding.createEncoder();
    encoding.writeVarUint(e, 0);
    syncProtocol.writeSyncStep1(e, this.doc);
    this.send(encoding.toUint8Array(e));
  }

  private send(bytes: Uint8Array): void {
    this.ws.send(bytes as Uint8Array<ArrayBuffer>);
  }

  sendRaw(bytes: Uint8Array): void {
    this.send(bytes);
  }

  private onMessage(data: unknown): void {
    this.received += 1;
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data as ArrayBufferLike);
    const decoder = decoding.createDecoder(bytes);
    const type = decoding.readVarUint(decoder);
    if (type === 0) {
      const reply = encoding.createEncoder();
      encoding.writeVarUint(reply, 0);
      const kind = syncProtocol.readSyncMessage(decoder, reply, this.doc, this);
      if (kind === syncProtocol.messageYjsSyncStep2) this.synced = true;
      if (encoding.length(reply) > 1) this.send(encoding.toUint8Array(reply));
    } else if (type === 1) {
      const inner = decoding.createDecoder(decoding.readVarUint8Array(decoder));
      const n = decoding.readVarUint(inner);
      const entries: Array<[number, number, string]> = [];
      for (let i = 0; i < n; i += 1) entries.push([decoding.readVarUint(inner), decoding.readVarUint(inner), decoding.readVarString(inner)]);
      this.awareness.push(entries);
    }
  }

  /** Publishes presence for `clientId`. */
  announce(clientId: number, clock: number, state: unknown): void {
    const inner = encoding.createEncoder();
    encoding.writeVarUint(inner, 1);
    encoding.writeVarUint(inner, clientId);
    encoding.writeVarUint(inner, clock);
    encoding.writeVarString(inner, JSON.stringify(state));
    const outer = encoding.createEncoder();
    encoding.writeVarUint(outer, 1);
    encoding.writeVarUint8Array(outer, encoding.toUint8Array(inner));
    this.send(encoding.toUint8Array(outer));
  }

  text(): string {
    return this.doc.getXmlFragment("content").toString();
  }

  /** Appends a paragraph with `text` to the TipTap fragment. */
  addParagraph(text: string): void {
    const p = new Y.XmlElement("paragraph");
    p.insert(0, [new Y.XmlText(text)]);
    const frag = this.doc.getXmlFragment("content");
    frag.insert(frag.length, [p]);
  }

  /** Replaces everything with one paragraph. */
  setOnly(text: string): void {
    const frag = this.doc.getXmlFragment("content");
    this.doc.transact(() => {
      frag.delete(0, frag.length);
      const p = new Y.XmlElement("paragraph");
      p.insert(0, [new Y.XmlText(text)]);
      frag.insert(0, [p]);
    });
  }

  close(): void {
    try {
      this.ws.close(1000);
    } catch {
      /* closed already */
    }
  }
}
