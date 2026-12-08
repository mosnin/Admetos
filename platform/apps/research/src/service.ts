import {
  CatalogCallRequest,
  CatalogSearchRequest,
  EntitiesRequest,
  EventEnvelope,
  ExtractRequest,
  RESEARCH_APP,
  SearchRequest,
  TaskRequest,
  canonicalJson,
  catalogRefusal,
  researchMeter,
  type CatalogEntry,
  type ReceiptKind,
  type ResearchErrorCode,
  type ResearchPrices,
  type ResearchReceipt,
  type ResearchTask,
  type ResearchTaskEventData,
  type TaskState,
} from "@admetos/contracts";
import { createLogger, errorFields } from "@admetos/sdk/trace";
import type { ToolCatalog } from "./catalog.js";
import type { Meter } from "./meter.js";
import { ProviderError, type ResearchProvider, type TaskReading, type TraceMeta } from "./providers.js";
import { checkExtractUrl } from "./urls.js";

const log = createLogger("research");

/** Who is asking, from the verified token: never from the body. */
export interface Caller {
  org: string;
  /** The product whose token this is (its manifest id), or the gateway's. */
  app: string | null;
  /** The agent the call is for: the token's own agent, or the one a product names. */
  agentId: string | null;
  /** A product's machine token may name the agent it acts for (`agentId` in the body); a person's may not. */
  namesAgents: boolean;
  scopes: readonly string[];
  traceId: string | null;
  traceparent: string | null;
}

export interface ServiceDeps {
  db: D1Database;
  provider: ResearchProvider | null;
  catalog: ToolCatalog | null;
  meter: Meter | null;
  prices: ResearchPrices;
  /** Where Parallel posts finished runs; null polls only. */
  webhookUrl: string | null;
  now: () => number;
}

export type Outcome<T> = { ok: true; value: T } | { ok: false; status: number; code: ResearchErrorCode | string; message: string; body?: unknown };

const fail = <T>(status: number, code: ResearchErrorCode | string, message: string, body?: unknown): Outcome<T> => ({ ok: false, status, code, message, ...(body !== undefined ? { body } : {}) });

/** Deadlines per call (ADR 0033, decision 10). */
export const DEADLINE_MS = { lookup: 30_000, read: 10_000 } as const;
/** How long a finished task's output is kept. */
export const TASK_RETENTION_MS = 7 * 24 * 3600 * 1000;
/** How long a task's hold lasts: longer than any processor's run. */
export const TASK_HOLD_TTL_SECONDS = 24 * 3600;
const CATALOG_CACHE_MS = 10 * 60 * 1000;

