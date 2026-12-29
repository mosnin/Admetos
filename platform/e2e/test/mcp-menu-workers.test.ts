import { expect, it } from "vitest";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { planFixture, readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
const kinds = ["key", "oauth", "agent"] as const;

// Two separately composed gateway isolates share the issuer ledger. Only
// the second applies the guarded personal ticket setting. Tool metadata
// uses real HTTP. Never record an access token, proof, guard or response.
it.skipIf(!bundles)("measures complete menus and delivers the same approved seven reads on the guarded Worker", async () => {
  const { stack, planActors, close } = await readWorkload(bundles!, 1, "menus");
  try {
    const standard = await stack.resolution("separate");
    const guarded = await stack.resolution("combined");
    const { inputs, select } = planFixture();
    const reads = Object.entries(inputs).slice(0, 7).map(([name, args]) => ({ name, arguments: args }));
    const actors = await planActors(0);
    const db = await stack.db("accounts");
    const grants = (purpose: string) => db.prepare(`select count(*) n from auditLog
      where action='token.exchanged' and outcome='success' and json_extract(detail,'$.purpose')=?`).bind(purpose).first("n");
    const results = [];
    for (const kind of kinds) {
      const token = actors[kind];
      const auth = () => ({ token, signal: AbortSignal.timeout(30_000) });
      const observed: { names: number; response: number; listings: number }[] = [];
      const personal = kind !== "agent";
      // The proof signer is bound to its original path. Use the original
      // URL for every request on the OAuth connection.
      for (const url of kind === "oauth" ? [actors.url] : [actors.url, actors.url + "/all"]) {
        for (const send of [standard, guarded]) {
          let response = 0;
          const api = createGatewayClient({ url, client: { name: "menus", version: "1" },
            ...(kind === "oauth" && { proofs: actors.proofs }),
            async fetch(input, init) {
              const result = await send(input, init);
              response += (await result.clone().arrayBuffer()).byteLength;
              return result;
            },
          });
          const start = Number(await grants("list"));
          const menu = await api.request({ ...auth(), method: "tools/list", id: 1 });
          const listings = Number(await grants("list")) - start;
          const all = url.endsWith("/all");
          const four = personal && send === guarded;
          const names = (menu.result?.tools as unknown[]).length;
          expect(names).toBe((!personal || four ? 4 : 12) + (all && !four ? 12 : 0));
          expect(menu.result?.nextCursor).toBeUndefined();
          expect(listings).toBe(all && !four ? 2 : 0);
          expect(response).toBeGreaterThan(0);
          observed.push({ names, response, listings });
        }
      }
      let sent = 0;
      const client = createGatewayClient({ url: actors.url, client: { name: "menus", version: "1" },
        ...(kind === "oauth" && { proofs: actors.proofs }),
        fetch(input, init) { sent++; return guarded(input, init); },
      });
      const principal = personal ? "person" : "agent";
      const start = Number(await grants("call"));
      const report = await client.prepareTicketPlan({ ...auth(), list: select(7, principal), principal });
      expect(report).toMatchObject({ readCheck: 4, complete: true, ticketMode: "per_tool" });
      const plan = client.reviewReadPlan({ report, reads, limits: { maxMixedGroups: 3, maxParallelGroups: 1 } });
      const run = await client.runReadPlan({ ...auth(), plan });
      expect(run).toMatchObject({ status: "complete", requestsStarted: 3, successes: 7 });
      expect(sent).toBe(4);
      const spent = Number(await grants("call")) - start;
      expect(spent).toBe(7);
      results.push({ kind, observed, sent, spent });
    }
    expect(stack.unexpected).toEqual([]);
    expect(stack.policy.requests).toHaveLength(21);
    console.log("MCP_MENU_WORKERS " + JSON.stringify(results));
  } finally { await close(); }
}, 240_000);
