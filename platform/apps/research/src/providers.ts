import type { Basis, ExtractedPage, FoundEntity, Processor, SearchHit } from "@admetos/contracts";

/**
 * The research port (ADR 0033, decision 1). The service sees only this; the
 * Parallel adapter below and the deterministic fake are the two
 * implementations. Vendor JSON never leaves an adapter.
 */
export interface ResearchProvider {
  readonly name: string;
  search(q: { objective: string; queries: string[]; mode: "fast" | "advanced"; maxResults: number; trace: TraceMeta }, signal: AbortSignal): Promise<{ ref: string | null; hits: SearchHit[] }>;
  extract(q: { urls: string[]; objective?: string; fullContent: boolean; trace: TraceMeta }, signal: AbortSignal): Promise<{ ref: string | null; pages: ExtractedPage[]; failed: string[] }>;
  entities(q: { entityType: "companies" | "people"; objective: string; limit: number; trace: TraceMeta }, signal: AbortSignal): Promise<{ ref: string | null; entities: FoundEntity[] }>;
  startTask(q: { input: string | Record<string, unknown>; processor: Processor; outputSchema?: Record<string, unknown>; webhookUrl: string | null; trace: TraceMeta }, signal: AbortSignal): Promise<{ ref: string }>;
  /** A run's state; `output` and `basis` only once it completed. */
  readTask(ref: string, signal: AbortSignal): Promise<TaskReading>;
}

export type TaskReading =
  | { state: "running" }
  | { state: "completed"; output: unknown; basis: Basis[] }
  | { state: "failed"; error: string };

/** What a provider may record about the call, for its own logs: never content. */
export interface TraceMeta {
  traceId: string | null;
  org: string;
  app: string | null;
  agentId: string | null;
}

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

// ---- Parallel ---------------------------------------------------------------

export const PARALLEL_ORIGIN = "https://api.parallel.ai";

type Json = Record<string, unknown>;

