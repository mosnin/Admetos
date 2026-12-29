import { expect, it } from "vitest";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
const cohorts = 8, warmup = 1, samples = 6;
const kinds = ["key", "oauth", "agent"] as const;
const tasks = ["cold-7", "cold-12", "reusable-7", "reusable-12"] as const;
type Mode = "separate" | "combined";
type Pair = { cohort: number; kind: typeof kinds[number]; task: typeof tasks[number];
  order: Mode; separate: number; combined: number };

/** Identical per-name approvals on both paths. Never time an early
 * refusal against a successful check or use a clock to assert safety. */
it.skipIf(!bundles)("compares two exact checks with one whole-plan decision across independent workspace ledgers", async () => {
  const { stack, planActors, close } = await readWorkload(bundles!, cohorts, "plans");
  const observations: Pair[] = [];
  try {
    const cold = await stack.resolution("separate");
    const reusable = await stack.resolution("combined");
    for (let i = 0; i < cohorts; i++) {
      const actors = await planActors(i);
      for (let k = 0; k < kinds.length; k++) {
        const kind = kinds[(i + k) % kinds.length]!;
        const principal = kind === "agent" ? "agent" : "person";
        let fetch = cold, sent = 0;
        const api = createGatewayClient({
          url: actors.url, client: { name: "plan-load", version: "1" },
          fetch: (input, init) => { sent++; return fetch(input, init); },
          ...(kind === "oauth" && { proofs: actors.proofs }),
        });
        async function check(mode: Mode, width: number) {
          sent = 0;
          const args = { token: actors[kind], principal: principal as "agent" | "person",
            signal: AbortSignal.timeout(15_000), list: actors.select(width, principal) };
          const start = performance.now();
          const report = await (mode === "combined" ? api.prepareTicketPlan(args) : api.prepareTicketList(args));
          const elapsed = Math.max(1, Math.round(1000 * (performance.now() - start)));
          expect(sent).toBe(mode === "combined" ? 1 : 2);
          expect(report).toMatchObject({ complete: true, ticketMode: "per_tool", checkedGroups: sent,
            requireAllTickets: true, plan: { productListings: 2 } });
          expect(report.reads).toHaveLength(width);
          expect(report.reads.every(r => r.state === "matches")).toBe(true);
          return { elapsed, names: report.reads.map(r => r.name) };
        }
        for (let j = 0; j < warmup + samples; j++) {
          // Balance the first path for each task in each cohort. Rotate
          // the task starting position independently of the request order.
          for (let p = 0; p < tasks.length; p++) {
            const index = (p + i + k + Math.floor(j / 2)) % tasks.length;
            const task = tasks[index]!;
            fetch = index < 2 ? cold : reusable;
            const width = index % 2 ? 12 : 7;
            const order = (i + kinds.indexOf(kind) + j + index) % 2 ? "combined" : "separate";
            const first = await check(order, width);
            const second = await check(order === "combined" ? "separate" : "combined", width);
            expect(first.names).toEqual(second.names);
            if (j >= warmup) observations.push({ cohort: i, kind, task, order,
              separate: (order === "separate" ? first : second).elapsed,
              combined: (order === "combined" ? first : second).elapsed });
          }
        }
      }
    }
    expect(stack.unexpected).toEqual([]);
    expect(stack.policy.requests).toHaveLength(0);
    const runs = cohorts * kinds.length * tasks.length * (warmup + samples);
    expect((await stack.health()).operations.find(o => o.operation === "admetos_search")).toMatchObject({
      requests: 3 * runs, serverFailures: 0, clientErrors: 0, rpcErrors: 0, toolErrors: 0,
    });
    const db = await stack.db("accounts");
    const totals = await db.prepare(`select json_extract(detail,'$.purpose') p,count(*) n from auditLog
      where action='token.exchanged' group by p order by p`).all();
    expect(totals.results).toHaveLength(1);
    expect(totals.results[0]?.p).toBe("list");
    expect(Number(totals.results[0]?.n)).toBeGreaterThanOrEqual(runs * 2);
    const spent = await db.prepare(`select (select count(*) from mcpOAuthTicketUse)
      + (select count(*) from mcpAgentReadUse) + (select sum(readGrantsUsed) from mcpAccessKey) as n`).first("n");
    expect(spent).toBe(0);
    console.log("MCP_PLAN_TRIALS " + JSON.stringify({ format: "admetos.plan-load/v1", cohorts, warmup, samples, observations }));
  } finally { await close(); }
}, 600_000);
