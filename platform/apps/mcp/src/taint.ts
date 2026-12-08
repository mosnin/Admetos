import { TAINT_MAX_WINDOW_SECONDS, TaintLabel, canonicalJson } from "@admetos/contracts";

/**
 * Taint labels (ADR 0040): where the gateway remembers that a principal chain
 * was just handed output from a tool not declared `output: "trusted"`. The
 * gateway is the only writer. The label is kept for the longest window any
 * org may set; Govern decides, with the org's own window, whether it still
 * counts.
 *
 * The key is the principal chain (org, kind, id, delegation), never an MCP
 * session id: a caller could open a new session to shed a label, and could
 * not shed its own identity.
 */
export interface TaintLabels {
  get(key: string): Promise<TaintLabel | undefined>;
  /** Record a label; a newer `since` replaces an older one, an older never replaces a newer. */
  mark(key: string, label: TaintLabel): Promise<void>;
}

export function taintKey(principal: { org: { id: string }; kind: string; id: string; delegation: readonly { kind: string; id: string }[] }): string {
  return canonicalJson([principal.org.id, principal.kind, principal.id, principal.delegation]);
}

const newer = (a: TaintLabel | undefined, b: TaintLabel): TaintLabel => (a && Date.parse(a.since) >= Date.parse(b.since) ? a : b);

/** One process's labels: right for tests and local runs only. */
export function memoryTaintLabels(opts: { now?: () => number; max?: number } = {}): TaintLabels & { size(): number } {
  const now = opts.now ?? Date.now;
  const max = opts.max ?? 10_000;
  const labels = new Map<string, TaintLabel>();
  const live = (l: TaintLabel) => Date.parse(l.since) + TAINT_MAX_WINDOW_SECONDS * 1000 > now();
  return {
    size: () => labels.size,
    async get(key) {
      const l = labels.get(key);
      if (l && !live(l)) labels.delete(key);
      return l && live(l) ? l : undefined;
    },
    async mark(key, label) {
      if (!labels.has(key) && labels.size >= max) labels.delete(labels.keys().next().value!);
      labels.set(key, newer(labels.get(key), label));
    },
  };
}

type Storage = {
  get<T>(key: string): Promise<T | undefined>;
  put(key: string, value: unknown): Promise<void>;
  setAlarm(at: number): Promise<void>;
  deleteAll(): Promise<void>;
};

/** The Durable Object holding one principal chain's label, deleted by its alarm once no org's window could still count it. */
export class TaintLabelStore {
  constructor(private readonly state: { storage: Storage }, _env?: unknown) {}

  async fetch(request: Request): Promise<Response> {
    if (request.method !== "POST") return new Response(null, { status: 405 });
    let body: { op?: unknown; label?: unknown };
    try {
      body = (await request.json()) as typeof body;
    } catch {
      return Response.json({ error: "invalid json" }, { status: 400 });
    }
    const current = await this.state.storage.get<TaintLabel>("label");
    if (body.op === "get") return Response.json({ out: current ?? null });
    if (body.op !== "mark") return Response.json({ error: "no op" }, { status: 400 });
    const parsed = TaintLabel.safeParse(body.label);
    if (!parsed.success) return Response.json({ error: "not a label" }, { status: 400 });
    const next = newer(current, parsed.data);
    if (next !== current) {
      await this.state.storage.put("label", next);
      await this.state.storage.setAlarm(Date.parse(next.since) + TAINT_MAX_WINDOW_SECONDS * 1000);
    }
    return Response.json({ out: next });
  }

  async alarm(): Promise<void> {
    await this.state.storage.deleteAll();
  }
}

type Namespace = { idFromName(name: string): unknown; get(id: never): { fetch(url: string, init: RequestInit): Promise<Response> } };

export function durableObjectTaintLabels(namespace: Namespace, opts: { timeoutMs?: number; now?: () => number } = {}): TaintLabels {
  const timeoutMs = opts.timeoutMs ?? 2000;
  const now = opts.now ?? Date.now;
  async function call(key: string, body: Record<string, unknown>): Promise<TaintLabel | null> {
    const stub = namespace.get(namespace.idFromName(key) as never);
    const res = await stub.fetch("https://taint.invalid/op", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`taint store answered ${res.status}`);
    const out = ((await res.json()) as { out: unknown }).out;
    return out === null ? null : TaintLabel.parse(out);
  }
  return {
    async get(key) {
      const l = await call(key, { op: "get" });
      // Past the alarm but not yet deleted: no window counts it any more.
      return l && Date.parse(l.since) + TAINT_MAX_WINDOW_SECONDS * 1000 > now() ? l : undefined;
    },
    async mark(key, label) {
      await call(key, { op: "mark", label });
    },
  };
}
