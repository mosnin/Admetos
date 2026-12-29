import { expect, it } from "vitest";
import {
  MCP_INHERIT, MCP_FIXED_INPUT_TOOLS, MCP_READ_CHECK_LIMIT, MCP_READ_GRANT_MAX, MCP_STATELESS_VERSION,
  McpBoundary, McpOAuthTicketApproval, bindMcpAgentReads, formatMcpReadList, mcpAccess, mcpAgentReadIndex,
  mcpBinding, mcpFixedReadInputs, mcpReadBudgetFits, projectMcpReadBudget, type McpProduct,
} from "@admetos/contracts";
import { readBudget, ticketPlanDecision, type ReadLedger } from "../src/mcp-read-budget.js";

const full = process.env.MCP_READ_BUDGET_GRID === "1";
const n = MCP_FIXED_INPUT_TOOLS, cap = MCP_READ_CHECK_LIMIT;
const bits = (mask: number) => mask.toString(2).replaceAll("0", "").length;

/** Slug, registration and canonical name order differ. Include an
 * unapproved sibling between approved reads on each registration. */
async function ledgers() {
  const scopes = ["context:read"] as const;
  const functions = ["show", "list", "other", "first"];
  const products: McpProduct[] = ["notes", "notes-v2", "notes2", "notesd"].map(id => ({
    id, mcp: "https://" + id + ".example.org/mcp", protocolVersion: MCP_STATELESS_VERSION,
    scopes: [...scopes], agentScopes: [...scopes], tools: functions.map(name => ({
      name, effect: "read", output: "untrusted", access: { principals: ["person", "agent"], scopes: [...scopes] },
    })),
  }));
  const apps = await Promise.all(products.map(async p => ({
    app: p.id, binding: await mcpBinding(p), tools: functions.filter(t => t !== "other"), scopes: [...scopes],
  })));
  const names = apps.flatMap(p => p.tools.map(t => p.app + "_" + t)).sort();
  expect(names.length).toBe(n);
  const inputs = (await mcpFixedReadInputs(JSON.stringify(Object.fromEntries(names.map(name => [name, {}]))), names, crypto.randomUUID()))!;
  const text = formatMcpReadList({ principal: "agent", rows: names.map(name => ({ name, scopes: [...scopes] })) });
  const grant = (await bindMcpAgentReads(text, products, inputs, true))!;
  const run = mcpAgentReadIndex(grant);
  const agent = mcpAccess([], MCP_INHERIT, { kind: "agent" }, run);
  for (const p of products) expect((await agent.apply(p, scopes, "agent"))?.tools).toHaveLength(3);
  const boundary = { version: 1, mode: "custom", graph: false, expiresAt: Math.floor(Date.now() / 1000) + 300, apps };
  const approval = McpOAuthTicketApproval.parse({ boundary, tickets: { v: 1, inputs, readListDigest: grant.digest } });
  const oauth = mcpAccess([], MCP_INHERIT, { kind: "oauth", approval });
  const connection = McpBoundary.parse({ ...boundary, fixedReadInputs: inputs, fixedReadListDigest: grant.digest,
    readGrantLimit: n, oncePerTool: true });
  const key = mcpAccess([], connection, { kind: "key", requiresSelection: true });
  return { key, oauth, agent, names };
}

