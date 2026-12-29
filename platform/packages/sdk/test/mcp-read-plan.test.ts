import { expect, it } from "vitest";
import { createReadPlanScope } from "../src/mcp-read-plan.js";
import {
  mcpReadBudgetFits, projectMcpReadBudget, ACCEPT_CREDENTIAL_META, UNTRUSTED_OUTPUT_META, mcpReadGroupDigest, mcpReadGroupLabel,
  type McpReadBudget, type McpReadGroupRequest, type McpReadGroupOutcome, type McpReadGroup,
} from "@admetos/contracts";
import { createGatewayClient, type GatewayReadReview, type GatewayReadRun } from "../src/mcp-client.js";

declare const process: { env: Record<string, string | undefined> };
const auth = () => ({ token: "original", signal: AbortSignal.timeout(10000) });
const label = { app: "source", tool: "list", since: "2026-12-25T12:00:00.000Z" };
const makeNames = (n: number, apps = 1) => Array.from({ length: n }, (_, i) => "product-" + i % apps + "_report." + i);
const guard = (i: number) => "sha256:" + i.toString(16).padStart(64, "0");
type Behavior = "ok" | "throw" | "refuse" | "tickets" | "partial" | "repeat";
async function fixture(n = 15, apps = 1, respond: (call: number, a: McpReadGroupRequest) => Promise<Behavior> = async () => "ok",
  budget?: Extract<McpReadBudget["mode"], "shared" | "per_tool">, wide = false) {
  const names = makeNames(n, apps);
  const list = ["admetos.read-list/v1 person", ...names.map(name => name + " drive:read")].join("\n");
  const sends: McpReadGroupRequest[] = [];
  let busy = 0, peak = 0, open = 0, max = 0, checks = 0;
  const api = createGatewayClient({
    url: "https://mcp.example.org/team", client: { name: "reader", version: "1" }, acceptCredentials: true,
    fetch: async (_, init) => {
      expect(new Headers(init?.headers).get("authorization")).toBe("Bearer original");
      const { id, params } = JSON.parse(String(init!.body));
      expect(params._meta[ACCEPT_CREDENTIAL_META]).toBe(false);
      const reply = (structuredContent: unknown, _meta = {}, isError = false) => Response.json({ jsonrpc: "2.0", id,
        result: { resultType: "complete", content: [], structuredContent, _meta, isError } });
      if (params.name === "admetos_search") {
        checks++;
        const reads = (wide ? params.arguments.ticketReads : params.arguments.reads).map((name: string) => ({
          name, state: "listed", effect: "read", ifReadMatches: guard(names.indexOf(name)),
          details: { areas: [], output: "untrusted", requiredScopes: ["drive:read"], principals: ["person"],
            returnsCredential: false, inputSchema: { type: "object", properties: { id: {} }, required: ["id"], additionalProperties: false } },
        }));
        if (wide) {
          expect(params.arguments).toEqual({ ticketReads: [...names].sort() });
          return reply({ readCheck: 4, complete: true, fits: true, mode: budget, reads });
        }
        if (budget) {
          expect(params.arguments).toEqual({ reads: params.arguments.reads, includeReadBudget: true });
          return reply({ readCheck: 3, complete: true, fits: true, reads,
            budget: budget === "per_tool" ? { mode: budget, spent: [] } : { mode: budget, available: reads.length } });
        }
        return reply({ readCheck: 2, complete: true, reads });
      }
      expect(params.name).toBe("admetos_read_group");
      const args = params.arguments as McpReadGroupRequest;
      const index = sends.push(args) - 1;
      peak = Math.max(peak, ++busy);
      max = Math.max(max, open += args.reads.length);
      try {
        const behavior = await respond(index, args);
        if (behavior === "throw") throw Error("never include credential or network details");
        const base = { readGroup: 1, request: await mcpReadGroupDigest(args) };
        if (behavior === "refuse" || behavior === "tickets") {
          return reply({ ...base, complete: false, status: "refused", reason: behavior === "tickets" ? behavior : "policy" }, {}, true);
        }
        const outcomes = args.reads.map(({ name }, i): McpReadGroupOutcome => {
          const receipt = "pdr_" + (behavior === "repeat" && !i ? 0 : 3 * index + i);
          const [app, tool] = name.split("_");
          return behavior === "partial" && !i ? { name, receipt, state: "unconfirmed" }
            : { name, receipt, state: "success", text: ["example"], untrustedOutput: { ...label, app: app!, tool: tool! } };
        });
        const complete = behavior !== "partial";
        return reply({ ...base, status: "returned", complete, outcomes }, { [UNTRUSTED_OUTPUT_META]: mcpReadGroupLabel(outcomes) }, !complete);
      } finally { busy--; open -= args.reads.length; }
    },
  });
  const report = await (wide ? api.prepareTicketPlan : budget ? api.prepareTicketList : api.prepareReadList)({ ...auth(), principal: "person", list });
  const reads = names.map((name, id) => ({ name, arguments: { id: { row: [id] } } })).reverse();
  return { api, sends, report, reads, names, counts: () => ({ busy, peak, open, max, checks }) };
}

