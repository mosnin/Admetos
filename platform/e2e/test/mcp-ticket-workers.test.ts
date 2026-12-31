import { expect, it } from "vitest";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { readWorkload } from "./mcp-read-workload.js";

const bundles = process.env.MCP_LOCAL_BUNDLES;
for (const required of [false, true]) it.skipIf(!bundles)(
  "executes one full three-app ticket set per holder in compiled Workers with " +
  (required ? "mandatory group issuance" : "host-selected group issuance"), async () => {
  const { stack, budgetActors, close } = await readWorkload(bundles!, 1, "grants");
  try {
    const tokens = await budgetActors(0, true, required || undefined);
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
      const { prepared, fits, budget } = await a.checkReadBudget({ ...auth(), names });
      if (required && kind !== "pool") {
        expect(budget).toMatchObject({ mode: "per_tool", requiredGroup: 3, spent: [] });
        const split = await b.checkReadBudget({ ...auth(), names: names.slice(1) });
        expect(split).toMatchObject({ fits: false, budget: { requiredGroup: "incomplete", spent: [] } });
        const pair = await b.prepareReads({ ...auth(), names: names.slice(1) });
        expect(await b.readGroup({ ...auth(), prepared: pair, reads: reads.slice(1), requireAllTickets: true }))
          .toMatchObject({ status: "refused", reason: "tickets" });
        expect((await b.readGroup({ ...auth(), prepared: prepared!, reads })).complete).toBe(false);
      } else expect(budget).not.toHaveProperty("requiredGroup");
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
    const together = await accounts.prepare(`select count(*) as n from auditLog where action='token.exchanged'
      and outcome='success' and json_type(detail,'$.issueTogether')='true'`).first();
    expect(together).toEqual({ n: required ? 9 : 0 });
    const candor = await stack.db("candor");
    const scoped = await candor.prepare(`select count(*) as total,
      count(distinct ticket) as unique_tickets, sum(org_id = ?) as matched
      from admetos_mcp_read_redemptions`).bind(tokens.orgId).first();
    expect(scoped).toEqual({ total: 4, unique_tickets: 4, matched: 4 });
    expect(stack.unexpected).toEqual([]);
  } finally { await close(); }
}, 120_000);
