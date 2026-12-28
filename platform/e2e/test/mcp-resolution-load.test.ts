import { expect, it } from "vitest";
import { record } from "@admetos/sdk/mcp-wire";
import { MCP_ORIGIN, UNTRUSTED_OUTPUT_META } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

// Both modes share D1, per-principal quotas and product Workers. Both
// receive identical requests over a Worker handle with listing cache off.
const bundles = process.env.MCP_LOCAL_BUNDLES;
const cohorts = 6, warmup = 2, samples = 8;
const kinds = ["fixed", "agent"] as const;
const tasks = ["check", "single", "group"] as const;
type Kind = typeof kinds[number];
type Task = typeof tasks[number];
type Mode = "separate" | "combined";
type Pair = { cohort: number; kind: Kind; task: Task; order: Mode; separate: number; combined: number };

it.skipIf(!bundles)("compares one snapshot with a directory and selected exchange on the same local services", async () => {
  const { stack, actors, close } = await readWorkload(bundles!, cohorts, "resolution");
  const observations: Pair[] = [];
  try {
    const send = { separate: await stack.resolution("separate"), combined: await stack.resolution("combined") };
    for (let i = 0; i < cohorts; i++) {
      const cohort = await actors(i);
      for (const kind of i % 2 ? [...kinds].reverse() : kinds) {
        const names = ["drive_list_files", "candor_evidence_list", kind === "agent" ? "cards_list_cards" : "billing_wallet_summary"];
        const reads = names.map(name => ({ name }));
        const auth = () => ({ token: cohort[kind], signal: AbortSignal.timeout(15_000) });
        let mode: Mode = i % 2 ? "combined" : "separate";
        let calls = 0;
        const api = createGatewayClient({
          url: MCP_ORIGIN + "/" + cohort.slug, client: { name: "resolution-load", version: "1" },
          fetch: (address, init) => {
            calls++;
            return send[mode](address, init);
          },
        });
        const prepared = await api.prepareReads({ ...auth(), names });
        mode = mode === "combined" ? "separate" : "combined";
        const one = await api.prepareReads({ ...auth(), names: names.slice(0, 1) });
        expect(one.complete && prepared.complete).toBe(true);
        // Two initial preparations plus 2 × 10 × (1 + 1 + 3) units per actor.
        async function trial(task: Task, side: Mode) {
          mode = side;
          calls = 0;
          const before = stack.policy.requests.length;
          const input = auth();
          const notBefore = Date.now();
          const start = performance.now();
          const result = await (task === "check" ? api.prepareReads({ ...input, names }) :
            task === "single" ? api.readPrepared({ ...input, prepared: one, reads: reads.slice(0, 1) }) :
              api.readGroup({ ...input, prepared, reads }));
          const elapsed = Math.max(1, Math.round((performance.now() - start) * 1000));
          expect(result.complete).toBe(true);
          expect(calls).toBe(1);
          const invoked = task === "check" ? [] : task === "single" ? names.slice(0, 1) : names;
          expect(stack.policy.requests.slice(before).map(r => r.action.app + "_" + r.action.tool).sort()).toEqual([...invoked].sort());
          if (!("outcomes" in result)) {
            expect(result).toEqual(prepared);
            return { elapsed, data: [] };
          }
          const receipts = new Set<string>();
          // A separate receipt and untrusted-output timestamp belong to
          // each delivery. Check the timestamp against its own interval,
          // compare the label's exact source and all product data.
          function source(value: unknown, name: string) {
            if (value === undefined && name !== "drive_list_files") return;
            if (!record(value) || typeof value.since !== "string") throw Error("Missing untrusted-output label");
            const { since, ...origin } = value;
            const time = Date.parse(since);
            expect(time >= notBefore && time <= Date.now()).toBe(true);
            expect(origin.app + "_" + origin.tool).toBe(name);
            return origin;
          }
          const data = result.outcomes.map(row => {
            if (row.state !== "success") throw Error("Incomplete result");
            receipts.add(row.receipt);
            if ("result" in row) {
              const { content, structuredContent, _meta } = row.result;
              const label = source(record(_meta) ? _meta[UNTRUSTED_OUTPUT_META] : undefined, row.name);
              return { name: row.name, content, structuredContent, label };
            }
            return { name: row.name, text: row.text, structuredContent: row.structuredContent, label: source(row.untrustedOutput, row.name) };
          });
          expect(receipts.size).toBe(invoked.length);
          expect(data.map(row => row.name)).toEqual(invoked);
          expect(data[0]?.structuredContent).toMatchObject({ folders: [{ name: cohort.marker }] });
          return { elapsed, data };
        }
        for (let j = 0; j < warmup + samples; j++) {
          for (let k = 0; k < tasks.length; k++) {
            const task = tasks[(i + j + k) % tasks.length]!;
            const order = (i + j + tasks.indexOf(task)) % 2 ? "separate" : "combined";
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
    expect(health.events["mcp.policy_decision"]).toBe(runs * 4);
    for (const [name, n] of [["admetos_read_group", runs], ["admetos_read", runs], ["admetos_search", runs + 2 * principals]] as const) {
      expect(health.operations.find(o => o.operation === name)).toMatchObject({
        requests: n, serverFailures: 0, clientErrors: 0, rpcErrors: 0, toolErrors: 0,
      });
    }
    const audit = await stack.db("accounts");
    const rows = await audit.prepare(`select json_extract(detail,'$.purpose') p, count(*) n from auditLog
      where action='token.exchanged' group by p order by p`).all();
    expect(rows.results).toEqual([{ p: "call", n: runs * 4 }, { p: "list", n: runs * 7 + principals * 4 }]);
    console.log("MCP_RESOLUTION_TRIALS " + JSON.stringify({ format: "admetos.resolution-load/v1", cohorts, warmup, samples, observations }));
  } finally { await close(); }
}, 300_000);
