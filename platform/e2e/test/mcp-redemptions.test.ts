import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import { MCP_READ_ORGANIZATIONS_SQL, MCP_READ_REDEMPTIONS_SQL, d1McpOrgReadRedemptions, d1McpReadRedemptions } from "@admetos/sdk/mcp";
import { redeemRead, rememberPermit } from "../../packages/sdk/src/mcp-context.js";
import { testD1 } from "@admetos/events/test/d1.js";

// Every prefix runs the actual D1 driver's SQL, post-commit clock check
// and product admission. Savepoints give siblings identical durable state.
const exhaustive = process.env.MCP_REDEMPTION_AUDIT === "1";
it.each([false, true])("matches the ticket state machine on two independent handles, organization ledger %s", async scoped => {
  const depth = exhaustive ? 5 : 3;
  const actions = ["first", "second", "abort", "lost", "cancel", "late", "fast-primary", "slow-primary", "expire", "sweep"];
  const checked = { depth, prefixes: 0, dispatched: 0, consumed: 0, stopped: 0, cleaned: 0 };
  const transcript = createHash("sha256");
  const { raw, d1 } = testD1();
  const ticket = "sha256:" + "c".repeat(64);
  const expires = 2_100_000_000;
  const org = "org_oneTest1";
  const stores = [0, 1].map(() => scoped ? d1McpOrgReadRedemptions(d1, org) : d1McpReadRedemptions(d1));
  let primary = expires - 60;
  let worker = primary;
  let failing = false;
  raw.function("unixepoch", () => primary);
  raw.function("broken", () => Number(failing));
  raw.exec(MCP_READ_REDEMPTIONS_SQL);
  if (scoped) raw.exec(MCP_READ_ORGANIZATIONS_SQL);
  raw.exec(`create trigger simulate_failure before insert on admetos_mcp_read_redemptions
    when broken() begin select raise(abort, 'temporary outage'); end;`);
  const tombstone = raw.prepare("select * from admetos_mcp_read_redemptions where ticket=?");
  const sweep = raw.prepare(scoped
    ? "insert or replace into admetos_mcp_read_redemptions values (?,unixepoch()+60,'org_other123')"
    : "insert or replace into admetos_mcp_read_redemptions values (?,unixepoch()+60)");
  const clock = vi.spyOn(Date, "now").mockImplementation(() => worker * 1000);

  // Phase 0 is current, 1 expired and 2 past the cleanup grace period.
  async function visit(path: string, phase: number, spent: boolean, ran: boolean): Promise<void> {
    if (path.length === depth) return;
    for (const [index, action] of actions.entries()) {
      const sequence = path + index;
      const next = action === "sweep" ? 2 : action === "expire" ? Math.max(phase, 1) : phase;
      worker = expires + [-60, 0, 600][next]!;
      primary = action === "fast-primary" ? expires : action === "slow-primary" ? expires - 66 : worker;
      failing = action === "abort";
      const expectedSpend = next === 0 && !spent && index <= 5 && action !== "abort";
      const expectedAdmission = expectedSpend && index <= 1;
      const expectedState = next < 2 && (spent || expectedSpend);
      const controller = new AbortController();
      const request = new Request("https://notes.example.org/mcp", { signal: controller.signal });
      rememberPermit(request, {
        app: "notes", org, actor: { kind: "person", id: "owner" }, role: "owner",
        scopes: ["context:read"], expires, ticket,
        permit: { purpose: "call", singleUse: true, v: 1, tool: "get", effect: "read",
          destination: ticket, authority: ticket, request: ticket },
      });
      raw.exec("savepoint branch");
      try {
        if (action === "sweep") sweep.run("sha256:" + "d".repeat(64));
        const admitted = await redeemRead(request, {
          async redeem(key, deadline) {
            const result = await stores[index % 2]!.redeem(key, deadline);
            if (action === "late") worker = expires;
            if (action === "cancel") controller.abort();
            if (action === "lost") throw Error("connection interrupted");
            return result;
          },
        });
        const observed = tombstone.get(ticket);
        if (admitted !== expectedAdmission || (admitted && ran) ||
            !!observed !== expectedState || (observed && (observed.expires_at !== expires ||
            observed.org_id !== (scoped ? org : undefined)))) {
          throw Error("Inconsistent read redemption at " + sequence);
        }
        checked.prefixes++;
        if (admitted) checked.dispatched++;
        if (expectedSpend && !admitted) checked.consumed++;
        if (!expectedSpend) checked.stopped++;
        if (spent && !observed) checked.cleaned++;
        transcript.update(sequence + (admitted ? "A" : "D") + Number(!!observed) + "\n");
        await visit(sequence, next, !!observed, ran || admitted);
      } finally { raw.exec("rollback to branch; release branch"); }
    }
  }

  try {
    await visit("", 0, false, false);
    expect(checked.prefixes).toBe((10 ** (depth + 1) - 10) / 9);
    expect(checked.dispatched + checked.consumed + checked.stopped).toBe(checked.prefixes);
    expect(checked.cleaned).toBeGreaterThan(0);
    if (exhaustive) console.log((scoped ? "MCP_ORG_REDEMPTIONS " : "MCP_REDEMPTIONS ") +
      JSON.stringify({ ...checked, digest: transcript.digest("hex") }));
  } finally { clock.mockRestore(); raw.close(); }
}, 180_000);
