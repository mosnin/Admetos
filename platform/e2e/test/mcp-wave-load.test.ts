import { expect, it } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload, waveList } from "./mcp-read-workload.js";

// Only local Worker bundles, disposable grants and synthetic records.
// Every treatment sends the same requests in the same groups.
const bundles = process.env.MCP_LOCAL_BUNDLES;
const signal = () => AbortSignal.timeout(20_000);
const cohorts = 6, warmup = 1, samples = 5;
const orders = [[1,2,3],[1,3,2],[2,1,3],[2,3,1],[3,1,2],[3,2,1]] as const;
const kinds = ["fixed", "agent"] as const;
type Trial = [parallelGroups: number, prepareUs: number, executeUs: number, requestBytes: number, responseBytes: number];
type Matched = { cohort: number; order: number; trials: Trial[] };

it.skipIf(!bundles)("measures one, two and three simultaneous reviewed groups with identical memberships", async () => {
  const { stack, actors, close } = await readWorkload(bundles!, cohorts, "waves");
  const observations: Record<typeof kinds[number], Matched[]> = { fixed: [], agent: [] };
  const encode = new TextEncoder();
  try {
    for (let i = 0; i < cohorts; i++) {
      const { marker, fixed, agent, slug } = await actors(i);
      for (const kind of i % 2 ? [...kinds].reverse() : kinds) {
        const token = kind === "agent" ? agent : fixed;
        let requests = 0, sent = 0, received = 0, active = 0, peak = 0;
        const api = createGatewayClient({
          url: MCP_ORIGIN + "/" + slug, client: { name: "wave-load", version: "1" },
          fetch: async (address, init) => {
            if (typeof init?.body !== "string") throw Error("Expected JSON request");
            sent += encode.encode(init.body).length;
            requests++;
            peak = Math.max(peak, ++active);
            try {
              const response = await stack.send("mcp", String(address), init);
              const bytes = await response.arrayBuffer();
              received += bytes.byteLength;
              return new Response(bytes, { headers: response.headers, status: response.status });
            } finally { active--; }
          },
        });
        const report = await api.prepareReadList({ list: waveList(kind), token, signal: signal(),
          principal: kind === "agent" ? "agent" : "person" });
        expect(report.complete).toBe(true);
        expect(requests).toBe(1);
        const reads = report.reads.map(({ name }) => ({
          name, ...(name === "drive_search_files" ? { arguments: { query: marker } } : {}),
        }));
        const names = reads.map(r => r.name);
        expect(names).toHaveLength(6);
        // One initial inspection and 6 * 3 * 6 = 108 charged reads per principal.
        for (let sample = 0; sample < warmup + samples; sample++) {
          const order = (i + sample) % orders.length;
          const trials: Trial[] = [];
          let reference: unknown;
          for (const maxParallelGroups of orders[order]!) {
            requests = sent = received = peak = 0;
            const before = stack.policy.requests.length;
            const started = performance.now();
            const plan = api.reviewReadPlan({ report, reads, limits: { maxParallelGroups } });
            const middle = performance.now();
            const result = await api.runReadPlan({ token, signal: signal(), plan });
            const end = performance.now();
            expect(plan).toMatchObject({ requests: 3, productListings: 3, mixedGroups: 0,
              peakGroups: maxParallelGroups, peakReads: 2 * maxParallelGroups, waveCount: Math.ceil(3 / maxParallelGroups) });
            expect({ requests, peak, active }).toEqual({ requests: 3, peak: maxParallelGroups, active: 0 });
            expect(result).toMatchObject({ complete: true, successes: 6, wavesStarted: plan.waveCount, requestsStarted: 3 });
            expect(result.reads.map(r => r.name)).toEqual(names);
            expect(new Set(result.reads.map(r => r.receipt)).size).toBe(6);
            expect(stack.policy.requests.slice(before).map(r => r.action.app + "_" + r.action.tool).sort()).toEqual(names);
            const data = result.groups.map(group => {
              if (group.status !== "returned") throw Error("No group result");
              return group.outcomes.map(row => {
                if (row.state !== "success") throw Error("Incomplete response");
                const { name, text, structuredContent, untrustedOutput: label } = row;
                return { name, text, structuredContent, label: label && [label.app, label.tool] };
              });
            });
            expect(data.flat().find(r => r.name === "drive_list_files")?.structuredContent).toMatchObject({ folders: [{ name: marker }] });
            if (reference) expect(data).toEqual(reference);
            else reference = data;
            trials.push([maxParallelGroups, Math.round(1000 * (middle - started)), Math.round(1000 * (end - middle)), sent, received]);
          }
          if (sample >= warmup) observations[kind].push({ cohort: i, order, trials });
        }
      }
    }
    const runs = (samples + warmup) * cohorts * kinds.length * 3;
    expect(stack.unexpected).toEqual([]);
    const health = await stack.health();
    expect(health.operations.find(o => o.operation === "admetos_read_group")).toMatchObject({
      requests: runs * 3, serverFailures: 0, clientErrors: 0, rpcErrors: 0, toolErrors: 0,
    });
    expect(health.events["mcp.policy_decision"]).toBe(runs * 6);
    const drive = await stack.db("drive");
    expect(await drive.prepare("select count(*) from admetos_mcp_commands").first("count(*)")).toBe(0);
    const audit = await stack.db("accounts");
    const rows = await audit.prepare(`select json_extract(detail,'$.purpose') p, count(*) n from auditLog
      where action='token.exchanged' group by p order by p`).all();
    expect(rows.results).toEqual([{ p: "call", n: runs * 6 }, { p: "list", n: runs * 3 + cohorts * 5 }]);
    console.log("MCP_WAVE_TRIALS " + JSON.stringify({ format: "admetos.wave-load/v1", cohorts, warmup, samples, observations }));
  } finally { await close(); }
}, 450_000);
