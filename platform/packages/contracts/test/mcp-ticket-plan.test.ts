import { expect, it } from "vitest";
import {
  MCP_ACCESS_VERSION, MCP_FIXED_INPUT_TOOLS, MCP_READ_CHECK_LIMIT, MCP_TICKET_PLAN_LIMIT, MCP_TICKET_PLAN_MIN,
  McpBudgetRequest, McpDirectorySelection, McpPreparedReads, McpReadBudgetCheck, McpReadBudgetRequest, McpReadNames,
  McpTicketDirectorySelection, McpTicketPlanCheck, McpTicketPlanNames, McpTicketPlanReply, McpTicketPlanRequest,
  McpReadResolutionRequest, McpTicketResolutionRequest, McpResolutionRequest, resolutionBudgetRequest, planMcpReadChecks,
} from "../src/index.js";

const mark = (n: number) => "sha256:" + n.toString(16).padStart(64, "0");
const all = Array.from({ length: 13 }, (_, i) => "notes_get" + i);
const request = { v: 2, nonce: crypto.randomUUID(), org: { id: "org", slug: "acme" }, accessVersion: MCP_ACCESS_VERSION };
const row = (name: string, i: number) => ({
  name, state: "listed", effect: "read", ifReadMatches: mark(i),
  details: { areas: [], output: "untrusted", inputSchema: { type: "object", additionalProperties: false },
    requiredScopes: ["context:read"], principals: ["person"], returnsCredential: false },
});

it("selects exactly two inspection windows without widening any earlier request", () => {
  expect(MCP_TICKET_PLAN_LIMIT).toBe(MCP_FIXED_INPUT_TOOLS);
  expect(MCP_TICKET_PLAN_LIMIT).toBe(MCP_READ_CHECK_LIMIT * 2);
  expect(MCP_TICKET_PLAN_MIN).toBe(MCP_READ_CHECK_LIMIT + 1);
  for (let i = 0; i <= 13; i++) {
    const reads = all.slice(0, i);
    const current = { ...request, reads };
    const previous = { ...current, v: 1 };
    const a = i >= 1 && i <= 6, b = i >= 7 && i <= 12;
    expect(McpReadNames.safeParse(reads).success).toBe(a);
    expect(McpTicketPlanNames.safeParse(reads).success).toBe(b);
    expect(McpReadBudgetRequest.safeParse(current).success).toBe(false);
    expect(McpTicketPlanRequest.safeParse(previous).success).toBe(false);
    expect(McpBudgetRequest.safeParse(previous).success).toBe(a);
    expect(McpBudgetRequest.safeParse(current).success).toBe(b);
    const products = reads.map((_, j) => "app" + j).sort();
    expect(McpDirectorySelection.safeParse(products).success).toBe(a);
    expect(McpTicketDirectorySelection.safeParse(products).success).toBe(a || b);
    if (b) expect(planMcpReadChecks(reads).groups).toHaveLength(2);
  }
  const reads = all.slice(1);
  for (const extra of [{ v: 3 }, { extra: true }, { nonce: "bad" }, { org: { slug: "acme" } },
    { reads: [...reads.slice(1), reads[1]] }, { reads: ["admetos_read", ...reads.slice(1)] }]) {
    expect(McpBudgetRequest.safeParse({ ...request, reads, ...extra }).success).toBe(false);
  }
});