it("shows all exact arguments and original indices locally and executes only the original frozen snapshot", async () => {
  const { api, report, reads, sends, names, counts } = await fixture(64, 12);
  const input = { report, reads, untrustedInput: { ...label }, limits: { maxMixedGroups: 12, maxParallelGroups: 3, maxInFlightReads: 8 } };
  const plan = api.reviewReadPlan(input);
  expect(sends).toHaveLength(0);
  expect(plan).toMatchObject({ version: 1, requests: 22, peakGroups: 3, peakReads: 8, untrustedInput: label });
  expect(plan.reads).toMatchObject(reads);
  expect(plan.groups.flatMap(g => g.reads).sort((a,b) => a-b)).toEqual(reads.map((_, i) => i));
  for (const [g, group] of plan.groups.entries()) {
    expect(plan.waves[group.wave]!.groups).toContain(g);
    for (const index of group.reads) expect(plan.reads[index]).toMatchObject({ group: g, requiredScopes: ["drive:read"], output: "untrusted" });
  }
  expect(JSON.stringify(plan)).not.toMatch(/original|sha256:|ifReadMatches/);
  expect(() => { plan.reads[1]!.arguments.id = 13; }).toThrow(TypeError);
  expect(() => { plan.waves.pop(); }).toThrow(TypeError);
  reads[1]!.arguments.id.row[0] = -1;
  input.untrustedInput.app = "changed";
  input.limits.maxParallelGroups = 1;
  reads.pop();
  const result = await api.runReadPlan({ ...auth(), plan });
  expect(result).toMatchObject({ status: "complete", complete: true, requestsStarted: 22, readsStarted: 64,
    wavesStarted: plan.waves.length, successes: 64 });
  expect(counts()).toMatchObject({ open: 0, busy: 0, checks: 11 });
  expect(counts().peak).toBeLessThanOrEqual(3);
  expect(counts().max).toBeLessThanOrEqual(8);
  expect(sends).toHaveLength(22);
  for (const args of sends) {
    expect(args.untrustedInput).toEqual(label);
    for (const r of args.reads) {
      const index = names.indexOf(r.name);
      expect(r).toEqual({ name: r.name, arguments: { id: { row: [index] } }, ifReadMatches: guard(index) });
    }
  }
  expect(result.reads.map(r => r.name)).toEqual(names.reverse());
  for (const [index, r] of result.reads.entries()) {
    expect(r.state).toBe("success");
    const g = result.groups[r.group]!;
    if (g.status !== "returned") throw Error("Expected a result");
    const offset = plan.groups[r.group]!.reads.indexOf(index);
    expect(g.outcomes[offset]).toMatchObject({ name: r.name, receipt: r.receipt, untrustedOutput: { since: label.since } });
  }
  expect(() => result.reads.splice(0)).toThrow(TypeError);
});

