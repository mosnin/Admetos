import { ChangeSet, Text, type ChangeDesc } from "@codemirror/state";
import type { LiveCommand, LiveReplies, LiveSelection, LiveUpdate, Peer } from "@admetos/contracts";

// An ephemeral session serves exactly one org, file and immutable base
// version. No document, cursor, ticket or edit history is written to DO
// storage. The sole durable write is publication through Files' upload path.
export const LIVE_LIMIT = 128 * 1024;
const MAX_LOG = 4 * 1024 * 1024;
const encoder = new TextEncoder();
type Open = LiveReplies["liveJoin"];
type Poll = LiveReplies["liveSync"];
type Frozen = { text: string; lease: string; contributors: string[] };
type Member = { tab: string; user: string; until: number; seen: number; selection?: LiveSelection };
export type LiveRequest =
  | { user: string; op: "join"; source: string }
  | { user: string; op: "sync"; input: Extract<LiveCommand, { op: "liveSync" }> }
  | { user: string; op: "leave"; ticket: string }
  | { user: string; op: "freeze"; ticket: string; at: number }
  | { op: "finish"; lease: string; published: boolean };
export type SessionValue = Open | Poll | Frozen | { ok: true };
type Failure = "conflict" | "forbidden" | "too_large" | "invalid" | "rate_limited";
export type LiveResponse = { value: SessionValue } | { error: Failure };
export interface LivePort {
  run(request: LiveRequest): Promise<LiveResponse>;
}
export type LiveSpace = (key: string) => LivePort;

export function sourceText(value: string) {
  const bom = value.startsWith("\uFEFF");
  const crlf = value.includes("\r\n");
  if (/\r(?!\n)|\0/.test(value) || (crlf && /(^|[^\r])\n/.test(value))) throw new RangeError("Use the regular editor for mixed line endings");
  return { text: Text.of(value.slice(bom ? 1 : 0).split(/\r?\n/)), bom, crlf };
}
function validText(value: string) {
  return !value.includes("\0") && !/[\ud800-\udfff]/u.test(value);
}
function checkChange(input: string, doc: Text) {
  const raw: unknown = JSON.parse(input);
  if (!Array.isArray(raw) || raw.length > 8192) throw new RangeError();
  for (const part of raw) {
    const n = Array.isArray(part) ? part[0] : part;
    if (!Number.isSafeInteger(n) || n < 0 || n > doc.length) throw new RangeError();
    if (Array.isArray(part) && part.some((v, i) => i !== 0 && (typeof v !== "string" || /[\r\n]/.test(v) || !validText(v))))
      throw new RangeError();
  }
  const change = ChangeSet.fromJSON(raw);
  if (change.length !== doc.length || change.newLength > LIVE_LIMIT) throw new RangeError();
  const out = change.apply(doc);
  if (!validText(out.toString())) throw new RangeError();
  return { change, out };
}
export class TextSession {
  private members = new Map<string, Member>();
  private log: LiveUpdate[] = [];
  private contributors = new Set<string>();
  private start = 0;
  private logBytes = 0;
  private doc?: ReturnType<typeof sourceText> | undefined;
  // Only positions are sent to late joiners. No inserted text or edit
  // history is required to attach discussions to unchanged source.
  private positions?: ChangeDesc | undefined;
  private lease?: string | undefined;
  private at = 0;

