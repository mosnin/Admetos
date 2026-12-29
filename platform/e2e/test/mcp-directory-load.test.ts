import { expect, it } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
const cohorts = 16, samples = 14;
const tasks = ["search", "describe", "selection"] as const;
type Task = typeof tasks[number] | "cold";
type Mode = "json" | "compact";
type Pair = { cohort: number; task: Task; order: Mode; json: number; compact: number };

// One issuer and ledger, both gateway isolates using ordinary batched
// discovery with credential-scoped metadata. Only the requested directory
// representation differs. The first search is cold for this credential.
it.skipIf(!bundles)("pairs private directory encodings for complete and selected discovery", async () => {
  const { stack, actors, close } = await readWorkload(bundles!, cohorts, "directory");
  const observations: Pair[] = [];
  try {
    const hosts = { json: await stack.resolution("separate"), compact: await stack.resolution("combined") };
    const db = await stack.db("accounts");
    const grants = async () => {
      const rows = await db.prepare(`select target, outcome, json_extract(detail,'$.purpose') purpose, count(*) n
        from auditLog where action='token.exchanged' group by target, outcome, purpose order by target`).all();
      for (const row of rows.results) expect([row.outcome, row.purpose]).toEqual(["success", "list"]);
      return Object.fromEntries(rows.results.map(row => [String(row.target), Number(row.n)]));
    };
    const names = ["connections_linear_list_linear_issues", "candor_evidence_list", "drive_list_files"];
    for (let i = 0; i < cohorts; i++) {
      const cohort = await actors(i);
      let mode: Mode = "json", calls = 0;
      const api = createGatewayClient({
        url: MCP_ORIGIN + "/" + cohort.slug, client: { name: "directory", version: "1" },
        fetch(input, init) { calls++; return hosts[mode](input, init); },
      });
      async function trial(task: Task, side: Mode) {
        mode = side;
        calls = 0;
        const auth = { token: cohort.agent, signal: AbortSignal.timeout(15_000) };
        const start = performance.now();
        const value = task === "describe"
          ? await api.request({ ...auth, id: 1, method: "tools/call",
            params: { name: "admetos_describe", arguments: { name: names[0] } } })
          : task === "selection" ? await api.prepareReads({ ...auth, names })
          : await api.search({ ...auth, query: "list files", effect: "read" });
        const us = Math.max(1, Math.round(1000 * (performance.now() - start)));
        expect(calls).toBe(1);
        if ("status" in value) {
          expect(value).toMatchObject({ status: 200, result: { structuredContent: { name: names[0], app: "connections" } } });
          return { us, result: value.result };
        }
        expect(value.complete).toBe(true);
        if ("hits" in value) {
          expect(value.windows).toBe(1);
          expect(value.hits.map(row => row.name)).toContain("drive_list_files");
        } else expect(value.reads.map(row => row.name)).toEqual(names);
        return { us, result: value };
      }
      async function pair(task: Task, swap: boolean, keep = true) {
        const order = swap ? "compact" : "json";
        const first = await trial(task, order);
        const second = await trial(task, swap ? "json" : "compact");
        expect(first.result).toEqual(second.result);
        if (keep) observations.push({ cohort: i, task, order,
          json: swap ? second.us : first.us, compact: swap ? first.us : second.us });
      }
      const before = await grants();
      await pair("cold", i % 2 === 1);
      const after = await grants();
      expect(Object.keys(after)).toEqual(["candor", "cards", "collab", "connections", "drive", "messaging", "research"]);
      for (const app of Object.keys(after)) expect(after[app]! - (before[app] ?? 0)).toBe(2);
      for (const task of tasks) await pair(task, i % 2 === 0, false);
      const warm = await grants();
      expect(warm).toEqual({ ...after, connections: after.connections! + 4 });
      for (let j = 0; j < samples; j++) {
        for (let k = 0; k < tasks.length; k++) {
          const task = tasks[(i + j + k) % tasks.length]!;
          await pair(task, (i + j + tasks.indexOf(task)) % 2 === 1);
        }
      }
      // The selected Connections listing is dynamic. Describing one
      // provider tool and checking a selection containing it must each
      // reauthorize that listing, even when the other products are warm.
      const current = { ...warm, connections: warm.connections! + 4 * samples };
      expect(await grants()).toEqual(current);
      await cohort.withdrawLink!();
      for (const side of ["json", "compact"] as const) {
        mode = side;
        calls = 0;
        const afterLoss = await api.prepareReads({ token: cohort.agent, names, signal: AbortSignal.timeout(15_000) });
        expect(calls).toBe(1);
        expect(afterLoss.complete).toBe(false);
        expect(afterLoss.reads.map(r => r.state)).toEqual(["unavailable", "listed", "listed"]);
      }
      expect(await grants()).toEqual({ ...current, connections: current.connections + 2 });
    }
    expect(stack.unexpected).toEqual([]);
    expect(stack.policy.requests).toHaveLength(0);
    const health = await stack.health();
    const total = (2 + (samples + 1) * tasks.length) * cohorts * 2;
    const descriptions = (samples + 1) * cohorts * 2;
    expect(health.quality.requestRecords).toBe(total);
    expect(health.operations.find(row => row.operation === "all")?.requests).toBe(total);
    expect(health.operations.find(row => row.operation === "admetos_search")?.requests).toBe(total - descriptions);
    expect(health.operations.find(row => row.operation === "admetos_describe")?.requests).toBe(descriptions);
    for (const row of health.operations) expect(row).toMatchObject({ clientErrors: 0, toolErrors: 0, serverFailures: 0, rpcErrors: 0 });
    console.log("MCP_DIRECTORY_TRIALS " + JSON.stringify({ format: "admetos.directory-load/v1", cohorts, samples, observations }));
  } finally { await close(); }
}, 600_000);
