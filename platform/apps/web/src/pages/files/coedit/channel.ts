import type { CoeditBatch, Coeditor, CoeditPlace, CoeditKind, CoeditReplies } from "@admetos/contracts";
import { ClientError, type AdmetosClient } from "../../../client/port";

// Keep the schema package out of this chunk. The collaboration tests
// check this byte limit against the Worker contract.
export const MAX_EDIT_BYTES = 6 * 1024 * 1024;
export const peerColor = (tab: string) =>
  ["#a74826", "#00736d", "#3057c9", "#8843b4", "#b72a72", "#176189"][parseInt(tab.slice(0, 4), 16) % 6]!;
export type Difference = { label: string; mine: string; shared: string };
export type Dispute = { count: number; sample: Difference[]; canKeep: boolean; choose: (keepMine: boolean) => void };
export type Offer = { place?: CoeditPlace; edit?: string; pending: boolean; warning?: string };
export interface SharedEditor {
  kind: CoeditKind;
  connect: (tab: string, change: () => void, names: (id: string) => string) => void;
  disconnect: () => void;
  offer: () => Offer;
  receive: (batches: CoeditBatch[], peers: Coeditor[]) => Dispute | undefined;
}
type Ref = { id: string; version: string };
type Phase = "joining" | "online" | "offline" | "saving" | "publishing" | "closed" | "changed" | "denied" | "invalid" | "full";
export type CoeditState = { phase: Phase; at: number; peers: Coeditor[]; local: boolean; warning?: string; dispute?: Dispute };
const stop = new Set<Phase>(["closed", "changed", "denied", "invalid", "full"]);
export const ended = (s: CoeditState) => stop.has(s.phase);
const denied = (e: unknown) => e instanceof ClientError && ["not_found", "unauthenticated", "forbidden"].includes(e.code);
const encode = new TextEncoder();
export async function baseTag(value: string) {
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", encode.encode(value)));
  return Array.from(hash, (n) => n.toString(16).padStart(2, "0")).join("");
}

// One request at a time. Keep the exact proposal across network errors, so a
// lost acknowledgement can be recognized even after more local typing. Only
// advance the clock after the editor has safely replayed an entire page.
export class OfficeChannel {
  private at = 0;
  private peers: Coeditor[] = [];
  private phase: Phase = "joining";
  private timer: ReturnType<typeof setTimeout> | undefined;
  private work: Promise<void> | undefined;
  private request: AbortController | undefined;
  private disposed = false;
  private holding = false;
  private retry: Offer | undefined;
  private conflict: Dispute | undefined;
  private local = false;
  private warning: string | undefined;
  private changed = false;
  private caught = false;
  private released = false;
  private backoff = 0;

