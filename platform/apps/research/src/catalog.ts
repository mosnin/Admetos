import { CatalogEntry, CatalogToolId } from "@admetos/contracts";
import { ProviderError, type TraceMeta } from "./providers.js";

/**
 * The tool catalog port (ADR 0033, decisions 1 and 5). The treg.to adapter
 * and the deterministic fake implement it. The service decides what may be
 * called (`catalogRefusal` in the contract); an adapter only translates.
 */
export interface ToolCatalog {
  readonly name: string;
  search(query: string, limit: number, signal: AbortSignal): Promise<CatalogEntry[]>;
  describe(id: string, signal: AbortSignal): Promise<CatalogEntry | null>;
  call(q: { entry: CatalogEntry; arguments: Record<string, unknown>; ceilingMicros: number; idempotencyKey: string; trace: TraceMeta }, signal: AbortSignal): Promise<CatalogCallResult>;
}

export interface CatalogCallResult {
  ok: boolean;
  status: number;
  /** The tool's answer as JSON, or text when it is not JSON. Untrusted. */
  output: unknown;
  ref: string | null;
  costMicros: number;
  /** The catalog refused before the call because the reservation would pass the ceiling. */
  overCeiling?: boolean;
}

export const TREG_ORIGIN = "https://treg.to";
/** Biggest tool answer kept, in bytes of text: an agent's context, not an archive. */
export const MAX_OUTPUT_BYTES = 200_000;

type Json = Record<string, unknown>;

/** Micro-dollars as the decimal USD string treg reads in `X-Treg-Route-Max-Cost`, without floats. */
export function microsToUsd(micros: number): string {
  const whole = Math.floor(micros / 1_000_000);
  const frac = String(micros % 1_000_000).padStart(6, "0");
  return `${whole}.${frac}`;
}

/** A catalog entry from treg's JSON, or null when it is not one this service can reason about. */
export function entryOf(raw: unknown): CatalogEntry | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Json;
  if (!CatalogToolId.safeParse(r.id).success) return null;
  const cost = r.cost && typeof r.cost === "object" ? (r.cost as Json) : {};
  const usd = typeof cost.usd === "number" && Number.isFinite(cost.usd) && cost.usd >= 0 ? cost.usd : null;
  const parsed = CatalogEntry.safeParse({
    id: r.id,
    title: typeof r.name === "string" ? r.name.slice(0, 300) : String(r.id),
    ...(typeof r.summary === "string" ? { description: r.summary.slice(0, 4000) } : {}),
    ...(typeof r.provider === "string" ? { provider: r.provider.slice(0, 100) } : {}),
    kind: r.kind,
    // Anything other than the empty scope or `any_account` may touch an account: treat it as one.
    ownAccount: !(r.scope === "" || r.scope === undefined || r.scope === null || r.scope === "any_account"),
    method: typeof r.method === "string" ? r.method.toUpperCase().slice(0, 10) : "",
    costMicros: usd === null ? null : Math.ceil(usd * 1_000_000),
    async: Boolean(r.async),
    ...(r.input && typeof r.input === "object" ? { inputSchema: r.input as Record<string, unknown> } : {}),
  });
  return parsed.success ? parsed.data : null;
}

async function boundedText(res: Response): Promise<string> {
  const text = await res.text();
  return text.length > MAX_OUTPUT_BYTES ? text.slice(0, MAX_OUTPUT_BYTES) : text;
}

/**
 * treg.to over HTTP with one org-scoped token. Never sends `X-Treg-End-User`
 * (a call never runs on someone's connected account) and never passes a
 * caller's headers. Tags every call with org, app, agent and trace in
 * `X-Treg-Meta`, so treg's own spend by tag and its budgets line up with ours.
 */
