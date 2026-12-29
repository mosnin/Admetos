import { expect, it } from "vitest";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
const cohorts = 6, warmup = 2, samples = 8;
const kinds = ["key", "oauth", "agent"] as const;
type Kind = typeof kinds[number];
type Mode = "separate" | "combined";
type Pair = { cohort: number; kind: Kind; size: number; order: Mode; separate: number; combined: number };

it.skipIf(!bundles)("checks current budgets across two gateway replicas sharing actual disposable D1 ledgers", async () => {
  const { stack, budgetActors, close } = await readWorkload(bundles!, cohorts, "resolution");
  const observations: Pair[] = [];
  try {
    const send = { separate: await stack.resolution("separate"), combined: await stack.resolution("combined") };
    const names = ["drive_list_files", "candor_evidence_list"];
    for (let i = 0; i < cohorts; i++) {
      const actors = await budgetActors(i);
      for (let k = 0; k < kinds.length; k++) {
        const kind = kinds[(i + k) % kinds.length]!;
        let side: Mode = "combined";
        let sent = 0;
        const api = createGatewayClient({
          url: actors.url, client: { name: "budget-load", version: "1" },
          ...(kind === "oauth" && { proofs: actors.proofs }),
          fetch: (url, init) => { sent++; return send[side](url, init); },
        });
        async function observe(size: number, mode: Mode) {
          side = mode;
          sent = 0;
          const input = { token: actors[kind], signal: AbortSignal.timeout(15_000), names: names.slice(0, size) };
          const start = performance.now();
          const result = await api.checkReadBudget(input);
          const elapsed = Math.max(1, Math.round(1000 * (performance.now() - start)));
          expect(sent).toBe(1);
          expect(result).toMatchObject({ fits: true, complete: true, budget: { mode: "per_tool", spent: [] } });
          expect(result.prepared?.reads.map(r => r.name)).toEqual(input.names);
          return { result, elapsed };
        }
        for (let j = 0; j < warmup + samples; j++) {
          // Rotate size every two rounds and dispatch order every round.
          // Each size occurs equally often first and second under each mode.
          for (const size of (i + k + Math.floor(j / 2)) % 2 ? [2, 1] : [1, 2]) {
            const order = (i + kinds.indexOf(kind) + j + size) % 2 ? "separate" : "combined";
            const first = await observe(size, order);
            const second = await observe(size, order === "separate" ? "combined" : "separate");
            expect(first.result).toEqual(second.result);
            if (j >= warmup) observations.push({ cohort: i, kind, size, order,
              separate: (order === "separate" ? first : second).elapsed,
              combined: (order === "combined" ? first : second).elapsed });
          }
        }
      }
    }
    const runs = 2 * (warmup + samples) * cohorts * kinds.length;
    expect(stack.unexpected).toEqual([]);
    expect(stack.policy.requests).toHaveLength(0);
    const health = await stack.health();
    expect(health.operations.find(o => o.operation === "admetos_search")).toMatchObject({
      requests: 2 * runs, serverFailures: 0, clientErrors: 0, rpcErrors: 0, toolErrors: 0,
    });
    const db = await stack.db("accounts");
    const purposes = await db.prepare(`select json_extract(detail,'$.purpose') p,count(*) n from auditLog
      where action='token.exchanged' group by p order by p`).all();
    expect(purposes.results).toEqual([{ p: "list", n: 3 * runs }]);
    const spent = await db.prepare(`select (select count(*) from mcpOAuthTicketUse)
      + (select count(*) from mcpAgentReadUse) + (select sum(readGrantsUsed) from mcpAccessKey) as n`).first("n");
    expect(spent).toBe(0);
    console.log("MCP_BUDGET_TRIALS " + JSON.stringify({ format: "admetos.budget-load/v1", cohorts, warmup, samples, observations }));
  } finally { await close(); }
}, 300_000);