  private peers(user: Member, now: number): Peer[] {
    return [...this.members.values()]
      .filter((m) => m.tab !== user.tab && m.seen >= now - 10000)
      .map((m) => ({ tab: m.tab, user: m.user, ...(m.selection ? { selection: m.selection } : {}) }));
  }
  private reset() {
    this.members.clear();
    this.contributors.clear();
    this.doc = undefined;
    this.positions = undefined;
    this.lease = undefined;
    this.at = this.logBytes = this.start = 0;
    this.log = [];
  }
  handle(req: LiveRequest, now: number): LiveResponse {
    if (req.op === "finish") {
      if (req.lease !== this.lease) return { error: "conflict" };
      if (req.published) this.reset();
      else this.lease = undefined;
      return { value: { ok: true } };
    }
    for (const [k, m] of this.members) if (m.until <= now) this.members.delete(k);
    if (!this.members.size && !this.lease) this.reset();
    if (req.op === "join") {
      if (this.lease) return { error: "conflict" };
      if (this.members.size >= 24 || [...this.members.values()].filter((m) => m.user === req.user).length >= 6) return { error: "rate_limited" };
      if (!this.doc) {
        if (!validText(req.source) || encoder.encode(req.source).length > LIVE_LIMIT) return { error: "invalid" };
        try {
          this.doc = sourceText(req.source);
          this.positions = ChangeSet.empty(this.doc.text.length).desc;
        } catch {
          return { error: "invalid" };
        }
      }
      const m = { tab: crypto.randomUUID(), user: req.user, until: now + 180000, seen: now };
      const ticket = crypto.randomUUID();
      this.members.set(ticket, m);
      return {
        value: {
          ticket, tab: m.tab, at: this.at, text: this.doc.text.toString(), peers: this.peers(m, now),
          ...(this.positions ? { positions: this.positions.toJSON() } : {}),
        },
      };
    }
    const ticket = req.op === "sync" ? req.input.ticket : req.ticket;
    const m = this.members.get(ticket);
    if (m && m.user !== req.user) return { error: "forbidden" };
    if (req.op === "leave") {
      this.members.delete(ticket);
      if (!this.members.size && !this.lease) this.reset();
      return { value: { ok: true } };
    }
    if (!this.doc || !m) return { value: { state: "closed" } };
    m.until = now + 180000;
    m.seen = now;
    if (req.op === "freeze") {
      if (this.lease || req.at !== this.at || !this.at) return { error: "conflict" };
      this.lease = crypto.randomUUID();
      const text = (this.doc.bom ? "\uFEFF" : "") + this.doc.text.sliceString(0, undefined, this.doc.crlf ? "\r\n" : "\n");
      return { value: { text, lease: this.lease, contributors: [...this.contributors] } };
    }
    const { at, selection, changes } = req.input;
    if (at > this.at || at < this.start) return { value: { state: "closed" } };
    if (at === this.at && !this.lease) {
      const len = changes.reduce((s, c) => s + c.length, 0);
      if (len > 512 * 1024 || this.at + changes.length > 1000000) return { error: "too_large" };
      let next = this.doc.text;
      const batch: ChangeSet[] = [];
      try {
        for (const value of changes) {
          const { change, out } = checkChange(value, next);
          batch.push(change);
          next = out;
        }
      } catch {
        return { error: "invalid" };
      }
      if (selection && (selection.anchor > next.length || selection.head > next.length)) return { error: "invalid" };
      if (changes.length) {
        const bytes = encoder.encode(next.sliceString(0, undefined, this.doc.crlf ? "\r\n" : "\n")).length;
        if (bytes + (this.doc.bom ? 3 : 0) > LIVE_LIMIT) return { error: "too_large" };
        // Stage a whole push first. A malformed second change must never
        // advance the clock or affect the first collaborator's cursor.
        for (const c of batch) {
          // A pathological number of fragments may exceed a reasonable
          // join payload. Stop offering source mapping until publication.
          if (this.positions) {
            const mapped = this.positions.composeDesc(c.desc);
            this.positions = mapped.toJSON().length <= 16384 ? mapped : undefined;
          }
          for (const peer of this.members.values()) {
            if (peer.selection) peer.selection = { anchor: c.mapPos(peer.selection.anchor, 1), head: c.mapPos(peer.selection.head, 1) };
          }
        }
        for (const change of changes) this.log.push({ tab: m.tab, change });
        this.contributors.add(req.user);
        this.doc.text = next;
        this.at += changes.length;
        this.logBytes += len;
        while (this.log.length > 4096 || this.logBytes > MAX_LOG) {
          this.logBytes -= this.log.shift()!.change.length;
          this.start++;
        }
      }
      if (selection) m.selection = selection;
    }
    // If someone else pushed first, accept nothing. The client first
    // integrates this ordered prefix, then sends rebased local changes.
    const updates: LiveUpdate[] = [];
    let size = 0;
    for (let i = at - this.start; i < this.log.length && updates.length < 128; i++) {
      const update = this.log[i]!;
      if (updates.length && size + update.change.length > 512 * 1024) break;
      size += update.change.length;
      updates.push(update);
    }
    const more = updates.length + at < this.at;
    return { value: { state: "open", at: at + updates.length, more, publishing: !!this.lease, updates, peers: more ? [] : this.peers(m, now) } };
  }
}