export function tregCatalog(opts: { token: string; fetch: (url: string, init?: RequestInit) => Promise<Response>; origin?: string }): ToolCatalog {
  const origin = opts.origin ?? TREG_ORIGIN;
  async function getJson(path: string, signal: AbortSignal): Promise<unknown> {
    const res = await opts.fetch(`${origin}${path}`, { headers: { accept: "application/json" }, redirect: "manual", signal });
    if (res.status === 404) {
      await res.body?.cancel();
      return null;
    }
    if (!res.ok) {
      await res.body?.cancel();
      throw new ProviderError(`treg ${path.split("?")[0]} answered ${res.status}`, res.status);
    }
    return res.json();
  }
  return {
    name: "treg",
    async search(query, limit, signal) {
      const json = (await getJson(`/catalog/search?q=${encodeURIComponent(query)}&limit=${limit}`, signal)) as Json | null;
      const results = json && Array.isArray(json.results) ? json.results : [];
      return results.map(entryOf).filter((e): e is CatalogEntry => e !== null).slice(0, limit);
    },
    async describe(id, signal) {
      if (!CatalogToolId.safeParse(id).success) return null;
      const json = await getJson(`/catalog/endpoints/${encodeURIComponent(id)}`, signal);
      return entryOf(json && typeof json === "object" && "endpoint" in json ? (json as Json).endpoint : json);
    },
    async call(q, signal) {
      const tags = [`org=${q.trace.org}`, `app=${q.trace.app ?? "none"}`, ...(q.trace.agentId ? [`agent=${q.trace.agentId}`] : []), ...(q.trace.traceId ? [`trace=${q.trace.traceId}`] : [])].slice(0, 5);
      const headers: Record<string, string> = {
        "x-treg-token": opts.token,
        "x-treg-meta": tags.join(", "),
        "x-treg-route-max-cost": microsToUsd(q.ceilingMicros),
        "idempotency-key": q.idempotencyKey,
        accept: "application/json",
      };
      let url = `${origin}/call/${encodeURIComponent(q.entry.id)}`;
      const init: RequestInit = { method: q.entry.method, headers, redirect: "manual", signal };
      if (q.entry.method === "GET") {
        const params = new URLSearchParams();
        for (const [k, v] of Object.entries(q.arguments)) {
          if (v === undefined || v === null) continue;
          params.set(k, typeof v === "string" ? v : JSON.stringify(v));
        }
        const qs = params.toString();
        if (qs) url += `?${qs}`;
      } else {
        headers["content-type"] = "application/json";
        init.body = JSON.stringify(q.arguments);
      }
      const res = await opts.fetch(url, init);
      const ref = res.headers.get("x-treg-call-id");
      const cost = Number(res.headers.get("x-treg-cost-micro") ?? "0");
      const costMicros = Number.isSafeInteger(cost) && cost > 0 ? cost : 0;
      const text = await boundedText(res);
      let output: unknown = text;
      try {
        output = JSON.parse(text);
      } catch {
        // Not JSON: hand back the text.
      }
      if (res.status === 402 && output && typeof output === "object" && (output as Json).error === "route_max_cost") {
        return { ok: false, status: 402, output: null, ref, costMicros: 0, overCeiling: true };
      }
      const ok = res.ok && res.headers.get("x-treg-error") !== "1";
      return { ok, status: res.status, output: ok ? output : null, ref, costMicros };
    },
  };
}

/** A catalog that answers from a fixed list, over nothing. */
export function fakeCatalog(entries: CatalogEntry[], answer: (id: string, args: Record<string, unknown>) => { output: unknown; costMicros: number } = (id, args) => ({ output: { tool: id, args }, costMicros: 2_000 })): ToolCatalog & { calls: { id: string; ceilingMicros: number; idempotencyKey: string; meta: TraceMeta }[] } {
  const calls: { id: string; ceilingMicros: number; idempotencyKey: string; meta: TraceMeta }[] = [];
  return {
    name: "fake",
    calls,
    async search(query, limit) {
      const words = query.toLowerCase().split(/\s+/).filter(Boolean);
      return entries.filter((e) => words.some((w) => `${e.id} ${e.title} ${e.description ?? ""}`.toLowerCase().includes(w))).slice(0, limit);
    },
    async describe(id) {
      return entries.find((e) => e.id === id) ?? null;
    },
    async call(q) {
      calls.push({ id: q.entry.id, ceilingMicros: q.ceilingMicros, idempotencyKey: q.idempotencyKey, meta: q.trace });
      const a = answer(q.entry.id, q.arguments);
      if (a.costMicros > q.ceilingMicros) return { ok: false, status: 402, output: null, ref: null, costMicros: 0, overCeiling: true };
      return { ok: true, status: 200, output: a.output, ref: `call_${calls.length}`, costMicros: a.costMicros };
    },
  };
}