it("requires the same inspecting client, a complete original report and one original preview, even during a pending wave", async () => {
  const { api, report, reads, sends } = await fixture();
  const other = await fixture();
  for (const copy of [other.report, structuredClone(report), { ...report }, new Proxy(report, {}), Object.create(report)]) {
    expect(() => api.reviewReadPlan({ report: copy, reads })).toThrow(TypeError);
  }
  const plan = api.reviewReadPlan({ report, reads });
  expect(plan.peakGroups).toBe(1);
  for (const copy of [other.api.reviewReadPlan({ report: other.report, reads }), structuredClone(plan), { ...plan },
    new Proxy(plan, {}), Object.create(plan)]) await expect(api.runReadPlan({ ...auth(), plan: copy })).rejects.toThrow(TypeError);
  for (const bad of [{ token: "" }, { signal: {} }, { token: "wrong token" }, { reads: [] }, { untrustedInput: label }]) {
    await expect(api.runReadPlan({ ...auth(), plan, ...bad } as GatewayReadRun)).rejects.toThrow(TypeError);
  }
  expect(sends).toHaveLength(0);
  const first = api.runReadPlan({ ...auth(), plan });
  await expect(api.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
  expect((await first).complete).toBe(true);
  await expect(api.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
  expect(sends).toHaveLength(5);
});

it("enforces same-app by default, ceilings, exact membership, supported inputs and strict JSON before any group", async () => {
  const { api, report, reads, sends } = await fixture(6, 3);
  const original = { report, reads };
  const plan = api.reviewReadPlan(original);
  expect(plan).toMatchObject({ requests: 3, mixedGroups: 0, productListings: 3 });
  expect(api.reviewReadPlan({ ...original, requests: 2, limits: { maxMixedGroups: 2 } })).toMatchObject({
    requests: 2, productListings: 4, mixedGroups: 2,
  });
  let invoked = 0;
  const getter = { get extra() { invoked++; return 1; } };
  const hidden = Object.defineProperty({}, "hidden", { value: 1 });
  const symbol = { [Symbol("key")]: 1 };
  const cycle: unknown[] = [];
  cycle.push(cycle);
  let deep: unknown = null, large: unknown = 0;
  for (let i = 0; i < 48; i++) { deep = [deep]; large = [large, large]; }
  const invalid = [getter, hidden, symbol, new Date(), { toJSON() { invoked++; } }, new Array(5), cycle, deep, large,
    [undefined], Number.NaN, Infinity, 0n, () => 2, "é".repeat(32768), new Map(), Symbol("invalid"), -0];
  for (const value of [
    { requests: 2 }, { requests: 4 }, { requests: "3" }, { unrelated: false }, { token: "should-never-pass" },
    { untrustedInput: { ...label, extra: true } }, { reads: [] }, { reads: reads.slice(1) }, { reads: [reads[0], reads[0]] },
    { reads: [...reads, { ...reads[0], name: "other_get" }] }, { reads: [...reads.slice(1), { name: reads[0]!.name }] },
    { reads: [reads[0], { ...reads[3], extra: 1 }] }, { reads: [reads[0], { ...reads[3], arguments: { id: 1, extra: 1 } }] },
    ...[symbol, getter, hidden, { maxReads: 5 }, { maxInFlightReads: 1 }, { maxParallelGroups: 4 }, { maxMixedGroups: -1 },
      { maxRequests: 2 }, { maxProductListings: 2 }, { extra: 0 }].map(limits => ({ limits })),
    ...invalid.map(id => ({ reads: [...reads.slice(1), { ...reads[0], arguments: { id } }] })),
  ]) expect(() => api.reviewReadPlan({ ...original, ...value } as GatewayReadReview)).toThrow(TypeError);
  expect({ sends, invoked }).toEqual({ sends: [], invoked: 0 });
});

it("requires an explicit choice or cap before trading more requests for fewer waves", async () => {
  const { api, report, reads, sends } = await fixture(12);
  const limits = { maxParallelGroups: 2, maxInFlightReads: 4 };
  const base = { report, reads, limits };
  const plan = api.reviewReadPlan({ ...base, priority: "waves" });
  expect(plan).toMatchObject({ requests: 6, productListings: 6, waveCount: 3, peakGroups: 2, peakReads: 4 });
  expect(api.reviewReadPlan(base)).toMatchObject({ requests: 4, productListings: 4, waveCount: 4, peakGroups: 1, peakReads: 3 });
  expect(api.reviewReadPlan({ ...base, limits: { ...limits, maxWaves: 3 } })).toEqual(plan);
  expect(api.reviewReadPlan({ ...base, requests: 6 })).toEqual(plan);
  expect(() => api.reviewReadPlan({ ...base, limits: { ...limits, maxWaves: 3, maxRequests: 5 } })).toThrow(TypeError);
  expect(() => api.reviewReadPlan({ ...base, priority: "unknown" as never })).toThrow(TypeError);
  expect(sends).toHaveLength(0);
  expect(await api.runReadPlan({ ...auth(), plan })).toMatchObject({ status: "complete", successes: 12, requestsStarted: 6, wavesStarted: 3 });
});

it("settles every started sibling, preserves partial receipts and stops at the barrier", async () => {
  for (const behavior of ["throw", "partial", "refuse"] as const) {
    const { api, report, reads, sends } = await fixture(18, 1, async i => i === 2 ? behavior : "ok");
    const plan = api.reviewReadPlan({ report, reads, limits: { maxParallelGroups: 2 } });
    const result = await api.runReadPlan({ ...auth(), plan });
    expect(result).toMatchObject({ status: "stopped", complete: false, requestsStarted: 4, readsStarted: 12, wavesStarted: 2,
      successes: behavior === "partial" ? 11 : 9 });
    expect(sends).toHaveLength(4);
    expect(result.groups.slice(-2)).toEqual([{ status: "not_started" }, { status: "not_started" }]);
    expect(result.reads.filter(r => r.state === "not_started")).toHaveLength(6);
    expect(result.reads.filter(r => r.receipt)).toHaveLength(behavior === "partial" ? 12 : 9);
    expect(JSON.stringify(result)).not.toContain("never include");
    expect(result.groups.filter(g => g.status === (behavior === "throw" ? "unconfirmed" : behavior === "partial" ? "returned" : "refused")))
      .toHaveLength(behavior === "partial" ? 4 : 1);
    await expect(api.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
  }
});

it("withholds results from both groups on cross-group receipt reuse", async () => {
  const { api, report, reads, sends } = await fixture(15, 1, async i => i === 2 ? "repeat" : "ok");
  const result = await api.runReadPlan({ ...auth(), plan: api.reviewReadPlan({ report, reads }) });
  expect(result).toMatchObject({ status: "stopped", complete: false, successes: 3, requestsStarted: 3 });
  expect(result.groups.map(g => g.status)).toEqual(["receipt_conflict", "returned", "receipt_conflict", "not_started", "not_started"]);
  expect(result.reads.filter(r => r.state === "receipt_conflict")).toHaveLength(6);
  expect(result.reads.filter(r => r.receipt)).toHaveLength(3);
  expect(sends).toHaveLength(3);
});

it("spends a cancelled preview once and never assumes a cancelled request did nothing", async () => {
  const control = new AbortController();
  const { api, report, reads, sends } = await fixture(15, 1, async () => { control.abort(); return "throw"; });
  for (const before of [true, false]) {
    const plan = api.reviewReadPlan({ report, reads });
    const result = await api.runReadPlan({ ...auth(), plan, signal: before ? AbortSignal.abort() : control.signal });
    expect(result).toMatchObject({ status: "cancelled", complete: false, requestsStarted: before ? 0 : 1,
      readsStarted: before ? 0 : 3, wavesStarted: before ? 0 : 1, successes: 0 });
    expect(result.groups[0]!.status).toBe(before ? "not_started" : "unconfirmed");
    await expect(api.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
  }
  expect(sends).toHaveLength(1);
});

// Exercise the actual one-use runner after the wire validator. Enumerate
// all input histories and quotient only by previously *observed* stop
// prefixes. Unstarted groups cannot affect the result. Run each distinct
// prefix twice with opposite completion orders inside the barrier.
it.runIf(process.env.MCP_RUN_AUDIT === "1")("settles all seven response classes, cancellation points and barrier orders", async () => {
  const { report, reads } = await fixture();
  const owner = createReadPlanScope();
  owner.remember(report);
  const options = { report, reads, limits: { maxParallelGroups: 2 } };
  const example = owner.reviewReadPlan(options);
  expect(example.waves.map(w => w.groups)).toEqual([[0], [1, 2], [3, 4]]);
  const first = new Map(example.groups.map((g, i) => [reads[g.reads[0]!]!.name, i]));
  const hash = async (s: string) => [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)))]
    .map(v => v.toString(16).padStart(2, "0")).join("");
  const blocks: string[] = [], rows: string[] = [];
  let histories = 0, prefixes = 0, completed = 0, cancelled = 0, started = 0;
  const cache = new Map<string, { started: number; status: string; row: string }>();
  async function simulate(actions: string, interrupt: number, reverse: boolean) {
    const plan = owner.reviewReadPlan(options);
    const control = new AbortController();
    if (!interrupt) control.abort();
    let arrivals = 0, active = 0, wave = -1;
    const settled: number[] = [];
    const result = await owner.run({ ...auth(), plan, signal: control.signal }, async ({ reads }): Promise<McpReadGroup> => {
      const i = first.get(reads[0]!.name)!;
      const action = actions[i];
      const w = plan.groups[i]!.wave;
      if (w !== wave && active) throw Error("Crossed a pending barrier");
      wave = w;
      active++;
      arrivals++;
      if (interrupt === w + 1) control.abort();
      if (reverse === (i % 2 === 1)) await Promise.resolve();
      settled.push(i);
      active--;
      if (action === "2") throw Error("unconfirmed");
      const base = { readGroup: 1 as const, request: guard(i) };
      if (action === "1") return { ...base, complete: false, status: "refused", reason: "policy" };
      const missing = { "3": "omitted", "4": "tool_error", "5": "unconfirmed" }[action!] as
        "omitted" | "tool_error" | "unconfirmed" | undefined;
      const outcomes = reads.map(({ name }, j): McpReadGroupOutcome => {
        const receipt = !j && action === "6" ? "shared" : String(3 * i + j);
        if (!j && missing) return { name, receipt, state: missing };
        return { name, receipt, state: "success", text: ["value"] };
      });
      return { ...base, complete: !missing, status: "returned", outcomes };
    });
    const order = reverse ? [0, 2, 1, 4, 3] : [0, 1, 2, 3, 4];
    expect(settled).toEqual(order.slice(0, arrivals));
    expect(result.requestsStarted).toBe(arrivals);
    expect(result.readsStarted).toBe(3 * arrivals);
    expect(active).toBe(0);
    const row = [result.status, Number(result.complete), result.wavesStarted, arrivals, result.successes,
      ...result.groups.map(g => g.status), ...plan.groups.flatMap(g => g.reads.map(j => {
        const entry = result.reads[j]!;
        return entry.state + "/" + (entry.receipt ?? "-");
      }))].join(",");
    return { row, started: arrivals, status: result.status };
  }
  for (let i = 0; i < 7 ** 5; i++) for (let cancel = 0; cancel <= 4; cancel++) {
    const script = i.toString(7).padStart(5, "0");
    const key = (n: number) => cancel + "," + script.slice(0, n);
    let record = cache.get(key(0)) ?? cache.get(key(1)) ?? cache.get(key(3)) ?? cache.get(key(5));
    if (!record) {
      record = await simulate(script, cancel, false);
      expect(await simulate(script, cancel, true)).toEqual(record);
      cache.set(key(record.started), record);
    }
    rows.push(script + "," + cancel + "," + record.row + "\n");
    if (rows.length === 5 * 7 ** 3) blocks.push(await hash(rows.splice(0).join("")));
    started += record.started;
    histories++;
    if (record.status === "complete") completed++;
    if (record.status === "cancelled") cancelled++;
  }
  prefixes = cache.size;
  expect(histories).toBe(84035);
  expect(completed).toBe(12);
  expect(rows).toHaveLength(0);
  const digest = await hash(blocks.join(""));
  console.log("MCP_READ_RUNS " + JSON.stringify({ histories, prefixes, completed, cancelled, started, digest }));
}, 120_000);

it.each(["shared", "per_tool"] as const)("binds every group to whole-group issuance with %s tickets", async mode => {
  const size = mode === "shared" ? 6 : 12;
  const { api, report, reads, sends, counts } = await fixture(size, size, undefined, mode);
  const limits = { maxMixedGroups: 4, maxParallelGroups: 2, maxInFlightReads: 6 };
  const plan = api.reviewReadPlan({ report, reads, limits });
  expect(plan).toMatchObject({ ticketMode: mode, requireAllTickets: true, requests: size / 3, peakGroups: 2 });
  expect(JSON.stringify(plan)).not.toMatch(/original|sha256:|ifReadMatches/);
  expect(counts().checks).toBe(size / 6);
  expect(sends).toHaveLength(0);
  expect(() => { delete plan.requireAllTickets; }).toThrow(TypeError);
  expect(() => api.reviewReadPlan({ report, reads, limits, requireAllTickets: false as never })).toThrow(TypeError);
  expect(() => api.reviewReadPlan({ report: { ...report }, reads, limits })).toThrow(TypeError);
  const run = await api.runReadPlan({ ...auth(), plan });
  expect(run).toMatchObject({ status: "complete", requestsStarted: size / 3, successes: size, wavesStarted: size / 6 });
  expect(sends.map(g => g.requireAllTickets)).toEqual(Array(size / 3).fill(true));
  expect(sends.flatMap(g => g.reads).map(r => r.name).sort()).toEqual(reads.map(r => r.name).sort());
  expect(new Set(run.reads.map(r => r.receipt)).size).toBe(size);
  await expect(api.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
});

it("settles siblings and never downgrades, replays or starts another wave after a ticket refusal", async () => {
  const { api, report, reads, sends } = await fixture(12, 1, async i => i ? "ok" : "tickets", "per_tool");
  const plan = api.reviewReadPlan({ report, reads, requireAllTickets: true, limits: { maxParallelGroups: 2 } });
  const result = await api.runReadPlan({ ...auth(), plan });
  expect(result).toMatchObject({ status: "stopped", requestsStarted: 2, successes: 3, wavesStarted: 1 });
  expect(result.groups).toMatchObject([
    { status: "refused", reason: "tickets" }, { status: "returned" }, { status: "not_started" }, { status: "not_started" },
  ]);
  expect(sends.map(g => g.requireAllTickets)).toEqual([true, true]);
  const ordinary = await fixture(6);
  const input = { report: ordinary.report, reads: ordinary.reads };
  expect(() => ordinary.api.reviewReadPlan({ ...input, requireAllTickets: true })).toThrow(TypeError);
  expect(ordinary.api.reviewReadPlan(input)).not.toHaveProperty("requireAllTickets");
  expect(ordinary.sends).toHaveLength(0);
});

// Enumerate every spent set including non-prefixes and each distinct
// shared balance observable at this width. The proof reader separately
// reconstructs every stop point and the ambiguity of saturated counts.
it.runIf(process.env.MCP_RUN_AUDIT === "1")("never adds saturated shared observations or ignores a spent slot", async () => {
  const trials = [];
  let cases = 0;
  for (let width = 2; width <= 12; width++) {
    const names = Array.from({ length: width }, (_, i) => "reports_read" + String(i).padStart(2, "0"));
    const list = ["admetos.read-list/v1 person", ...names.map(n => n + " drive:read").reverse()].join("\n");
    const signal = AbortSignal.timeout(90_000);
    let current: McpReadBudget, queries: string[][] = [];
    const api = createGatewayClient({ url: "https://mcp.example.org/team", client: { name: "review", version: "1" },
      fetch: async (_, init) => {
        const { id, params } = JSON.parse(String(init?.body));
        if (params.name !== "admetos_search" || params.arguments.includeReadBudget !== true) throw Error("Expected budget check");
        const selected = params.arguments.reads as string[];
        queries.push(selected);
        const budget = projectMcpReadBudget(current, selected);
        const reads = selected.map(name => ({
          name, state: "listed", effect: "read", ifReadMatches: guard(names.indexOf(name)),
          details: { areas: [], output: "untrusted", requiredScopes: ["drive:read"], principals: ["person"],
            returnsCredential: false, inputSchema: { type: "object", additionalProperties: false } },
        }));
        const structuredContent = { readCheck: 3, complete: true, fits: mcpReadBudgetFits(budget, selected.length), budget, reads };
        return Response.json({ jsonrpc: "2.0", id, result: { content: [], resultType: "complete", structuredContent } });
      } });
    async function check(value: McpReadBudget, expected: string) {
      cases++;
      current = value;
      queries = [];
      const result = await api.prepareTicketList({ signal, token: "fixture", list, principal: "person" });
      const code = result.complete ? result.ticketMode === "shared" ? "s" : "p"
        : result.ticketIssue === "insufficient" ? "i" : result.ticketIssue === "shared_split" ? "x"
        : result.ticketIssue === "spent" ? String(result.checkedGroups) : "?";
      const examined = queries.flat();
      if (code !== expected || queries.length !== result.checkedGroups || result.checkedGroups !== (code === "p" ? Math.ceil(width / 6) :
          code === "2" ? 2 : 1) || examined.join() !== names.slice(0, queries.length * 6).join() ||
          (!result.complete && ("prepared" in result || JSON.stringify(result).includes("sha256:")))) {
        throw Error("Unexpected decision or inspection at case " + cases);
      }
      return code;
    }
    let personal = "", shared = "";
    for (let mask = 0; mask < 2 ** width; mask++) {
      const spent = names.filter((_, i) => (mask & (1 << i)) !== 0);
      personal += await check({ mode: "per_tool", spent }, !mask ? "p" : (mask & 63) ? "1" : "2");
    }
    for (const available of [...Array.from({ length: width + 2 }, (_, i) => i), 10_000]) {
      shared += await check({ mode: "shared", available }, available < Math.min(width, 6) ? "i" : width > 6 ? "x" : "s");
    }
    trials.push({ width, personal, shared });
  }
  console.log("MCP_PLAN_BUDGETS " + JSON.stringify({ cases, trials }));
}, 180_000);

it.each(["shared", "per_tool"] as const)("uses one exact review for %s ticket plans and retains no prepared fragments", async mode => {
  const limits = { maxMixedGroups: 4, maxParallelGroups: 2, maxInFlightReads: 6 };
  for (let size = 7; size <= 12; size++) {
    const { api, report, reads, sends, counts } = await fixture(size, size, undefined, mode, true);
    expect(report).toMatchObject({ readCheck: 4, complete: true, checkedGroups: 1, requireAllTickets: true, ticketMode: mode,
      plan: { requests: 1, rateUnits: 2, productListings: size } });
    expect(counts().checks).toBe(1);
    expect(JSON.stringify(report)).not.toMatch(/sha256:|prepared|original|ifReadMatches/);
    expect(() => api.reviewReadPlan({ report: { ...report }, reads, limits })).toThrow(TypeError);
    expect(() => api.reviewReadPlan({ report, reads: reads.slice(1), limits })).toThrow(TypeError);
    expect(() => api.reviewReadPlan({ report, reads: [...reads.slice(1), reads[1]!], limits })).toThrow(TypeError);
    expect(() => api.reviewReadPlan({ report, reads: [...reads.slice(1), { name: "other_list" }], limits })).toThrow(TypeError);
    const plan = api.reviewReadPlan({ report, reads, limits });
    const run = await api.runReadPlan({ ...auth(), plan });
    const calls = Math.ceil(size / 3);
    expect(run).toMatchObject({ status: "complete", successes: size, requestsStarted: calls });
    expect(sends.map(g => g.requireAllTickets)).toEqual(Array(calls).fill(true));
    expect(sends.flatMap(g => g.reads).map(r => r.name).sort()).toEqual(reads.map(r => r.name).sort());
    await expect(api.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
  }
});

it("stops a ticket plan on a deficient budget, stale scope, repeated guard or wrong wire version", async () => {
  const names = makeNames(12, 3).sort();
  const list = ["admetos.read-list/v1 person", ...names.map(name => name + " drive:read")].join("\n");
  const reads = names.map((name, i) => ({
    name, state: "listed", effect: "read", ifReadMatches: guard(i),
    details: { areas: [], output: "untrusted", requiredScopes: ["drive:read"], principals: ["person"],
      returnsCredential: false, inputSchema: { type: "object", properties: {}, additionalProperties: false } },
  }));
  const original = { readCheck: 4, complete: true, fits: true, mode: "shared", reads };
  let reply: object = original, calls = 0;
  const api = createGatewayClient({
    url: "https://mcp.example.org/team", client: { name: "reader", version: "1" },
    fetch: async (_, init) => {
      calls++;
      const { id, params } = JSON.parse(String(init!.body));
      expect(params.arguments).toEqual({ ticketReads: names });
      return Response.json({ jsonrpc:"2.0", id, result:{ resultType:"complete", content:[], structuredContent:reply } });
    },
  });
  const check = () => api.prepareTicketPlan({ ...auth(), principal:"person", list });
  for (const selected of [names.slice(0, 6), [...names, "notes_list"], [...names.slice(1), names[1]!]]) {
    await expect(api.checkTicketPlan({ ...auth(), names:selected })).rejects.toThrow(TypeError);
  }
  await expect(api.prepareTicketPlan({ ...auth(), principal:"agent", list })).rejects.toThrow(TypeError);
  expect(calls).toBe(0);
  for (const [ticketIssue, patch] of [
    ["unavailable", { fits:false }],
    ["unmetered", { mode:"no_ticket_limit", fits:false }],
    ["checks", { reads:[{ ...reads[0], details:{ ...reads[0]!.details, requiredScopes:["context:read"] } }, ...reads.slice(1)] }],
    ["checks", { reads:[{ ...reads[0], details:{ ...reads[0]!.details, principals:["agent"] } }, ...reads.slice(1)] }],
    ["checks", { complete:false, fits:false, reads:[{ name:names[0], state:"unavailable" }, ...reads.slice(1)] }],
  ] as const) {
    reply = { ...original, ...patch };
    const report = await check();
    expect(report).toMatchObject({ complete:false, ticketIssue, checkedGroups:1 });
    expect(() => api.reviewReadPlan({ report, reads:names.map(name => ({ name })) })).toThrow(TypeError);
  }
  for (const patch of [
    { readCheck:3 }, { readCheck:5 }, { available:12 }, { mode:"no_ticket_limit" }, { reads: reads.slice(1) },
    { reads:reads.slice().reverse() }, { reads:[{ ...reads[0], ifReadMatches:guard(1) }, ...reads.slice(1)] },
  ]) {
    reply = { ...original, ...patch };
    const before = calls;
    await expect(check()).rejects.toThrow(/Unconfirmed read check/);
    expect(calls).toBe(before + 1);
  }
});
