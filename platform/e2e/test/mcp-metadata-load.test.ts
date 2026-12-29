import { expect, it } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
const cohorts = 8, rounds = 8;
const linked = "connections_linear_list_linear_issues";
const services = ["candor", "cards", "collab", "connections", "drive", "messaging", "research"];
type Mode = "separate" | "combined";
type Task = "menu" | "search";
type Pair = { cohort: number; kind: "agent"; task: Task; order: Mode; separate: number; combined: number };

// Both gateways require live visibility for the provider. The baseline
// opens all seven products every time. Its peer has six explicit approvals.
it.skipIf(!bundles)("pairs scoped and disabled metadata reuse across live provider withdrawal", async () => {
  const { stack, actors, close } = await readWorkload(bundles!, cohorts, "reuse");
  const observations: Pair[] = [];
  const issued = { cold: 0, separate: 0, combined: 0 };
  try {
    const hosts = { separate: await stack.resolution("separate"), combined: await stack.resolution("combined") };
    const db = await stack.db("accounts");
    const counts = async () => {
      const rows = await db.prepare(`select target, outcome, json_extract(detail,'$.purpose') purpose, count(*) n
        from auditLog where action='token.exchanged' group by target, outcome, purpose order by target`).all();
      const sums = new Map<string, number>();
      for (const row of rows.results) {
        expect([row.outcome, row.purpose]).toEqual(["success", "list"]);
        expect(services).toContain(row.target);
        sums.set(String(row.target), Number(row.n));
      }
      return services.map(id => sums.get(id) ?? 0);
    };
    let previous = await counts();
    for (let i = 0; i < cohorts; i++) {
      const actor = await actors(i);
      let mode: Mode = "separate", requests = 0;
      const api = createGatewayClient({
        url: MCP_ORIGIN + "/" + actor.slug + "/all", client: { name: "metadata-reuse", version: "1" },
        fetch(input, init) { requests++; return hosts[mode](input, init); },
      });
      async function invoke(task: Task, side: Mode, stage: "cold" | "warm" | "removed") {
        requests = 0;
        mode = side;
        const auth = { token: actor.agent, signal: AbortSignal.timeout(15_000) };
        const start = performance.now();
        const result = task === "menu" ? await api.request({ ...auth, id: 1, method: "tools/list" })
          : await api.search({ ...auth, query: "linear", effect: "read" });
        const elapsed = Math.max(1, Math.round((performance.now() - start) * 1000));
        expect(requests).toBe(1);
        if ("status" in result) {
          expect(result.status).toBe(200);
          expect(result.result?.nextCursor).toBeUndefined();
          const names = (result.result?.tools as Array<{ name: string }>).map(tool => tool.name);
          expect(names).toContain("drive_list_files");
          expect(names.includes(linked)).toBe(stage !== "removed");
        } else {
          expect(result.complete).toBe(true);
          expect(result.hits.some(row => row.name === linked)).toBe(stage !== "removed");
        }
        // Time only the host request. Audit every product's actual grants
        // outside the measured interval, including after the link is gone.
        const totals = await counts();
        for (const [index, app] of services.entries()) {
          const delta = totals[index]! - previous[index]!;
          expect(delta, app).toBe(Number(stage === "cold" || side === "separate" || app === "connections"));
          issued[stage === "cold" ? "cold" : side] += delta;
        }
        previous = totals;
        return { elapsed, output: "status" in result ? result.result : result };
      }
      async function pair(task: Task, swap: boolean, stage: "cold" | "warm" | "removed") {
        const order = swap ? "combined" : "separate";
        const first = await invoke(task, order, stage);
        const second = await invoke(task, swap ? "separate" : "combined", stage);
        expect(first.output).toEqual(second.output);
        if (stage === "warm") observations.push({ cohort: i, kind: "agent", task, order,
          separate: swap ? second.elapsed : first.elapsed, combined: swap ? first.elapsed : second.elapsed });
      }
      await pair("search", i % 2 === 1, "cold");
      for (let round = 0; round < rounds; round++) {
        const swap = (round + i) % 2 === 1;
        for (const task of (swap ? ["search", "menu"] : ["menu", "search"]) as Task[]) {
          await pair(task, (Math.floor(round / 2) + i + Number(task === "search")) % 2 === 1, "warm");
        }
      }
      await actor.withdrawLink!();
      await pair("search", i % 2 === 0, "removed");
      await pair("menu", i % 2 === 1, "removed");
    }
    expect(stack.unexpected).toEqual([]);
    expect(stack.policy.requests).toHaveLength(0);
    const health = await stack.health();
    expect(health.quality.requestRecords).toBe(2 * cohorts * (3 + 2 * rounds));
    for (const row of health.operations) expect(row).toMatchObject({ clientErrors: 0, toolErrors: 0, serverFailures: 0, rpcErrors: 0 });
    console.log("MCP_REUSE_TRIALS " + JSON.stringify({ format: "admetos.metadata-load/v1", cohorts, rounds, issued, observations }));
  } finally { await close(); }
}, 480_000);
