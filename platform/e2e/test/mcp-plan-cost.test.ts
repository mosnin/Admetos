import { expect, it, vi } from "vitest";
import { MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient, createGatewayProofs } from "@admetos/sdk/mcp-client";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { world } from "./mcp-products-world.js";
import { planFixture } from "./mcp-read-workload.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import { oauthHost } from "../workerd/oauth.js";

/** Count the full issuer path, including key redemption. A single spy
 * around the sample avoids double counting overlapping listing calls.
 * The log carries counts only. No query, header or SQL contents. */
it.runIf(process.env.MCP_PLAN_COST === "1")("accounts for issuer work on the paired ticket plans", async () => {
  const w = await world(true, true);
  const sql = vi.spyOn(w.sqlite, "prepare");
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  try {
    const { inputs, select } = planFixture();
    const args = JSON.stringify(inputs), list = select(12, "person"), url = MCP_ORIGIN + "/acme";
    const proofs = await createGatewayProofs({ issuer: ISSUER, url });
    const tokens = {
      key: await issueFixedReads("acme", list, async (p, f) => (await w.submit(p, f)).text(), undefined, args, true),
      agent: await w.mintRead(select(12, "agent"), args, 120, true),
      oauth: (await oauthHost({ async send(_, u, init) { return w.publicIssuer(u, init); } },
        w.acme.owner.browser, "acme", proofs, list, args)).current,
    };
    for (const kind of ["key", "oauth", "agent"] as const) {
      const principal = kind === "agent" ? "agent" : "person";
      const seen = new Set<string>();
      for (const size of [7, 12]) for (const reuse of [false, true]) {
        async function profile(snapshot: boolean) {
          let requests = 0, queryAndBody = 0, responseBytes = 0;
          const server = w.fresh(true, reuse ? "credential" : "off", async (input, init) => {
            const response = await w.accountsFetch(input, init);
            const data = await response.arrayBuffer();
            requests++;
            queryAndBody += bytes(new URL(String(input)).search) + bytes(String(init?.body ?? ""));
            responseBytes += data.byteLength;
            return new Response(data, response);
          }, true, { reserve({ key }) {
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
          } }, true);
          const api = createGatewayClient({ url, client: { name: "ticket-cost", version: "1" },
            fetch: (input, init) => server.fetch(new Request(input, init)), ...(kind === "oauth" && { proofs }),
          });
          async function sample() {
            sql.mockClear();
            requests = queryAndBody = responseBytes = w.counts.product = 0;
            const input = { token: tokens[kind], principal: principal as "person" | "agent",
              signal: AbortSignal.timeout(15_000), list: select(size, principal) };
            const result = await (snapshot ? api.prepareTicketPlan(input) : api.prepareTicketList(input));
            expect(result).toMatchObject({ complete: true, ticketMode: "per_tool", checkedGroups: snapshot ? 1 : 2 });
            return { requests, statements: sql.mock.calls.length, queryAndBody, responseBytes, listings: w.counts.product };
          }
          await sample();
          return sample();
        }
        const separate = await profile(false);
        const combined = await profile(true);
        expect([separate.listings, combined.listings]).toEqual(reuse ? [0, 0] : [2, 2]);
        expect(separate.requests).toBe(2 * combined.requests);
        expect(separate.statements).toBe(2 * combined.statements);
        expect(combined.queryAndBody + combined.responseBytes).toBeLessThan(separate.queryAndBody + separate.responseBytes);
        console.log("MCP_PLAN_COST " + JSON.stringify({ kind, size, reuse, separate, combined }));
      }
    }
    expect(w.policy.requests).toHaveLength(0);
  } finally { sql.mockRestore(); w.sqlite.close(); }
}, 60_000);