it("binds a single yes or no to every name and rejects over-disclosure", () => {
  const reads = all.slice(0, 12).map(row);
  const full = { readCheck: 4, complete: true, mode: "shared", fits: true, reads };
  for (const mode of ["shared", "per_tool", "no_ticket_limit"]) for (const fits of [false, true]) {
    const plan = { mode, fits };
    const possible = !fits || mode !== "no_ticket_limit";
    expect(McpTicketPlanReply.safeParse({ request: mark(7), plan }).success).toBe(possible);
    expect(McpTicketPlanCheck.safeParse({ ...full, ...plan }).success).toBe(possible);
  }
  const missing = { ...full, complete: false, reads: [{ name: all[0], state: "unavailable" }, ...reads.slice(1)] };
  expect(McpTicketPlanCheck.safeParse({ ...missing, fits: false }).success).toBe(true);
  for (const patch of [missing, { complete: false }, { spent: [] }, { available: 12 },
    { mode: "missing" }, { mode: undefined }, { budget: { mode: "shared", available: 6 } },
    { reads: [reads[1], ...reads.slice(1)] },
    { reads: [{ ...reads[0], ifReadMatches: mark(1) }, ...reads.slice(1)] },
    { reads: reads.slice(0, 6) }, { reads: all.map(row) }, { readCheck: 3 }]) {
    expect(McpTicketPlanCheck.safeParse({ ...full, ...patch }).success).toBe(false);
  }
  expect(McpReadBudgetCheck.safeParse(full).success).toBe(false);
  expect(McpPreparedReads.safeParse(full).success).toBe(false);
  expect(McpTicketPlanReply.safeParse({ request: mark(7), plan: { mode: "shared", fits: true, available: 12 } }).success).toBe(false);
});

it("packs precisely the disjoint pairs of private windows across every ordered width pattern", () => {
  const describe = (widths: number[]) => ({ ...request, targets: widths.map((n, i) => ({
    app: "app" + String(i).padStart(2, "0"), destination: mark(i),
    reads: Array.from({ length: n }, (_, j) => "get" + String(j).padStart(2, "0")),
  })) });
  const counts: number[][] = [];
  for (let size = 7; size <= 12; size++) {
    const byApps = Array<number>(size).fill(0);
    // Split at each subset of the gaps. Independently try both windows
    // for every whole product. Include infeasible orders and oversize apps.
    for (let mask = 0; mask < 1 << (size - 1); mask++) {
      const widths = [1];
      for (let i = 0; i < size - 1; i++) {
        if (mask & (1 << i)) widths.push(1);
        else widths[widths.length - 1]!++;
      }
      function assign(i: number, a: number, b: number): boolean {
        if (a > 6 || b > 6) return false;
        if (i === widths.length) return true;
        return assign(i + 1, a + widths[i]!, b) || assign(i + 1, a, b + widths[i]!);
      }
      const possible = widths.length <= 6 && assign(0, 0, 0);
      const input = describe(widths);
      const parsed = McpResolutionRequest.safeParse(input);
      if (parsed.success !== possible) throw Error("Unexpected admission for " + widths);
      if (McpReadResolutionRequest.safeParse({ ...input, v: 1 }).success) throw Error("Invalid earlier resolution");
      const names = input.targets.flatMap(t => t.reads.map(name => t.app + "_" + name));
      const plan = planMcpReadChecks(names);
      if ((widths.length <= 6 && plan.productListings === widths.length) !== possible) throw Error("Unexpected partition");
      if (parsed.success) {
        const decision = resolutionBudgetRequest(parsed.data);
        if (decision?.v !== 2 || decision.reads.join(",") !== names.join(",")) throw Error("Changed selection");
        byApps[widths.length - 1]!++;
      }
    }
    counts.push(byApps);
  }
  const valid = describe([2, 4, 6]);
  expect(McpTicketResolutionRequest.safeParse(valid).success).toBe(true);
  for (const patch of [{ v: 1 }, { checkBudget: true }, { plan: {} }, { targets: [...valid.targets].reverse() },
    { targets: [valid.targets[2], valid.targets[2]] }, { targets: describe([3, 4, 5]).targets },
    { targets: describe([2, 2, 2]).targets }, { targets: describe([5, 4, 4]).targets }]) {
    expect(McpTicketResolutionRequest.safeParse({ ...valid, ...patch }).success).toBe(false);
  }
  if (process.env.MCP_EVIDENCE === "1") console.log("MCP_PLAN_BINS " + JSON.stringify(counts));
}, 30_000);
