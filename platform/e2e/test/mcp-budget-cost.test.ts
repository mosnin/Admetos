import { expect, it, vi } from "vitest";
import { MCP_ACCESS_KEY_GRANT, MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { world } from "./mcp-products-world.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";

/** Count actual issuer work, no argument values, credentials or wall
 * clock in the record. Exclude the unchanged key-redemption operation. */
it.runIf(process.env.MCP_BUDGET_COST === "1")("accounts for the directory and listing portion of a budget observation", async () => {
  const w = await world(true, true);
  const sql = vi.spyOn(w.sqlite, "prepare");
  const bytes = (s: string) => new TextEncoder().encode(s).length;
  try {
    const six = ["drive_list_files", "cards_list_cards", "candor_evidence_list", "connections_linear_list_linear_issues",
      "messaging_peek", "collab_recent_notifications"];
    const three = [six[0]!, "billing_wallet_summary", "candor_evidence_list"];
    const two = [six[0]!, six[3]!];
    const list = "admetos.read-list/v1 person\nbilling_wallet_summary billing:summary\ncandor_evidence_list drive:app\ndrive_list_files drive:read\n";
    const inputs = (names: string[]) => JSON.stringify(Object.fromEntries(names.map(n => [n, {}])));
    const issue = (once: boolean) => issueFixedReads("acme", list, async (p, f) => (await w.submit(p, f)).text(),
      once ? undefined : 15, inputs(three), once || undefined);
    const tokens = {
      shared: await issue(false), individual: await issue(true), agent: w.agent,
      run: await w.mintRead("admetos.read-list/v1 agent\nconnections_linear_list_linear_issues connections:use\ndrive_list_files drive:read\n",
        inputs(two), 120, true),
    };
    for (const kind of ["shared", "individual", "run", "agent"] as const) {
      const options = kind === "agent" ? [1, 3, 6] : kind === "run" ? [1, 2] : [1, 3];
      for (const size of options) {
        const names = (kind === "agent" ? six : kind === "run" ? two : three).slice(0, size);
        async function profile(active: boolean, cache: boolean) {
          let requests = 0, statements = 0, queryAndBody = 0, responseBytes = 0;
          const server = w.fresh(true, cache ? "credential" : "off", async (input, init) => {
            const payload = String(init?.body ?? "");
            if (new URLSearchParams(payload).get("grant_type") === MCP_ACCESS_KEY_GRANT) return w.accountsFetch(input, init);
            const before = sql.mock.calls.length;
            const result = await w.accountsFetch(input, init);
            const body = await result.arrayBuffer();
            requests++;
            statements += sql.mock.calls.length - before;
            queryAndBody += bytes(new URL(String(input)).search) + bytes(payload);
            responseBytes += body.byteLength;
            return new Response(body, result);
          }, active);
          const api = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "cost", version: "1" },
            fetch: async (url, init) => server.fetch(new Request(url, init)) });
          async function sample() {
            sql.mockClear();
            requests = statements = queryAndBody = responseBytes = w.counts.product = 0;
            const result = await api.checkReadBudget({ token: tokens[kind], signal: AbortSignal.timeout(15_000), names });
            expect(result.fits).toBe(true);
            return { result, cost: { requests, statements, queryAndBody, responseBytes, listings: w.counts.product } };
          }
          await sample();
          return sample();
        }
        const separate = await profile(false, false);
        const combined = await profile(true, false);
        const warm = await profile(true, true);
        expect(combined.result).toEqual(separate.result);
        expect(warm.result).toEqual(separate.result);
        // Dynamic provider definitions must always return to the owner.
        const provider = Number(names.includes(six[3]!));
        expect([separate.cost.listings, combined.cost.listings, warm.cost.listings]).toEqual([size, size, provider]);
        expect([separate.cost.requests, combined.cost.requests]).toEqual([2, 1]);
        expect(combined.cost.statements).toBeLessThan(separate.cost.statements);
        if (size > 1) expect(combined.cost.queryAndBody + combined.cost.responseBytes)
          .toBeLessThan(separate.cost.queryAndBody + separate.cost.responseBytes);
        expect(warm.cost.requests).toBe(1 + provider);
        console.log("MCP_BUDGET_COST " + JSON.stringify({ kind, size, separate: separate.cost, combined: combined.cost, warm: warm.cost }));
      }
    }
    expect(w.policy.requests).toHaveLength(0);
  } finally { sql.mockRestore(); w.sqlite.close(); }
}, 60_000);
