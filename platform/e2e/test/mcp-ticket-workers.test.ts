import { expect, it } from "vitest";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
it.skipIf(!bundles)("executes one full three-app ticket set per holder in compiled Workers with disposable D1", async () => {
  const { stack, budgetActors, close } = await readWorkload(bundles!, 1, "grants");
  try {
    const tokens = await budgetActors(0, true);
    const { proofs, url } = tokens;
    const combined = await stack.resolution("combined");
    const separate = await stack.resolution("separate");
    const names = ["drive_list_files", "candor_evidence_list", "collab_recent_notifications"];
    const reads = names.map(name => ({ name }));
    for (const kind of ["key", "pool", "oauth", "agent"] as const) {
      const client = (fetch: typeof globalThis.fetch) => createGatewayClient({
        url, client: { name: "ticket-workers", version: "1" }, fetch, ...(kind === "oauth" && { proofs }),
      });
      const a = client(combined), b = client(combined);
      const auth = () => ({ token: tokens[kind]!, signal: AbortSignal.timeout(15_000) });
      const { prepared, fits } = await a.checkReadBudget({ ...auth(), names });
      expect(fits, kind).toBe(true);
      const run = (api: typeof a) => api.readGroup({ ...auth(), prepared: prepared!, reads, requireAllTickets: true });
      expect(await run(client(separate)), kind).toMatchObject({ status: "refused", reason: "tickets" });
      const settled = await Promise.allSettled([run(a), run(b)]);
      const success = settled.filter(r => r.status === "fulfilled" && r.value.complete);
      expect(success, kind).toHaveLength(1);
      for (const result of settled) {
        if (result.status === "rejected") {
          // A depleted personal key can already be unavailable at redemption.
          expect(["key", "pool"]).toContain(kind);
          expect(result.reason.message).toMatch(/401|Unconfirmed/);
        } else if (result.value.status === "returned") {
          const state = result.value.complete ? "success" : "unconfirmed";
          expect(result.value.outcomes.map(o => o.state), kind).toEqual([state, state, state]);
        } else expect(result.value.reason, kind).toBe("tickets");
      }
    }
    const accounts = await stack.db("accounts");
    const usage = await accounts.prepare(`select (select count(*) from mcpOAuthTicketUse) as person,
      (select count(*) from mcpAccessKey where readGrantsUsed=3 and readGrantLimit=3) as keys,
      (select spent from mcpAgentReadUse) as machine,
      (select count(*) from auditLog where action='token.exchanged' and outcome='success'
        and json_extract(detail,'$.purpose')='call') as issued`).first();
    expect(usage).toEqual({ person: 3, keys: 2, machine: 7, issued: 12 });
    expect(stack.unexpected).toEqual([]);
  } finally { await close(); }
}, 120_000);