it("matches each ledger to the original approved positions, independently of visibility and request order", async () => {
  const { names, key, oauth, agent } = await ledgers();
  const authorities = [key, oauth, agent];
  for (const a of authorities) expect(names.map(a.fixedReadPosition)).toEqual(Array.from(names.keys()));
  const subsets = [];
  for (let set = 0; set < 1 << n; set++) {
    if (bits(set) > cap || (!full && set > 65 && set % 127 !== 0 && set !== 2730)) continue;
    const indices = names.map((_, i) => i).filter(i => set & (1 << i)).reverse();
    subsets.push({ set, indices, visible: indices.map(i => names[i]!) });
  }
  const histogram = Array.from({ length: n + 1 }, () =>
    Array.from({ length: cap + 1 }, () => Array<number>(cap + 1).fill(0)));
  let masks = 0, evaluations = 0, fits = 0;
  for (let mask = 0; mask < 1 << n; mask++) {
    if (!full && mask % 257 !== 0 && mask !== 4095 && mask !== 1365) continue;
    masks++;
    const used = names.map((_, i) => i).filter(i => mask & (1 << i));
    const ledgers: ReadLedger[] = [
      { kind: "key", usage: { mask, used: used.length } },
      { kind: "oauth", slots: JSON.stringify(used.slice().reverse()) },
      { kind: "agent", mask },
    ];
    for (const { set, indices, visible } of subsets) {
      const masked = mask & set;
      const expected = indices.filter(i => masked & (1 << i)).map(i => names[i]!);
      const bucket = histogram[used.length]![visible.length]!;
      bucket[expected.length] = bucket[expected.length]! + 1;
      for (let j = 0; j < 3; j++) {
        const result = readBudget(authorities[j]!, visible, ledgers[j]);
        if (result.mode !== "per_tool" || result.spent.length !== expected.length ||
            result.spent.some((name, i) => name !== expected[i])) throw Error("Shifted ticket");
        const enough = mcpReadBudgetFits(result, visible.length);
        if (enough !== !!(set && !masked)) throw Error("Incorrect fit");
        fits += Number(enough);
        evaluations++;
      }
    }
  }
  const shared = { ...key, perToolKey: undefined, readGrantLimit: MCP_READ_GRANT_MAX };
  let clipped = 0, sharedFits = 0;
  for (let left = 0; left <= MCP_READ_GRANT_MAX; left += full ? 1 : left < 7 ? 1 : 3331) {
    for (let width = 0; width <= cap; width++) {
      const budget = readBudget(shared, names.slice(0, width), {
        kind: "key", usage: { mask: null, used: MCP_READ_GRANT_MAX - left },
      });
      for (let listed = 0; listed <= width; listed++) {
        const result = projectMcpReadBudget(budget, names.slice(0, listed));
        if (result.mode !== "shared" || result.available !== Math.min(listed, left)) throw Error("Unexpected disclosure");
        const enough = mcpReadBudgetFits(result, listed);
        if (enough !== !!(listed && listed <= left)) throw Error("Wrong shared fit");
        sharedFits += Number(enough);
        clipped++;
      }
    }
  }
  // Exercise every nested subset and sublisting on the public-width side.
  let chains = 0;
  for (let mask = 0; mask < 1 << cap; mask++) {
    const select = (set: number) => names.slice(0, cap).filter((_, i) => set & (1 << i));
    const a = readBudget(agent, select((1 << cap) - 1), { kind: "agent", mask });
    for (let parent = 0; parent < 1 << cap; parent++) {
      const b = projectMcpReadBudget(a, select(parent));
      for (let q = parent; ; q = (q - 1) & parent) {
        const c = projectMcpReadBudget(b, select(q).reverse());
        if (c.mode !== "per_tool" || c.spent.join() !== select(q & mask).reverse().join()) throw Error("Non-nested projection");
        chains++;
        if (!q) break;
      }
    }
  }
  if (full) console.log("MCP_READ_BUDGET " + JSON.stringify({
    masks, evaluations, fits, histogram, subsets: subsets.length, clipped, sharedFits, chains,
  }));
}, 180_000);

it("never reports an unknown, malformed or unbound counter as fresh", async () => {
  const { names, key, oauth, agent } = await ledgers();
  const invalid = (access: typeof key, ...ledgers: (ReadLedger | undefined)[]) => {
    for (const ledger of ledgers) expect(() => readBudget(access, [names[0]!], ledger)).toThrow();
  };
  invalid(key, undefined, { kind: "key" }, { kind: "agent", mask: 0 },
    ...[[-1, 1], [1, 2], [1, 0], [1, 1.5], [4096, 1], [null, 1], [0, -1]].map(([mask, used]) =>
      ({ kind: "key" as const, usage: { mask: mask ?? null, used: used! } })));
  invalid(oauth, undefined, { kind: "oauth" }, ...["[0,0]", "[null]", "{}", "null", "[12]", "[1.1]", "[-1]"]
    .map(slots => ({ kind: "oauth" as const, slots })));
  invalid(agent, undefined, { kind: "agent" }, ...[-1, 1.5, 4096, NaN, Infinity].map(mask => ({ kind: "agent" as const, mask })));
  expect(() => readBudget(agent, ["notes_other"], { kind: "agent", mask: 0 })).toThrow();
  expect(() => readBudget(key, names, { kind: "key", usage: { mask: 0, used: 0 } })).toThrow();
});

