import { describe, expect, it } from "vitest";
import { AppManifest, RESEARCH_PRICES, ResearchReceipt, ResearchTask, manifestProblems } from "@admetos/contracts";
import { memoryLimiter } from "@admetos/sdk/ratelimit";
import { readFileSync } from "node:fs";
import { DEFAULT_RESEARCH_LIMITS } from "../src/limits.js";
import { TOOLS } from "../src/mcp.js";
import { completeFakeRun } from "../src/providers.js";
import { drainOutbox } from "../src/outbox.js";
import { signStandardWebhook } from "../src/webhook.js";
import { AGENT, ORG_A, ORG_B, WEBHOOK_SECRET, harness } from "./harness.js";

const ask = { objective: "Who leads Parallel Web Systems?", queries: ["parallel web systems ceo"] };

describe("search, extract and entities", () => {
  it("answers with citations and a receipt, holding the price first and capturing it", async () => {
    const h = harness();
    const r = await h.call("POST", "/v1/search", "scalar", { ...ask, agentId: AGENT });
    expect(r.status).toBe(200);
    expect(r.body.result.results[0]).toMatchObject({ url: expect.stringMatching(/^https:\/\//), excerpts: [expect.any(String)] });
    expect(ResearchReceipt.parse(r.body.receipt)).toMatchObject({ kind: "search", provider: "fake", costMicros: RESEARCH_PRICES["search.advanced"] });
    const [hold] = [...h.meter.holds.values()];
    expect(hold).toMatchObject({ org: ORG_A, micros: 5000, captured: 5000, meter: "research.search.advanced", agentId: AGENT, description: "research.search.advanced for scalar" });
    // The receipt is kept without the content.
    const [row] = h.rows("SELECT * FROM receipts");
    expect(row).toMatchObject({ org_id: ORG_A, app: "scalar", agent_id: AGENT, cost_micros: 5000 });
    expect(JSON.stringify(row)).not.toContain("parallel web systems ceo");
    expect(() => h.raw.prepare("DELETE FROM receipts").run()).toThrow(/append-only/);
  });

  it("charges the fast price for a fast search, per URL for extract, and per call for entities", async () => {
    const h = harness();
    expect((await h.call("POST", "/v1/search", "scalar", { ...ask, mode: "fast" })).body.receipt.costMicros).toBe(1000);
    const ex = await h.call("POST", "/v1/extract", "scalar", { urls: ["https://example.com/a", "https://example.com/b"], objective: "pricing" });
    expect(ex.status).toBe(200);
    expect(ex.body.receipt.costMicros).toBe(2000);
    const en = await h.call("POST", "/v1/entities", "scalar", { entityType: "companies", objective: "payments startups in Berlin" });
    expect(en.body.result.entities.length).toBeGreaterThan(0);
    expect(en.body.receipt.costMicros).toBe(5000);
  });

  it("hands the wallet's refusal back unchanged and calls no provider", async () => {
    const h = harness({ balance: 100 });
    const r = await h.call("POST", "/v1/search", "scalar", ask);
    expect(r.status).toBe(402);
    expect(r.body).toMatchObject({ error: "insufficient_funds", x402Version: 1 });
    h.meter.budgetRefusals.add(ORG_B);
    const b = await h.call("POST", "/v1/search", "globex", ask);
    expect(b.status).toBe(403);
    expect(b.body.error).toBe("budget_exceeded");
    expect(h.provider.calls).toEqual([]);
    expect(h.rows("SELECT * FROM receipts")).toHaveLength(0);
  });

  it("refuses a call over the caller's ceiling before holding anything", async () => {
    const h = harness();
    const r = await h.call("POST", "/v1/search", "scalar", { ...ask, maxCostMicros: 4999 });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe("over_cost_ceiling");
    expect(h.meter.holds.size).toBe(0);
  });

  it("releases the hold when the provider fails", async () => {
    const h = harness();
    h.provider.search = async () => {
      throw new Error("down");
    };
    const r = await h.call("POST", "/v1/search", "scalar", ask);
    expect(r.status).toBe(502);
    expect(r.body.message).toMatch(/nothing was charged/);
    expect([...h.meter.holds.values()][0]!.captured).toBe(0);
    expect(h.meter.balance(ORG_A)).toBe(10_000_000);
  });

  it("refuses extract URLs that name a private place, without calling the provider", async () => {
    const h = harness();
    for (const url of ["http://127.0.0.1/admin", "http://10.0.0.8/", "http://[::1]/", "http://localhost/", "https://printer.local/", "https://user:pw@example.com/", "https://example.com:8443/", "ftp://example.com/x", "http://169.254.169.254/latest/meta-data"]) {
      const r = await h.call("POST", "/v1/extract", "scalar", { urls: [url] });
      expect(r.status, url).toBe(400);
      expect(r.body.error, url).toBe("url_not_allowed");
    }
    expect(h.provider.calls).toEqual([]);
  });

  it("answers 503 when no provider or no wallet is configured, and never fakes it", async () => {
    expect((await harness({ noProvider: true }).call("POST", "/v1/search", "scalar", ask)).body.error).toBe("provider_unconfigured");
    expect((await harness({ noMeter: true }).call("POST", "/v1/search", "scalar", ask)).status).toBe(503);
  });
});

describe("who may ask", () => {
  it("needs a token and the right scope", async () => {
    const h = harness();
    expect((await h.call("POST", "/v1/search", null, ask)).status).toBe(401);
    expect((await h.call("POST", "/v1/search", "forged", ask)).status).toBe(401);
    expect((await h.call("POST", "/v1/search", "none", ask)).status).toBe(403);
    expect((await h.call("POST", "/v1/tasks", "person", { input: "q" })).status).toBe(403);
    expect((await h.call("POST", "/v1/catalog/call", "operate", { tool: "apollo.people-match" })).status).toBe(403);
  });

  it("bills an agent token's own agent, a product's named agent, and never an agent a person names", async () => {
    const h = harness();
    await h.call("POST", "/v1/search", "agent", { ...ask, agentId: "agt_somebodyelse1" });
    await h.call("POST", "/v1/search", "person", { ...ask, agentId: AGENT });
    const holds = [...h.meter.holds.values()];
    expect(holds[0]!.agentId).toBe(AGENT);
    expect(holds[1]!.agentId).toBeNull();
  });

  it("limits a caller and a workspace, per minute", async () => {
    const h = harness({ limits: { ...DEFAULT_RESEARCH_LIMITS, defaults: { ...DEFAULT_RESEARCH_LIMITS.defaults, lookup: { principal: 2, org: 3 } } } });
    expect((await h.call("POST", "/v1/search", "scalar", ask)).status).toBe(200);
    expect((await h.call("POST", "/v1/search", "scalar", ask)).status).toBe(200);
    const third = await h.call("POST", "/v1/search", "scalar", ask);
    expect(third.status).toBe(429);
    expect(third.headers.get("retry-after")).toBeTruthy();
    expect((await h.call("POST", "/v1/search", "operate", ask)).status).toBe(200);
    expect((await h.call("POST", "/v1/search", "agent", ask)).status).toBe(429);
    // Another workspace is unaffected.
    expect((await h.call("POST", "/v1/search", "globex", ask)).status).toBe(200);
  });

  it("refuses unauthenticated callers closed when the limiter is down", async () => {
    const h = harness({ limiter: { take: async () => Promise.reject(new Error("down")) } });
    expect((await h.call("POST", "/v1/search", null, ask)).status).toBe(503);
    // An authenticated call goes on: its caps guard throughput, not access.
    expect((await h.call("POST", "/v1/search", "scalar", ask)).status).toBe(200);
  });
});

describe("asynchronous tasks", () => {
  async function started(h: ReturnType<typeof harness>, processor = "pro") {
    const r = await h.call("POST", "/v1/tasks", "scalar", { input: "Who are Acme's competitors?", processor, agentId: AGENT, outputSchema: { type: "object", properties: { competitors: { type: "array" } } } });
    expect(r.status).toBe(201);
    const task = ResearchTask.parse(r.body);
    const ref = h.rows("SELECT provider_ref FROM tasks WHERE id = ?", task.id)[0].provider_ref as string;
    return { task, ref };
  }

  async function webhook(h: ReturnType<typeof harness>, ref: string, opts: { secret?: string; skew?: number } = {}) {
    const body = JSON.stringify({ type: "task_run.status", timestamp: "2026-12-08T12:00:00Z", data: { run_id: ref, status: "completed" } });
    const ts = Math.floor(h.state.clock / 1000) + (opts.skew ?? 0);
    const sig = await signStandardWebhook(opts.secret ?? WEBHOOK_SECRET, "msg_1", ts, body);
    return h.call("POST", "/v1/webhooks/parallel", null, body, { "webhook-id": "msg_1", "webhook-timestamp": String(ts), "webhook-signature": `v1,bogus ${sig}` });
  }

  it("holds the processor's price at start, captures it on completion and queues one event", async () => {
    const h = harness();
    const { task, ref } = await started(h);
    expect(task.state).toBe("running");
    expect(h.provider.calls).toContain("processor:pro");
    const [hold] = [...h.meter.holds.values()];
    expect(hold).toMatchObject({ micros: RESEARCH_PRICES["task.pro"], captured: null, meter: "research.task.pro" });

    completeFakeRun(h.provider, ref, { state: "completed", output: { competitors: ["Globex"] }, basis: [{ field: "competitors", citations: [{ url: "https://example.org/globex", excerpts: ["Globex competes with Acme"] }], reasoning: "named in the source", confidence: "high" }] });
    expect((await webhook(h, ref)).body).toMatchObject({ ok: true, finished: true });
    // A redelivered webhook finishes nothing twice.
    expect((await webhook(h, ref)).body).toMatchObject({ ok: true, finished: false });
    expect(hold!.captured).toBe(RESEARCH_PRICES["task.pro"]);

    const read = await h.call("GET", `/v1/tasks/${task.id}`, "agent");
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ state: "completed", output: { competitors: ["Globex"] }, basis: [{ field: "competitors", confidence: "high" }] });
    expect(read.body.receipt.costMicros).toBe(RESEARCH_PRICES["task.pro"]);

    const out = h.rows("SELECT * FROM outbox");
    expect(out).toHaveLength(1);
    const env = JSON.parse(out[0].envelope);
    expect(env).toMatchObject({ type: "com.admetos.research.task.completed", source: "adm://research", subject: task.id, orgid: ORG_A, actortype: "system", actorid: "research" });
    expect(env.data).toEqual({ taskId: task.id, app: "scalar", agentId: AGENT, processor: "pro", state: "completed", receiptId: read.body.receipt.id, costMicros: RESEARCH_PRICES["task.pro"] });
    expect(JSON.stringify(env)).not.toContain("Globex");

    const published: unknown[] = [];
    expect(await drainOutbox(h.d1, { publish: async (_o, e) => void published.push(...e) }, h.state.clock)).toBe(1);
    expect(await drainOutbox(h.d1, { publish: async (_o, e) => void published.push(...e) }, h.state.clock)).toBe(0);
    expect(published).toHaveLength(1);
  });

  it("releases everything when a run fails, and says so", async () => {
    const h = harness();
    const { task, ref } = await started(h, "lite");
    completeFakeRun(h.provider, ref, { state: "failed", error: "processing_error" });
    h.state.clock += 3 * 60_000;
    expect(await h.service.pollRunning()).toBe(1);
    expect([...h.meter.holds.values()][0]!.captured).toBe(0);
    const read = await h.call("GET", `/v1/tasks/${task.id}`, "scalar");
    expect(read.body).toMatchObject({ state: "failed", error: "processing_error" });
    expect(JSON.parse(h.rows("SELECT envelope FROM outbox")[0].envelope).type).toBe("com.admetos.research.task.failed");
  });

  it("refuses an unsigned, mis-signed or stale webhook", async () => {
    const h = harness();
    const { ref } = await started(h);
    completeFakeRun(h.provider, ref, { state: "completed", output: "x", basis: [] });
    expect((await webhook(h, ref, { secret: `whsec_${btoa("another-secret-another-secret!!")}` })).status).toBe(401);
    expect((await webhook(h, ref, { skew: -301 })).status).toBe(401);
    expect((await h.call("POST", "/v1/webhooks/parallel", null, "{}")).status).toBe(401);
    expect(h.rows("SELECT state FROM tasks")[0].state).toBe("running");
  });

  it("keeps another workspace's task out of reach", async () => {
    const h = harness();
    const { task } = await started(h);
    expect((await h.call("GET", `/v1/tasks/${task.id}`, "globex")).status).toBe(404);
    expect((await h.call("GET", "/v1/tasks/rtk_nope", "scalar")).status).toBe(404);
  });

  it("clears outputs after seven days and keeps the receipts", async () => {
    const h = harness();
    const { task, ref } = await started(h);
    completeFakeRun(h.provider, ref, { state: "completed", output: "answer", basis: [] });
    await h.call("GET", `/v1/tasks/${task.id}`, "scalar");
    h.state.clock += 8 * 24 * 3600 * 1000;
    expect(await h.service.pruneTasks()).toBe(1);
    const read = await h.call("GET", `/v1/tasks/${task.id}`, "scalar");
    expect(read.body.output).toBeUndefined();
    expect(h.rows("SELECT * FROM receipts")).toHaveLength(2);
  });
});

describe("the tool catalog", () => {
  it("lists tools with whether each can be called, for free", async () => {
    const h = harness();
    const r = await h.call("GET", "/v1/catalog/search?q=publish%20backlinks", "scalar");
    expect(r.status).toBe(200);
    const byId = Object.fromEntries(r.body.tools.map((t: { id: string }) => [t.id, t]));
    expect(byId["treg.web.backlinks.summary"].callable).toBe(true);
    expect(byId["instagram.post-publish"]).toMatchObject({ callable: false, refusal: expect.stringMatching(/act on an account/) });
    expect(h.meter.holds.size).toBe(0);
  });

  it("calls a read tool with a ceiling, an idempotency key and tags, and charges what it cost", async () => {
    const h = harness();
    const r = await h.call("POST", "/v1/catalog/call", "scalar", { tool: "treg.web.backlinks.summary", arguments: { target: "acme.com" }, agentId: AGENT });
    expect(r.status).toBe(200);
    expect(r.body.result).toEqual({ tool: "treg.web.backlinks.summary", output: { tool: "treg.web.backlinks.summary", args: { target: "acme.com" } } });
    expect(r.body.receipt).toMatchObject({ kind: "catalog.call", costMicros: 2000 });
    const [sent] = h.catalog.calls;
    expect(sent).toMatchObject({ ceilingMicros: RESEARCH_PRICES["catalog.ceiling"], idempotencyKey: r.body.receipt.id, meta: { org: ORG_A, app: "scalar", agentId: AGENT } });
    expect([...h.meter.holds.values()][0]).toMatchObject({ micros: RESEARCH_PRICES["catalog.ceiling"], captured: 2000, meter: "research.catalog.call" });
  });

  it("refuses tools that act on an account, slow jobs, unknown ids and anything over the ceiling, before paying", async () => {
    const h = harness();
    for (const tool of ["instagram.post-publish", "meta-ads.campaign-delete", "video.render-slow"]) {
      const r = await h.call("POST", "/v1/catalog/call", "scalar", { tool });
      expect(r.status, tool).toBe(403);
      expect(r.body.error, tool).toBe("catalog_tool_not_allowed");
    }
    expect((await h.call("POST", "/v1/catalog/call", "scalar", { tool: "no.such-tool" })).status).toBe(404);
    expect((await h.call("POST", "/v1/catalog/call", "scalar", { tool: "../orgs/x" })).status).toBe(400);
    expect((await h.call("POST", "/v1/catalog/call", "scalar", { tool: "apollo.people-match", maxCostMicros: 20_000 })).body.error).toBe("over_cost_ceiling");
    expect(h.catalog.calls).toHaveLength(0);
    expect(h.meter.holds.size).toBe(0);
  });
});

describe("MCP", () => {
  const rpc = (h: ReturnType<typeof harness>, tok: string, method: string, params?: unknown) => h.call("POST", "/mcp", tok, { jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });

  it("lists only the tools the token's scopes reach, each naming its scope", async () => {
    const h = harness();
    expect((await rpc(h, "scalar", "initialize", { protocolVersion: "2025-06-18" })).body.result.serverInfo.name).toBe("admetos-research");
    const all = (await rpc(h, "scalar", "tools/list")).body.result.tools;
    expect(all.map((t: { name: string }) => t.name)).toContain("catalog_call");
    const agent = (await rpc(h, "agent", "tools/list")).body.result.tools;
    expect(agent.map((t: { name: string }) => t.name)).not.toContain("catalog_call");
    expect(agent.find((t: { name: string }) => t.name === "search_web")._meta).toEqual({ "com.admetos/scopes": ["research:read"] });
  });

  it("runs a tool and returns structured content; refuses one the token cannot reach", async () => {
    const h = harness();
    const missing = await rpc(h, "agent", "tools/call", { name: "search_web", arguments: ask });
    expect(missing.body.result).toMatchObject({ isError: true, structuredContent: { error: "invalid_request" } });
    const r = await rpc(h, "agent", "tools/call", { name: "search_web", arguments: { ...ask, maxCostMicros: 50_000 } });
    expect(r.body.result.isError).toBeUndefined();
    expect(r.body.result.structuredContent.receipt.kind).toBe("search");
    const refused = await rpc(h, "agent", "tools/call", { name: "catalog_call", arguments: { tool: "apollo.people-match" } });
    expect(refused.body.result).toMatchObject({ isError: true, structuredContent: { error: "forbidden" } });
    const broke = await rpc(h, "scalar", "tools/call", { name: "search_web", arguments: { objective: "x" } });
    expect(broke.body.result).toMatchObject({ isError: true, structuredContent: { error: "invalid_request" } });
    expect((await h.call("POST", "/mcp", "scalar", { jsonrpc: "2.0", method: "notifications/initialized" })).status).toBe(202);
  });

  it("distinguishes free reads from paid external calls in its manifest and wire schema", () => {
    const manifest = AppManifest.parse(JSON.parse(readFileSync(new URL("../admetos-app.json", import.meta.url), "utf8")));
    expect(manifestProblems(manifest)).toEqual([]);
    const declared = manifest.mcp!.tools!.map((t) => t.name).sort();
    expect(declared).toEqual(TOOLS.map((t) => t.name).sort());
    for (const t of manifest.mcp!.tools!) {
      const tool = TOOLS.find(x => x.name === t.name)!;
      expect(t.output).toBe("untrusted");
      expect(t.effect).toBe(tool.paid ? "external" : "read");
      if (tool.paid) {
        expect(tool.inputSchema.required).toContain("maxCostMicros");
        expect(t.areas).toContain("billing");
        expect(t.facts).toContainEqual({ name: "maxCostMicros", argument: "maxCostMicros", type: "amount" });
      }
    }
    // Agents through the gateway get research, never the catalog, by default (ADR 0033, decision 3).
    expect(manifest.auth.agents?.scopes).toEqual(["research:read", "research:run"]);
  });
});