function newId(prefix: "rsr" | "rtk"): string {
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  return `${prefix}_${[...bytes].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

async function sha256(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonicalJson(value ?? null)));
  return `sha256:${[...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
}

function parse<T>(schema: { safeParse(v: unknown): { success: true; data: T } | { success: false; error: { issues: { path: PropertyKey[]; message: string }[] } } }, body: unknown): Outcome<T> {
  const r = schema.safeParse(body);
  if (r.success) return { ok: true, value: r.data };
  const issue = r.error.issues[0];
  return fail(400, "invalid_request", issue ? `${issue.path.join(".") || "body"}: ${issue.message}` : "invalid request");
}

export function createService(deps: ServiceDeps) {
  const { db } = deps;
  const catalogCache = new Map<string, { entry: CatalogEntry | null; until: number }>();

  const meta = (c: Caller, agentId: string | null): TraceMeta => ({ traceId: c.traceId, org: c.org, app: c.app, agentId });
  const agentFor = (c: Caller, named: string | undefined): string | null => c.agentId ?? (c.namesAgents ? (named ?? null) : null);

  async function writeReceipt(c: Caller, r: { id: string; kind: ReceiptKind; provider: string; ref: string | null; cost: number; result: unknown; agentId: string | null }): Promise<ResearchReceipt> {
    const at = deps.now();
    const receipt: ResearchReceipt = { id: r.id, at: new Date(at).toISOString(), kind: r.kind, provider: r.provider, providerRef: r.ref, costMicros: r.cost, resultHash: await sha256(r.result), traceId: c.traceId };
    await db
      .prepare("INSERT INTO receipts (id, org_id, app, agent_id, kind, provider, provider_ref, cost_micros, result_hash, trace_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(receipt.id, c.org, c.app, r.agentId, r.kind, r.provider, r.ref, r.cost, receipt.resultHash, c.traceId, at)
      .run();
    return receipt;
  }

  /**
   * One paid synchronous call: hold the ceiling, run, capture what it cost,
   * keep a receipt. A provider failure releases the hold and costs nothing.
   */
  async function paid<T>(
    c: Caller,
    q: { kind: ReceiptKind; detail?: string; ceiling: number; agentId: string | null; provider: string },
    run: (receiptId: string, signal: AbortSignal) => Promise<{ ref: string | null; result: T; cost: number } | Outcome<never>>,
  ): Promise<Outcome<{ result: T; receipt: ResearchReceipt }>> {
    if (!deps.meter) return fail(503, "billing_unavailable", "research cannot bill this workspace right now");
    const id = newId("rsr");
    const meter = researchMeter(q.kind, q.detail);
    const hold = await deps.meter.hold({ org: c.org, idempotencyKey: `${id}.hold`, micros: q.ceiling, meter, agentId: q.agentId, description: `${meter} for ${c.app ?? "a person"}` });
    if (!hold.ok) return fail(hold.status, hold.code, hold.status === 402 ? "the workspace wallet cannot cover this call" : hold.status === 403 ? "a budget does not allow this call" : "billing is unavailable", hold.body ?? undefined);
    let out: { ref: string | null; result: T; cost: number } | Outcome<never>;
    try {
      out = await run(id, AbortSignal.timeout(DEADLINE_MS.lookup));
    } catch (err) {
      await settle(c.org, hold.holdId, id, 0, meter);
      log.warn("provider call failed", { event: "research.provider_failed", kind: q.kind, provider: q.provider, status: err instanceof ProviderError ? err.status : undefined, ...errorFields(err) });
      return fail(502, "provider_failed", "the research provider did not answer; nothing was charged");
    }
    if ("ok" in out) {
      await settle(c.org, hold.holdId, id, 0, meter);
      return out;
    }
    const cost = Math.min(out.cost, q.ceiling);
    await settle(c.org, hold.holdId, id, cost, meter);
    const receipt = await writeReceipt(c, { id, kind: q.kind, provider: q.provider, ref: out.ref, cost, result: out.result, agentId: q.agentId });
    log.info("research call", { event: "research.call", kind: q.kind, provider: q.provider, receipt: id, costMicros: cost, app: c.app });
    return { ok: true, value: { result: out.result, receipt } };
  }

  async function settle(org: string, holdId: string, receiptId: string, micros: number, meter: string): Promise<void> {
    try {
      await deps.meter!.settle({ org, holdId, idempotencyKey: `${receiptId}.capture`, micros, meter });
    } catch (err) {
      // The hold lapses on its own; the workspace is never charged more than the hold.
      log.error("settling a hold failed", { event: "research.settle_failed", holdId, receipt: receiptId, ...errorFields(err) });
    }
  }

  function ceilingFor(price: number, max: number | undefined): Outcome<number> {
    if (max !== undefined && max < price) return fail(400, "over_cost_ceiling", `this call costs ${price} micro-dollars, over maxCostMicros`);
    return { ok: true, value: price };
  }

  const needsProvider = <T>(): Outcome<T> => fail(503, "provider_unconfigured", "web research is not configured");

  async function search(c: Caller, body: unknown) {
    const p = parse(SearchRequest, body);
    if (!p.ok) return p;
    const q = p.value;
    const provider = deps.provider;
    if (!provider) return needsProvider();
    const ceiling = ceilingFor(deps.prices[`search.${q.mode}`], q.maxCostMicros);
    if (!ceiling.ok) return ceiling;
    const agentId = agentFor(c, q.agentId);
    return paid(c, { kind: "search", detail: q.mode, ceiling: ceiling.value, agentId, provider: provider.name }, async (_id, signal) => {
      const r = await provider.search({ objective: q.objective, queries: q.queries, mode: q.mode, maxResults: q.maxResults, trace: meta(c, agentId) }, signal);
      return { ref: r.ref, result: { results: r.hits }, cost: ceiling.value };
    });
  }

  async function extract(c: Caller, body: unknown) {
    const p = parse(ExtractRequest, body);
    if (!p.ok) return p;
    const q = p.value;
    for (const url of q.urls) {
      const problem = checkExtractUrl(url);
      if (problem) return fail(400, "url_not_allowed", `${url}: ${problem}`);
    }
    const provider = deps.provider;
    if (!provider) return needsProvider();
    const ceiling = ceilingFor(deps.prices["extract.url"] * q.urls.length, q.maxCostMicros);
    if (!ceiling.ok) return ceiling;
    const agentId = agentFor(c, q.agentId);
    return paid(c, { kind: "extract", ceiling: ceiling.value, agentId, provider: provider.name }, async (_id, signal) => {
      const r = await provider.extract({ urls: q.urls, ...(q.objective ? { objective: q.objective } : {}), fullContent: q.fullContent, trace: meta(c, agentId) }, signal);
      // Billed per URL that came back, as Parallel bills.
      return { ref: r.ref, result: { results: r.pages, failed: r.failed }, cost: deps.prices["extract.url"] * r.pages.length };
    });
  }

  async function entities(c: Caller, body: unknown) {
    const p = parse(EntitiesRequest, body);
    if (!p.ok) return p;
    const q = p.value;
    const provider = deps.provider;
    if (!provider) return needsProvider();
    const ceiling = ceilingFor(deps.prices.entities, q.maxCostMicros);
    if (!ceiling.ok) return ceiling;
    const agentId = agentFor(c, q.agentId);
    return paid(c, { kind: "entities", detail: q.entityType, ceiling: ceiling.value, agentId, provider: provider.name }, async (_id, signal) => {
      const r = await provider.entities({ entityType: q.entityType, objective: q.objective, limit: q.limit, trace: meta(c, agentId) }, signal);
      return { ref: r.ref, result: { entities: r.entities }, cost: ceiling.value };
    });
  }

  // ---- asynchronous tasks ----------------------------------------------------

  interface TaskRow {
    id: string;
    org_id: string;
    app: string | null;
    agent_id: string | null;
    processor: ResearchTask["processor"];
    provider_ref: string;
    hold_id: string | null;
    ceiling_micros: number;
    state: TaskState;
    output: string | null;
    basis: string | null;
    error: string | null;
    receipt_id: string;
    final_receipt_id: string | null;
    traceparent: string | null;
    created_at: number;
    finished_at: number | null;
  }

  async function startTask(c: Caller, body: unknown): Promise<Outcome<ResearchTask>> {
    const p = parse(TaskRequest, body);
    if (!p.ok) return p;
    const q = p.value;
    const provider = deps.provider;
    if (!provider) return needsProvider();
    if (!deps.meter) return fail(503, "billing_unavailable", "research cannot bill this workspace right now");
    const ceiling = ceilingFor(deps.prices[`task.${q.processor}`], q.maxCostMicros);
    if (!ceiling.ok) return ceiling;
    const agentId = agentFor(c, q.agentId);
    const id = newId("rtk");
    const receiptId = newId("rsr");
    const meter = researchMeter("task", q.processor);
    const hold = await deps.meter.hold({ org: c.org, idempotencyKey: `${receiptId}.hold`, micros: ceiling.value, meter, agentId, description: `${meter} for ${c.app ?? "a person"}`, ttlSeconds: TASK_HOLD_TTL_SECONDS });
    if (!hold.ok) return fail(hold.status, hold.code, hold.status === 402 ? "the workspace wallet cannot cover this task" : hold.status === 403 ? "a budget does not allow this task" : "billing is unavailable", hold.body ?? undefined);
    let ref: string;
    try {
      ({ ref } = await provider.startTask({ input: q.input, processor: q.processor, ...(q.outputSchema ? { outputSchema: q.outputSchema } : {}), webhookUrl: deps.webhookUrl, trace: meta(c, agentId) }, AbortSignal.timeout(DEADLINE_MS.lookup)));
    } catch (err) {
      await settle(c.org, hold.holdId, receiptId, 0, meter);
      log.warn("starting a task failed", { event: "research.provider_failed", kind: "task", ...errorFields(err) });
      return fail(502, "provider_failed", "the research provider did not start the task; nothing was charged");
    }
    const receipt = await writeReceipt(c, { id: receiptId, kind: "task", provider: provider.name, ref, cost: 0, result: { task: id, ref }, agentId });
    const now = deps.now();
    await db
      .prepare("INSERT INTO tasks (id, org_id, app, agent_id, processor, provider_ref, hold_id, ceiling_micros, state, receipt_id, traceparent, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'running', ?, ?, ?)")
      .bind(id, c.org, c.app, agentId, q.processor, ref, hold.holdId, ceiling.value, receiptId, c.traceparent, now)
      .run();
    return { ok: true, value: { id, state: "running", processor: q.processor, createdAt: new Date(now).toISOString(), finishedAt: null, receipt } };
  }

  async function readReceipt(id: string): Promise<ResearchReceipt> {
    const r = await db.prepare("SELECT * FROM receipts WHERE id = ?").bind(id).first<{ id: string; created_at: number; kind: ReceiptKind; provider: string; provider_ref: string | null; cost_micros: number; result_hash: string; trace_id: string | null }>();
    if (!r) throw new Error(`receipt ${id} is missing`);
    return { id: r.id, at: new Date(r.created_at).toISOString(), kind: r.kind, provider: r.provider, providerRef: r.provider_ref, costMicros: r.cost_micros, resultHash: r.result_hash, traceId: r.trace_id };
  }

  async function taskView(row: TaskRow): Promise<ResearchTask> {
    const receipt = await readReceipt(row.final_receipt_id ?? row.receipt_id);
    return {
      id: row.id,
      state: row.state,
      processor: row.processor,
      createdAt: new Date(row.created_at).toISOString(),
      finishedAt: row.finished_at ? new Date(row.finished_at).toISOString() : null,
      ...(row.output !== null ? { output: JSON.parse(row.output) } : {}),
      ...(row.basis !== null ? { basis: JSON.parse(row.basis) } : {}),
      ...(row.error ? { error: row.error } : {}),
      receipt,
    };
  }

  /** A task in the caller's workspace. Another workspace's task is not found, never forbidden. */
  async function getTask(c: Caller, id: string): Promise<Outcome<ResearchTask>> {
    if (!/^rtk_[a-z0-9]{16,32}$/.test(id)) return fail(404, "not_found", "no such task");
    const row = await db.prepare("SELECT * FROM tasks WHERE id = ? AND org_id = ?").bind(id, c.org).first<TaskRow>();
    if (!row) return fail(404, "not_found", "no such task");
    // A running task whose webhook has not come yet is read once, so a caller polling sees it finish.
    if (row.state === "running" && deps.provider) {
      try {
        const reading = await deps.provider.readTask(row.provider_ref, AbortSignal.timeout(DEADLINE_MS.read));
        if (reading.state !== "running") await finish(row, reading);
        const fresh = await db.prepare("SELECT * FROM tasks WHERE id = ?").bind(id).first<TaskRow>();
        return { ok: true, value: await taskView(fresh!) };
      } catch (err) {
        log.warn("reading a task failed", { event: "research.task_read_failed", task: id, ...errorFields(err) });
      }
    }
    return { ok: true, value: await taskView(row) };
  }

  /**
   * Finish a run once, whoever sees it first (webhook, poll or a read): one
   * conditional update claims it, then the hold is settled, the receipt
   * written and the completion event queued.
   */
  async function finish(row: TaskRow, reading: Exclude<TaskReading, { state: "running" }>): Promise<boolean> {
    const now = deps.now();
    const finalReceipt = newId("rsr");
    const claimed = await db
      .prepare("UPDATE tasks SET state = ?, output = ?, basis = ?, error = ?, finished_at = ?, final_receipt_id = ? WHERE id = ? AND state = 'running'")
      .bind(
        reading.state,
        reading.state === "completed" ? JSON.stringify(reading.output ?? null) : null,
        reading.state === "completed" ? JSON.stringify(reading.basis) : null,
        reading.state === "failed" ? reading.error.slice(0, 500) : null,
        now,
        finalReceipt,
        row.id,
      )
      .run();
    if (!claimed.meta.changes) return false;
    const cost = reading.state === "completed" ? row.ceiling_micros : 0;
    const meter = researchMeter("task", row.processor);
    if (row.hold_id && deps.meter) await settle(row.org_id, row.hold_id, row.receipt_id, cost, meter);
    const caller: Caller = { org: row.org_id, app: row.app, agentId: row.agent_id, namesAgents: false, scopes: [], traceId: row.traceparent?.split("-")[1] ?? null, traceparent: row.traceparent };
    await writeReceipt(caller, { id: finalReceipt, kind: "task", provider: deps.provider?.name ?? "unknown", ref: row.provider_ref, cost, result: reading.state === "completed" ? { output: reading.output, basis: reading.basis } : { error: reading.error }, agentId: row.agent_id });
    const data: ResearchTaskEventData = { taskId: row.id, app: row.app ?? "none", agentId: row.agent_id, processor: row.processor, state: reading.state, receiptId: finalReceipt, costMicros: cost };
    const envelope = EventEnvelope.parse({
      specversion: "1.0",
      id: finalReceipt,
      source: `adm://${RESEARCH_APP}`,
      type: `com.admetos.research.task.${reading.state}`,
      time: new Date(now).toISOString(),
      subject: row.id,
      datacontenttype: "application/json",
      data,
      orgid: row.org_id,
      actortype: "system",
      actorid: RESEARCH_APP,
      ...(row.traceparent ? { traceparent: row.traceparent } : {}),
    });
    await db.prepare("INSERT INTO outbox (event_id, org_id, task_id, envelope, created_at) VALUES (?, ?, ?, ?, ?)").bind(finalReceipt, row.org_id, row.id, JSON.stringify(envelope), now).run();
    log.info("task finished", { event: "research.task_finished", task: row.id, state: reading.state, costMicros: cost });
    return true;
  }

  /** A provider's webhook names a run; finish it from a fresh read, never from the webhook's own body. */
  async function onProviderRun(ref: string): Promise<boolean> {
    const row = await db.prepare("SELECT * FROM tasks WHERE provider_ref = ?").bind(ref).first<TaskRow>();
    if (!row || row.state !== "running" || !deps.provider) return false;
    const reading = await deps.provider.readTask(ref, AbortSignal.timeout(DEADLINE_MS.read));
    return reading.state === "running" ? false : finish(row, reading);
  }

  /** The cron: read runs older than two minutes the webhook has not finished, a few at a time. */
  async function pollRunning(limit = 25): Promise<number> {
    if (!deps.provider) return 0;
    const now = deps.now();
    const { results } = await db
      .prepare("SELECT * FROM tasks WHERE state = 'running' AND created_at < ? AND (polled_at IS NULL OR polled_at < ?) ORDER BY created_at LIMIT ?")
      .bind(now - 120_000, now - 60_000, limit)
      .all<TaskRow>();
    let finished = 0;
    for (const row of results) {
      await db.prepare("UPDATE tasks SET polled_at = ? WHERE id = ?").bind(now, row.id).run();
      try {
        const reading = await deps.provider.readTask(row.provider_ref, AbortSignal.timeout(DEADLINE_MS.read));
        if (reading.state !== "running" && (await finish(row, reading))) finished++;
      } catch (err) {
        log.warn("polling a task failed", { event: "research.task_read_failed", task: row.id, ...errorFields(err) });
      }
    }
    return finished;
  }

  /** Clear outputs older than the retention; the receipts stay. */
  async function pruneTasks(): Promise<number> {
    const r = await db
      .prepare("UPDATE tasks SET output = NULL, basis = NULL WHERE state != 'running' AND finished_at < ? AND (output IS NOT NULL OR basis IS NOT NULL)")
      .bind(deps.now() - TASK_RETENTION_MS)
      .run();
    return r.meta.changes ?? 0;
  }

  // ---- the tool catalog ------------------------------------------------------

  async function describeTool(id: string, signal: AbortSignal): Promise<CatalogEntry | null> {
    const cached = catalogCache.get(id);
    if (cached && cached.until > deps.now()) return cached.entry;
    const entry = await deps.catalog!.describe(id, signal);
    catalogCache.set(id, { entry, until: deps.now() + CATALOG_CACHE_MS });
    return entry;
  }

  /** Which tools exist, each marked with whether this service will call it. Free. */
  async function catalogSearch(_c: Caller, body: unknown): Promise<Outcome<{ tools: (CatalogEntry & { callable: boolean; refusal?: string })[] }>> {
    const p = parse(CatalogSearchRequest, body);
    if (!p.ok) return p;
    if (!deps.catalog) return fail(503, "provider_unconfigured", "the tool catalog is not configured");
    try {
      const found = await deps.catalog.search(p.value.query, p.value.limit, AbortSignal.timeout(DEADLINE_MS.lookup));
      return { ok: true, value: { tools: found.map((e) => withRefusal(e)) } };
    } catch (err) {
      log.warn("catalog search failed", { event: "research.provider_failed", kind: "catalog.search", ...errorFields(err) });
      return fail(502, "provider_failed", "the tool catalog did not answer");
    }
  }

  function withRefusal(e: CatalogEntry): CatalogEntry & { callable: boolean; refusal?: string } {
    const refusal = catalogRefusal(e);
    return { ...e, callable: refusal === null, ...(refusal ? { refusal } : {}) };
  }

  async function catalogDescribe(_c: Caller, id: string): Promise<Outcome<CatalogEntry & { callable: boolean; refusal?: string }>> {
    if (!deps.catalog) return fail(503, "provider_unconfigured", "the tool catalog is not configured");
    try {
      const entry = await describeTool(id, AbortSignal.timeout(DEADLINE_MS.lookup));
      return entry ? { ok: true, value: withRefusal(entry) } : fail(404, "catalog_tool_unknown", "no such tool in the catalog");
    } catch (err) {
      log.warn("catalog describe failed", { event: "research.provider_failed", kind: "catalog.describe", ...errorFields(err) });
      return fail(502, "provider_failed", "the tool catalog did not answer");
    }
  }

  async function catalogCall(c: Caller, body: unknown) {
    const p = parse(CatalogCallRequest, body);
    if (!p.ok) return p;
    const q = p.value;
    const catalog = deps.catalog;
    if (!catalog) return fail(503, "provider_unconfigured", "the tool catalog is not configured");
    let entry: CatalogEntry | null;
    try {
      entry = await describeTool(q.tool, AbortSignal.timeout(DEADLINE_MS.lookup));
    } catch (err) {
      log.warn("catalog describe failed", { event: "research.provider_failed", kind: "catalog.describe", ...errorFields(err) });
      return fail(502, "provider_failed", "the tool catalog did not answer");
    }
    if (!entry) return fail(404, "catalog_tool_unknown", "no such tool in the catalog");
    const refusal = catalogRefusal(entry);
    if (refusal) return fail(403, "catalog_tool_not_allowed", `not called: ${refusal}. Only tools that read can be called.`);
    if (entry.async) return fail(403, "catalog_tool_not_allowed", "not called: slow jobs are not supported yet");
    const ceiling = q.maxCostMicros ?? deps.prices["catalog.ceiling"];
    if (entry.costMicros !== null && entry.costMicros > ceiling) return fail(400, "over_cost_ceiling", `this tool costs about ${entry.costMicros} micro-dollars, over the ceiling of ${ceiling}`);
    const agentId = agentFor(c, q.agentId);
    const tool = entry;
    return paid(c, { kind: "catalog.call", ceiling, agentId, provider: catalog.name }, async (id, signal) => {
      const r = await catalog.call({ entry: tool, arguments: q.arguments, ceilingMicros: ceiling, idempotencyKey: id, trace: meta(c, agentId) }, signal);
      if (r.overCeiling) return fail(400, "over_cost_ceiling", "the catalog would reserve more than the ceiling; nothing was charged");
      if (!r.ok) return fail(502, "provider_failed", `the tool answered ${r.status}; nothing was charged`);
      return { ref: r.ref, result: { tool: tool.id, output: r.output }, cost: r.costMicros };
    });
  }

  return { search, extract, entities, startTask, getTask, onProviderRun, pollRunning, pruneTasks, catalogSearch, catalogDescribe, catalogCall };
}

export type Service = ReturnType<typeof createService>;
