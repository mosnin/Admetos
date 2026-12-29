import { expect, it } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

// Fresh private discovery on both Workers, separate vs grouped action
// issuance, same product and primary databases. No end-user data.
const bundles = process.env.MCP_LOCAL_BUNDLES;
const cohorts = 6, warmup = 2, samples = 6;
const kinds = ["fixed", "agent", "capped"] as const;
const tasks = ["local", "pair", "triple"] as const;
type Kind = typeof kinds[number];
type Task = typeof tasks[number];
type Mode = "separate" | "combined";
type Pair = { cohort: number; kind: Kind; task: Task; order: Mode; separate: number; combined: number };

it.skipIf(!bundles)("measures separate and grouped read issuance with the same contracts, quotas and records", async () => {
  const { stack, actors, close } = await readWorkload(bundles!, cohorts, "grants");
  const observations: Pair[] = [];
  const names = {
    local: ["drive_list_files", "drive_search_files"],
    pair: ["drive_list_files", "candor_evidence_list"],
    triple: ["drive_list_files", "candor_evidence_list", "collab_recent_notifications"],
  };
  try {
    const send = { separate: await stack.resolution("separate"), combined: await stack.resolution("combined") };
    for (let i = 0; i < cohorts; i++) {
      const cohort = await actors(i);
      for (let k = 0; k < kinds.length; k++) {
        const kind = kinds[(i + k) % kinds.length]!;
        const auth = () => ({ token: cohort[kind]!, signal: AbortSignal.timeout(15_000) });
        let mode: Mode = i % 2 ? "combined" : "separate";
        let calls = 0;
        const api = createGatewayClient({
          url: MCP_ORIGIN + "/" + cohort.slug, client: { name: "grant-load", version: "1" },
          fetch: (address, init) => { calls++; return send[mode](address, init); },
        });
        const prepare = async (task: Task) => {
          const result = await api.prepareReads({ ...auth(), names: names[task] });
          expect(result.complete, kind + " " + task).toBe(true);
          return result;
        };
        const reviews = { local: await prepare("local"), pair: await prepare("pair"), triple: await prepare("triple") };
        async function trial(task: Task, side: Mode) {
          mode = side;
          calls = 0;
          const before = stack.policy.requests.length;
          const reads = names[task].map(name => name === "drive_search_files" ? { name, arguments: { query: cohort.marker } } : { name });
          const input = { ...auth(), prepared: reviews[task], reads };
          const from = Date.now();
          const start = performance.now();
          const result = await api.readGroup(input);
          const elapsed = Math.max(1, Math.round((performance.now() - start) * 1000));
          expect(calls).toBe(1);
          expect(stack.policy.requests.slice(before).map(r => r.action.app + "_" + r.action.tool).sort()).toEqual([...names[task]].sort());
          if (result.status !== "returned" || !result.complete) throw Error("Incomplete " + [i, kind, task, side,
            result.status === "returned" ? result.outcomes.map(r => r.state) : result.reason]);
          const receipts = new Set<string>();
          const data = result.outcomes.map(row => {
            if (row.state !== "success") throw Error("Incomplete result");
            receipts.add(row.receipt);
            const tag = row.untrustedOutput;
            if (tag) {
              const at = Date.parse(tag.since);
              expect(at >= from && at <= Date.now()).toBe(true);
              expect(tag.app + "_" + tag.tool).toBe(row.name);
            } else expect(row.name.startsWith("drive_")).toBe(false);
            return { ...row, receipt: "", untrustedOutput: tag && { ...tag, since: "" } };
          });
          expect(receipts.size).toBe(names[task].length);
          expect(data.map(row => row.name)).toEqual(names[task]);
          expect(data[0]?.structuredContent).toMatchObject({ folders: [{ name: cohort.marker }] });
          return { elapsed, data };
        }
        // Each actor consumes 3 checks and 112 read units within its quota.
        for (let j = 0; j < warmup + samples; j++) {
          for (let s = 0; s < tasks.length; s++) {
            const task = tasks[(i + j + s) % tasks.length]!;
            const order = (i + j + k + tasks.indexOf(task)) % 2 ? "separate" : "combined";
            const first = await trial(task, order);
            const second = await trial(task, order === "separate" ? "combined" : "separate");
            expect(first.data).toEqual(second.data);
            if (j >= warmup) observations.push({ cohort: i, kind, task, order,
              separate: (order === "separate" ? first : second).elapsed,
              combined: (order === "combined" ? first : second).elapsed });
          }
        }
      }
    }
    const principals = cohorts * kinds.length;
    const runs = 2 * (warmup + samples) * principals;
    expect(stack.unexpected).toEqual([]);
    const health = await stack.health();
    expect(health.events["mcp.policy_decision"]).toBe(runs * 7);
    for (const [name, n] of [["admetos_read_group", runs * 3], ["admetos_search", 3 * principals]] as const) {
      expect(health.operations.find(o => o.operation === name)).toMatchObject({
        requests: n, serverFailures: 0, clientErrors: 0, rpcErrors: 0, toolErrors: 0,
      });
    }
    const db = await stack.db("accounts");
    const rows = await db.prepare(`select json_extract(detail,'$.purpose') p, count(*) n from auditLog
      where action='token.exchanged' group by p order by p`).all();
    expect(rows.results).toEqual([{ p: "call", n: runs * 7 }, { p: "list", n: (runs + principals) * 6 }]);
    const spent = await db.prepare("select readGrantsUsed n from mcpAccessKey where readGrantLimit is not null").all();
    expect(spent.results).toEqual(Array.from({ length: cohorts }, () => ({ n: 112 })));
    console.log("MCP_GRANT_TRIALS " + JSON.stringify({ format: "admetos.grant-load/v1", cohorts, warmup, samples, observations }));
  } finally { await close(); }
}, 300_000);