  constructor(
    private client: Pick<AdmetosClient, "files">,
    private ref: Ref,
    private session: CoeditReplies["coJoin"],
    private editor: SharedEditor,
    private update: (state: CoeditState) => void,
    private names: (id: string) => string,
  ) {}
  start() {
    this.editor.connect(this.session.tab, () => this.typed(), this.names);
    this.report();
    this.queue(0);
  }
  private report() {
    if (!this.disposed)
      this.update({
        phase: this.phase,
        at: this.at,
        peers: this.peers,
        local: this.local,
        ...(this.warning ? { warning: this.warning } : {}),
        ...(this.conflict ? { dispute: this.conflict } : {}),
      });
  }
  private typed() {
    if (this.disposed || stop.has(this.phase)) return;
    this.local = true;
    this.warning = undefined;
    if (!this.changed) {
      this.changed = true;
      if (!this.work && !this.holding && this.phase === "online") this.queue(180);
      this.report();
    }
  }
  private queue(ms: number) {
    clearTimeout(this.timer);
    if (!this.disposed && !this.holding && !stop.has(this.phase))
      this.timer = setTimeout(() => {
        if (this.work) return;
        this.work = this.sync().finally(() => {
          this.work = undefined;
        });
      }, ms);
  }
  private halt(phase: Phase) {
    this.phase = phase;
    this.peers = [];
    this.conflict = undefined;
    this.disconnect();
    this.report();
  }
  private failed(e: unknown) {
    if (denied(e)) this.halt("denied");
    else if (e instanceof ClientError && e.code === "too_large") this.halt("full");
    else if (e instanceof ClientError && (e.code === "conflict" || e.code === "invalid")) this.halt("closed");
    else {
      this.phase = "offline";
      this.peers = [];
      this.report();
      this.queue(Math.min(12000, 900 * 2 ** Math.min(this.backoff++, 4)));
    }
  }
  private async sync() {
    if (this.holding || this.disposed || stop.has(this.phase)) return;
    this.changed = false;
    let proposal: Offer;
    try {
      proposal = this.retry ?? (this.conflict ? { pending: true } : this.editor.offer());
      if (proposal.edit && encode.encode(proposal.edit).length > MAX_EDIT_BYTES) return this.halt("full");
    } catch {
      return this.halt("invalid");
    }
    const ctrl = new AbortController();
    this.request = ctrl;
    const timeout = setTimeout(() => ctrl.abort(), 25000);
    let result: CoeditReplies["coSync"];
    try {
      result = await this.client.files(
        {
          op: "coSync",
          ...this.ref,
          ticket: this.session.ticket,
          at: this.at,
          pending: proposal.pending,
          ...(proposal.edit ? { edit: proposal.edit } : {}),
          ...(proposal.place ? { place: proposal.place } : {}),
        },
        ctrl.signal,
      );
    } catch (e) {
      if (!this.disposed) {
        if (proposal.edit) this.retry = proposal;
        this.failed(e);
      }
      return;
    } finally {
      clearTimeout(timeout);
      this.request = undefined;
    }
    if (this.disposed) return;
    this.retry = undefined;
    this.backoff = 0;
    if (result.state !== "open") return this.halt(result.state);
    this.peers = result.peers;
    if (!this.conflict) {
      try {
        if (this.at + result.batches.length !== result.at) throw Error();
        const own = result.batches.findIndex((x) => x.tab === this.session.tab);
        if (own !== -1 && (own !== 0 || result.batches[0]!.edit !== proposal.edit)) throw Error();
        const visible = this.editor.offer();
        // Don't interrupt composition, a gesture, an open insert dialog or
        // a half-entered formula. Poll for access while holding the suffix.
        if (visible.pending && visible.warning) {
          this.warning = visible.warning;
          this.local = true;
          this.phase = result.publishing ? "publishing" : "online";
          if (proposal.edit) this.retry = proposal;
          this.report();
          this.queue(750);
          return;
        }
        this.conflict = this.editor.receive(result.batches, result.more ? [] : this.peers);
        this.at = result.at;
        const left = this.editor.offer();
        this.local = !!(left.edit || left.pending || this.conflict);
        this.warning = left.warning;
      } catch {
        return this.halt("invalid");
      }
    }
    this.caught = this.caught || !result.more;
    this.phase = result.publishing ? "publishing" : !this.caught ? "joining" : "online";
    this.report();
    const quick = !this.conflict && (result.more || (this.local && !this.warning && !result.publishing));
    this.queue(quick ? (result.more ? 0 : 130) : this.conflict ? 1900 : this.peers.length ? 680 : 1200);
  }
  choose(keepMine: boolean) {
    if (!this.conflict || this.disposed || stop.has(this.phase)) return;
    try {
      this.conflict.choose(keepMine);
      this.conflict = undefined;
      this.report();
      if (!this.work) this.queue(0);
    } catch {
      this.halt("invalid");
    }
  }
  async freeze(reviewed: number) {
    this.holding = true;
    clearTimeout(this.timer);
    try {
      await this.work;
      if (this.disposed || this.phase !== "online" || this.local || this.at !== reviewed || this.conflict)
        throw new ClientError("conflict");
      const pending = this.editor.offer();
      if (pending.edit || pending.pending) throw new ClientError("conflict");
      this.phase = "saving";
      this.report();
      const { lease } = await this.client.files({ op: "coFreeze", ...this.ref, ticket: this.session.ticket, at: this.at });
      if (this.local || this.disposed) {
        await this.finish(lease);
        throw new ClientError("conflict");
      }
      return lease;
    } catch (e) {
      this.holding = false;
      if (denied(e)) this.halt("denied");
      else if (!stop.has(this.phase)) {
        if (this.phase === "saving") this.phase = "online";
        this.report();
        this.queue(0);
      }
      throw e;
    }
  }
  async finish(lease: string, published?: string) {
    try {
      await this.client.files({ op: "coFinish", ...this.ref, ticket: this.session.ticket, lease, ...(published ? { published } : {}) });
    } finally {
      this.holding = false;
      if (published) this.close();
      else if (!this.disposed) {
        this.phase = "online";
        this.report();
        this.queue(0);
      }
    }
  }
  private disconnect() {
    if (this.released) return;
    this.released = true;
    clearTimeout(this.timer);
    this.request?.abort();
    this.editor.disconnect();
    void this.client.files({ op: "coLeave", ...this.ref, ticket: this.session.ticket }).catch(() => {});
  }
  close() {
    this.disposed = true;
    this.disconnect();
  }
}
