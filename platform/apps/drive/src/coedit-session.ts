import {
  COEDIT_MAX_EDIT,
  type CoeditCommand,
  type CoeditBatch,
  type CoeditKind,
  type CoeditPlace,
  type CoeditReplies,
  type Coeditor,
} from "@admetos/contracts";

export type CoeditRequest = { user: string; input: CoeditCommand };
type Value = CoeditReplies[keyof CoeditReplies] | { ok: true; contributors: string[] };
export type CoeditResponse = { value: Value } | { error: "forbidden" | "invalid" | "conflict" | "rate_limited" | "too_large" };
export interface CoeditPort {
  office(req: CoeditRequest): Promise<CoeditResponse>;
}

type Member = Coeditor & { seen: number; at: number };
const ttl = 180000,
  leaseTime = 120000;
const encoder = new TextEncoder();
const maxLog = 12 * 1024 * 1024;
function validEdit(edit: string, kind: CoeditKind) {
  try {
    const rows: unknown = JSON.parse(edit);
    if (!Array.isArray(rows) || !rows.length || rows.length > 24000) return false;
    if (kind === "document") {
      if (
        rows.length > 4096 ||
        rows.some(
          (row) =>
            !row || !["replace", "replaceAround", "addMark", "removeMark", "addNodeMark", "removeNodeMark", "attr"].includes(row.stepType),
        )
      )
        return false;
    } else if (
      rows.some(
        (row) =>
          !Array.isArray(row) ||
          !row.length ||
          row.length > 2 ||
          !Array.isArray(row[0]) ||
          row[0][0] !== (kind === "workbook" ? "tabs" : "slides"),
      )
    )
      return false;
    // Bound work before storing an opaque message. Native validation at
    // each recipient separately protects rendering and file generation.
    let left = 200000;
    const visit = (v: unknown, depth: number): boolean => {
      if (--left < 0 || depth > 48) return false;
      if (!v || typeof v !== "object") return true;
      for (const [k, x] of Object.entries(v)) {
        if (k === "__proto__" || k === "constructor" || k === "prototype" || !visit(x, depth + 1)) return false;
      }
      return true;
    };
    return visit(rows, 0);
  } catch {
    return false;
  }
}

// In-memory only. No uploaded bytes, editor drafts, tickets, operations or
// cursors are written to DO storage. An eviction closes the session. A client
// can recover locally through its separate private Files draft.
export class CoeditSession {
  private base = "";
  private kind: CoeditKind | undefined;
  private members = new Map<string, Member>();
  private contributors = new Set<string>();
  private log: (CoeditBatch & { bytes: number })[] = [];
  private total = 0;
  private lease?: { ticket: string; id: string; until: number } | undefined;

  private reset() {
    this.base = "";
    this.kind = undefined;
    this.members.clear();
    this.contributors.clear();
    this.log = [];
    this.total = 0;
    this.lease = undefined;
  }
  private peers(member: Member, now: number): Coeditor[] {
    return Array.from(this.members.values())
      .filter((m) => m !== member && now - m.seen < 15000)
      .map((m) => ({
        user: m.user,
        tab: m.tab,
        pending: m.pending,
        ...(m.place && m.at === this.log.length ? { place: m.place } : {}),
      }));
  }
  handle({ user, input: a }: CoeditRequest, now: number): CoeditResponse {
    if (this.lease && now >= this.lease.until) this.lease = undefined;
    for (const [id, m] of this.members) if (now - m.seen >= ttl && id !== this.lease?.ticket) this.members.delete(id);
    if (!this.members.size) this.reset();
    if (a.op === "coJoin") {
      if (this.lease || (this.base && (this.base !== a.base || this.kind !== a.kind))) return { error: "conflict" };
      if (this.members.size >= 24 || [...this.members.values()].filter((m) => m.user === user).length >= 6)
        return { error: "rate_limited" };
      const ticket = crypto.randomUUID(),
        tab = crypto.randomUUID();
      this.base = a.base;
      this.kind = a.kind;
      this.members.set(ticket, { user, tab, at: 0, pending: false, seen: now });
      return { value: { ticket, tab } };
    }
    const m = this.members.get(a.ticket);
    if (!m && a.op === "coLeave") return { value: { ok: true } };
    if (!m) return a.op === "coSync" ? { value: { state: "closed" } } : { error: "conflict" };
    if (m.user !== user) return { error: "forbidden" };
    if (a.op === "coLeave") {
      if (this.lease?.ticket === a.ticket) this.lease = undefined;
      this.members.delete(a.ticket);
      if (!this.members.size) this.reset();
      return { value: { ok: true } };
    }
    m.seen = now;
    if (a.op === "coFinish") {
      if (this.lease?.ticket !== a.ticket || this.lease.id !== a.lease) return { error: "conflict" };
      const contributors = Array.from(this.contributors);
      if (a.published) this.reset();
      else this.lease = undefined;
      return { value: { ok: true, contributors } };
    }
    if (a.op === "coFreeze") {
      if (this.lease || a.at !== this.log.length || !a.at || this.peers(m, now).some((p) => p.pending)) return { error: "conflict" };
      const id = crypto.randomUUID();
      this.lease = { ticket: a.ticket, id, until: now + leaseTime };
      return { value: { lease: id } };
    }
    if (a.at > this.log.length || (a.place && a.place.kind !== this.kind)) return { error: "invalid" };
    // One tab has at most one submission in flight. A retried or stale
    // request sees the same ordered suffix, never a duplicate commit.
    const head = a.at === this.log.length;
    if (head && a.edit && !this.lease) {
      const bytes = encoder.encode(a.edit).byteLength;
      if (bytes > COEDIT_MAX_EDIT || this.total + bytes > maxLog || this.log.length >= 10000) return { error: "too_large" };
      if (!this.kind || !validEdit(a.edit, this.kind)) return { error: "invalid" };
      if (this.contributors.size >= 64 && !this.contributors.has(user)) return { error: "rate_limited" };
      this.log.push({ tab: m.tab, edit: a.edit, bytes });
      this.total += bytes;
      this.contributors.add(user);
    }
    m.at = head ? this.log.length : a.at;
    m.pending = a.pending || !!(a.edit && (!head || this.lease));
    if (a.place) m.place = a.place;
    else delete m.place;
    let size = 0;
    const batches: CoeditBatch[] = [];
    for (let i = a.at; i < this.log.length; i++) {
      const batch = this.log[i]!;
      if (batches.length >= 64 || (batches.length && size + batch.bytes > 256 * 1024)) break;
      batches.push({ tab: batch.tab, edit: batch.edit });
      size += batch.bytes;
    }
    const at = a.at + batches.length;
    return { value: { state: "open", at, more: at < this.log.length, batches, peers: this.peers(m, now), publishing: !!this.lease } };
  }
}
