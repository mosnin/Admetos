import { expect, it } from "vitest";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { planFixture, readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
const cohorts = 12, burst = 8;
const kinds = ["key", "oauth", "agent"] as const;
type Kind = typeof kinds[number];
type Mode = "separate" | "combined";
type Cost = { grants: number[]; times: number[] };
type Pair = { cohort: number; kind: Kind; size: number; order: Mode; separate: Cost; combined: Cost };

/** First use of one credential on each isolate. Every check authorizes
 * independently. The issuer audit counts actual listing grants before
 * and after each burst, including grants the gateway never used. */
it.skipIf(!bundles)("measures eight concurrent ticket inspections on each cold credential", async () => {
  const { stack, planActors, close } = await readWorkload(bundles!, cohorts, "bursts");
  const observations: Pair[] = [];
  try {
    const hosts = {
      separate: await stack.resolution("separate"),
      combined: await stack.resolution("combined"),
    };
    const db = await stack.db("accounts");
    const read = async () => {
      const rows = await db.prepare(`select target, outcome, json_extract(detail,'$.purpose') purpose, count(*) n
        from auditLog where action='token.exchanged' group by target, outcome, purpose order by target`).all();
      for (const row of rows.results) {
        expect(["candor", "drive"]).toContain(row.target);
        expect([row.outcome, row.purpose]).toEqual(["success", "list"]);
      }
      const data = Object.fromEntries(rows.results.map(row => [String(row.target), Number(row.n)]));
      return [data.candor ?? 0, data.drive ?? 0] as const;
    };
    const all = Object.keys(planFixture().inputs);
    for (let i = 0; i < cohorts; i++) {
      const actors = await planActors(i);
      const size = i % 2 ? 12 : 6;
      const names = size === 12 ? all : all.slice(1, 7);
      for (let j = 0; j < kinds.length; j++) {
        const kind = kinds[(i + j) % kinds.length]!;
        const order = (Math.floor(i / 2) + kinds.indexOf(kind)) % 2 ? "combined" : "separate";
        async function profile(mode: Mode): Promise<Cost> {
          let requests = 0;
          const api = createGatewayClient({
            url: actors.url, client: { name: "inspections", version: "1" },
            fetch(input, init) { requests++; return hosts[mode](input, init); },
            ...(kind === "oauth" && { proofs: actors.proofs }),
          });
          async function inspect() {
            const args = { token: actors[kind], signal: AbortSignal.timeout(15_000), names };
            const begin = performance.now();
            const check = await (size === 12 ? api.checkTicketPlan(args) : api.checkReadBudget(args));
            const duration = Math.max(1, Math.round(1000 * (performance.now() - begin)));
            expect(check).toMatchObject({ complete: true, fits: true, readCheck: size === 12 ? 4 : 3 });
            expect(check.reads.map(r => r.name)).toEqual(names);
            return { duration, reads: check.reads };
          }
          const before = await read();
          const results = await Promise.all(Array.from({ length: burst }, inspect));
          const after = await read();
          const warm = await inspect();
          for (const result of results) expect(result.reads).toEqual(warm.reads);
          expect(await read()).toEqual(after);
          expect(requests).toBe(burst + 1);
          const grants = after.map((n, j) => n - before[j]!);
          for (const count of grants) {
            expect(count).toBeGreaterThan(0);
            expect(count).toBeLessThanOrEqual(burst);
          }
          return { grants, times: results.map(r => r.duration) };
        }
        const first = await profile(order);
        const second = await profile(order === "combined" ? "separate" : "combined");
        observations.push({ kind, cohort: i, size, order,
          separate: order === "separate" ? first : second, combined: order === "combined" ? first : second });
      }
    }
    expect(stack.unexpected).toEqual([]);
    expect(stack.policy.requests).toHaveLength(0);
    const spent = await db.prepare(`select (select count(*) from mcpOAuthTicketUse)
      + (select count(*) from mcpAgentReadUse) + (select sum(readGrantsUsed) from mcpAccessKey) as n`).first("n");
    expect(spent).toBe(0);
    expect((await stack.health()).operations.find(op => op.operation === "admetos_search")).toMatchObject({
      requests: 2 * observations.length * (burst + 1), serverFailures: 0, clientErrors: 0, rpcErrors: 0, toolErrors: 0,
    });
    console.log("MCP_BURST_TRIALS " + JSON.stringify({ format: "admetos.burst-load/v2", cohorts, burst, observations }));
  } finally { await close(); }
}, 600_000);