it("checks a complete selection against one ledger and returns only its decision", async () => {
  const grid = process.env.MCP_PLAN_TICKET_GRID === "1";
  const { names, key, oauth, agent } = await ledgers();
  const authorities = [key, oauth, agent];
  const sets = [];
  for (let set = 0; set < 1 << n; set++) {
    const width = bits(set);
    if (width <= cap || (!grid && set % 91 !== 0 && set !== 4095)) continue;
    sets.push({ set, width, visible: names.filter((_, i) => set & (1 << i)).reverse() });
  }
  const counts = Array.from({ length: n - cap }, () => Array.from({ length: n + 1 }, () => [0, 0]));
  let comparisons = 0;
  for (let mask = 0; mask < 1 << n; mask++) {
    if (!grid && mask % 257 && mask !== 4095 && mask !== 1 && mask !== 2048) continue;
    const used = names.map((_, i) => i).filter(i => mask & (1 << i));
    const samples: ReadLedger[] = [
      { kind: "key", usage: { mask, used: used.length } },
      { kind: "oauth", slots: JSON.stringify(used.slice().reverse()) },
      { kind: "agent", mask },
    ];
    for (const { visible, width, set } of sets) {
      const open = !(mask & set);
      const row = counts[width - cap - 1]![used.length]!;
      row[+open] = row[+open]! + 1;
      for (const [i, a] of authorities.entries()) {
        const decision = ticketPlanDecision(a, visible, width, samples[i]);
        if (decision.mode !== "per_tool" || decision.fits !== open || Object.keys(decision).length !== 2) {
          throw Error("Unexpected plan decision");
        }
        comparisons++;
      }
    }
  }
  const shared = { ...key, perToolKey: undefined, readGrantLimit: MCP_READ_GRANT_MAX };
  const pooled = [];
  for (let width = cap + 1; width <= n; width++) {
    let count = 0, accepted = 0;
    for (let remaining = 0; remaining <= MCP_READ_GRANT_MAX; remaining++) {
      if (!grid && remaining > n + 1 && remaining !== MCP_READ_GRANT_MAX) continue;
      const usage = { mask: null, used: MCP_READ_GRANT_MAX - remaining };
      for (let listed = 0; listed <= width; listed++) {
        const decision = ticketPlanDecision(shared, names.slice(0, listed), width, { kind:"key", usage });
        if (decision.mode !== "shared" || decision.fits !== (listed === width && remaining >= width) ||
            Object.keys(decision).length !== 2) throw Error("Shared selection leaked a count or misreported availability");
        count++;
        accepted += Number(decision.fits);
      }
    }
    pooled.push([width, count, accepted]);
  }
  const fresh: ReadLedger = { kind:"key", usage:{ mask:0, used:0 } };
  expect(ticketPlanDecision(key, names.slice(1), 12, fresh)).toEqual({ mode:"per_tool", fits:false });
  expect(ticketPlanDecision({ ...shared, readGrantLimit:undefined }, names, 12)).toEqual({ mode:"no_ticket_limit", fits:false });
  for (const width of [6, 7, 11.5, 13, NaN]) expect(() => ticketPlanDecision(key, names, width, fresh)).toThrow();
  expect(() => ticketPlanDecision(key, names, 12)).toThrow();
  expect(() => ticketPlanDecision(key, names, 12, {kind:"key", usage:{ mask:3, used:1 }})).toThrow();
  expect(() => ticketPlanDecision(key, [...names.slice(1), names[1]!], 12, fresh)).toThrow();
  expect(comparisons).toBeGreaterThan(0);
  if (grid) console.log("MCP_TICKET_GRID " + JSON.stringify({ counts, comparisons, pooled }));
}, 360_000);