const str = (v: unknown, max: number): string | undefined => (typeof v === "string" && v.length ? v.slice(0, max) : undefined);
const strings = (v: unknown, n: number, max: number): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, n).map((x) => x.slice(0, max)) : []);
const httpUrl = (v: unknown): string | undefined => {
  if (typeof v !== "string" || v.length > 2048) return undefined;
  try {
    const u = new URL(v);
    return u.protocol === "https:" || u.protocol === "http:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
};

function hitOf(r: Json, excerptMax: number): SearchHit | null {
  const url = httpUrl(r.url);
  if (!url) return null;
  const title = str(r.title, 500);
  const publishedAt = str(r.publish_date, 40);
  return { url, ...(title ? { title } : {}), ...(publishedAt ? { publishedAt } : {}), excerpts: strings(r.excerpts, 20, excerptMax) };
}

function basisOf(raw: unknown): Basis[] {
  if (!Array.isArray(raw)) return [];
  const out: Basis[] = [];
  for (const b of raw.slice(0, 100)) {
    if (!b || typeof b !== "object") continue;
    const r = b as Json;
    const citations = (Array.isArray(r.citations) ? r.citations : []).flatMap((c: unknown) => {
      if (!c || typeof c !== "object") return [];
      const url = httpUrl((c as Json).url);
      if (!url) return [];
      const title = str((c as Json).title, 500);
      return [{ url, ...(title ? { title } : {}), excerpts: strings((c as Json).excerpts, 10, 4000) }];
    });
    const confidence = r.confidence === "high" || r.confidence === "medium" || r.confidence === "low" ? r.confidence : undefined;
    const reasoning = str(r.reasoning, 4000);
    out.push({ field: str(r.field, 200) ?? "", citations: citations.slice(0, 20), ...(reasoning ? { reasoning } : {}), ...(confidence ? { confidence } : {}) });
  }
  return out;
}

/**
 * Parallel's REST API (docs.parallel.ai): `/v1/search`, `/v1/extract`,
 * `/v1beta/findall/entity-search` and `/v1/tasks/runs`. `fetch` is the
 * guarded, traced fetch from the composition root; it never follows a
 * redirect. The trace id rides in the run's metadata.
 */
export function parallelProvider(opts: { apiKey: string; fetch: (url: string, init?: RequestInit) => Promise<Response>; origin?: string }): ResearchProvider {
  const origin = opts.origin ?? PARALLEL_ORIGIN;
  async function call(method: "GET" | "POST", path: string, body: Json | undefined, signal: AbortSignal): Promise<Json> {
    const res = await opts.fetch(`${origin}${path}`, {
      method,
      headers: { "x-api-key": opts.apiKey, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: "manual",
      signal,
    });
    if (!res.ok) {
      // The vendor's error body is never handed to a caller; the status is enough to decide.
      await res.body?.cancel();
      throw new ProviderError(`parallel ${path} answered ${res.status}`, res.status);
    }
    const json = (await res.json()) as unknown;
    if (!json || typeof json !== "object") throw new ProviderError(`parallel ${path} answered no object`, 502);
    return json as Json;
  }
  const meta = (t: TraceMeta) => ({ admetos_org: t.org, ...(t.app ? { admetos_app: t.app } : {}), ...(t.agentId ? { admetos_agent: t.agentId } : {}), ...(t.traceId ? { trace_id: t.traceId } : {}) });

  return {
    name: "parallel",
    async search(q, signal) {
      const r = await call("POST", "/v1/search", { objective: q.objective, search_queries: q.queries, mode: q.mode, advanced_settings: { max_results: q.maxResults } }, signal);
      const hits = (Array.isArray(r.results) ? r.results : []).flatMap((x: unknown) => (x && typeof x === "object" ? [hitOf(x as Json, 4000)].filter((h): h is SearchHit => h !== null) : []));
      return { ref: str(r.search_id, 200) ?? null, hits: hits.slice(0, q.maxResults) };
    },
    async extract(q, signal) {
      const r = await call("POST", "/v1/extract", { urls: q.urls, ...(q.objective ? { objective: q.objective } : {}), advanced_settings: { full_content: q.fullContent } }, signal);
      const pages: ExtractedPage[] = [];
      for (const x of Array.isArray(r.results) ? r.results : []) {
        if (!x || typeof x !== "object") continue;
        const hit = hitOf(x as Json, 8000);
        if (!hit) continue;
        const content = q.fullContent ? str((x as Json).full_content, 200_000) : undefined;
        pages.push({ ...hit, ...(content ? { content } : {}) });
      }
      const failed = (Array.isArray(r.errors) ? r.errors : []).flatMap((e: unknown) => {
        const url = e && typeof e === "object" ? httpUrl((e as Json).url) : undefined;
        return url ? [url] : [];
      });
      return { ref: str(r.extract_id, 200) ?? null, pages, failed };
    },
    async entities(q, signal) {
      const r = await call("POST", "/v1beta/findall/entity-search", { entity_type: q.entityType, objective: q.objective, match_limit: q.limit }, signal);
      const entities: FoundEntity[] = [];
      for (const x of Array.isArray(r.entities) ? r.entities : []) {
        if (!x || typeof x !== "object") continue;
        const name = str((x as Json).name, 300);
        if (!name) continue;
        const url = httpUrl((x as Json).url);
        const description = str((x as Json).description, 2000);
        entities.push({ name, ...(url ? { url } : {}), ...(description ? { description } : {}) });
      }
      return { ref: str(r.entity_set_id, 200) ?? null, entities: entities.slice(0, q.limit) };
    },
    async startTask(q, signal) {
      const r = await call(
        "POST",
        "/v1/tasks/runs",
        {
          input: q.input,
          processor: q.processor,
          ...(q.outputSchema ? { task_spec: { output_schema: { type: "json", json_schema: q.outputSchema } } } : {}),
          metadata: meta(q.trace),
          ...(q.webhookUrl ? { webhook: { url: q.webhookUrl, event_types: ["task_run.status"] } } : {}),
        },
        signal,
      );
      const ref = str(r.run_id, 200);
      if (!ref) throw new ProviderError("parallel task run without an id", 502);
      return { ref };
    },
    async readTask(ref, signal) {
      const path = `/v1/tasks/runs/${encodeURIComponent(ref)}`;
      const run = await call("GET", path, undefined, signal);
      if (run.status === "failed" || run.status === "cancelled") {
        const first = Array.isArray(run.errors) && run.errors[0] && typeof run.errors[0] === "object" ? (run.errors[0] as Json) : {};
        return { state: "failed", error: str(first.code, 100) ?? "failed" };
      }
      if (run.status !== "completed") return { state: "running" };
      const result = await call("GET", `${path}/result`, undefined, signal);
      const output = result.output && typeof result.output === "object" ? (result.output as Json) : {};
      return { state: "completed", output: output.content ?? null, basis: basisOf(output.basis) };
    },
  };
}

// ---- the deterministic fake ------------------------------------------------

/**
 * A provider that answers from its inputs alone: the same question always
 * gives the same answer, with nothing over the network. Tests and the
 * offline demo use it; production never falls back to it.
 */
export function fakeResearch(): ResearchProvider & { runs: Map<string, TaskReading>; calls: string[] } {
  const runs = new Map<string, TaskReading>();
  const calls: string[] = [];
  let n = 0;
  const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "q";
  return {
    name: "fake",
    runs,
    calls,
    async search(q) {
      calls.push("search");
      const hits = q.queries.slice(0, q.maxResults).map((query, i) => ({
        url: `https://example.org/${slug(query)}/${i + 1}`,
        title: `About ${query}`,
        excerpts: [`${q.objective} (${query})`],
      }));
      return { ref: `fs_${++n}`, hits };
    },
    async extract(q) {
      calls.push("extract");
      const pages = q.urls.map((url) => ({ url, title: `Page ${new URL(url).hostname}`, excerpts: [`Excerpt for ${q.objective ?? "the page"}`], ...(q.fullContent ? { content: `# ${url}` } : {}) }));
      return { ref: `fe_${++n}`, pages, failed: [] };
    },
    async entities(q) {
      calls.push("entities");
      const entities = Array.from({ length: Math.min(q.limit, 3) }, (_, i) => ({ name: `${q.entityType === "people" ? "Person" : "Company"} ${i + 1}`, url: `https://example.com/${q.entityType}/${i + 1}`, description: q.objective }));
      return { ref: `fn_${++n}`, entities };
    },
    async startTask(q) {
      calls.push("startTask");
      const ref = `trun_fake${++n}`;
      runs.set(ref, { state: "running" });
      calls.push(`processor:${q.processor}`);
      return { ref };
    },
    async readTask(ref) {
      calls.push("readTask");
      const r = runs.get(ref);
      if (!r) throw new ProviderError("unknown run", 404);
      return r;
    },
  };
}

/** Finish a fake run, as Parallel would when it completes. */
export function completeFakeRun(fake: { runs: Map<string, TaskReading> }, ref: string, reading: TaskReading): void {
  fake.runs.set(ref, reading);
}
