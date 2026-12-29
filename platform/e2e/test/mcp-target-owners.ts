import { expect } from "vitest";
import { unstable_splitSqlQuery as split } from "wrangler";
import { formatMcpReadList, MCP_ACCESS_KEY_CLIENT } from "@admetos/contracts";
import { MCP_READ_REDEMPTIONS_SQL } from "@admetos/sdk/mcp";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import type { org, Env } from "@admetos/accounts/test/helpers.js";
import type { fixture } from "../workerd/fixture.js";
import { ownerApps } from "../workerd/stack.mjs";

type Workspace = Awaited<ReturnType<typeof org>>;
type Stack = Awaited<ReturnType<typeof fixture>>;

const operations = [
  ["notebooks", "find_author"], ["notebooks", "get_note"], ["projects", "show_project"],
] as const;
const names = operations.map(([app, tool]) => app + "_" + tool);
const selected = { ref: "common-ref" };

export async function exerciseOwnerServices(stack: Stack, acme: Workspace, env: Env, gateway: string, paused: boolean) {
  const { id: user, browser } = acme.member;
  const version = env.sqlite.prepare(
    'select version from "membershipVersion" where "organizationId"=? and "userId"=?',
  ).get(acme.id, user) as { version: number } | undefined;
  for (const app of ownerApps) {
    const db = await stack.db(app);
    await db.batch(split(MCP_READ_REDEMPTIONS_SQL).filter(v => v.trim()).map(sql => db.prepare(sql)));
    for (const [orgId, space] of [[acme.id, "own"], ["org_neighbor", "other"]] as const) {
      await db.prepare("insert into identities values (?,?,?,?,?,?,'actor','grant','r1',1,'member',?)")
        .bind(env.config.ISSUER, app, orgId, user, MCP_ACCESS_KEY_CLIENT, space, version?.version ?? null).run();
      for (const [product, tool] of operations.filter(([id]) => id === app)) {
        await db.batch([
          db.prepare("insert into documents values (?,?,?,?)")
            .bind(space, tool, selected.ref, space === "own" ? product + "/" + tool : "Other tenant"),
          db.prepare("insert into access values (?,'grant',?,?)").bind(space, tool, selected.ref),
        ]);
      }
    }
  }
  const list = formatMcpReadList({ principal: "person", rows: names.map(name => ({ name, scopes: ["context:read"] })) });
  const token = await stack.fixedRead(browser, "acme", list, undefined,
    JSON.stringify(Object.fromEntries(names.map(name => [name, selected]))), true);
  const auth = () => ({ token, signal: AbortSignal.timeout(20_000) });
  let requests = 0;
  const api = createGatewayClient({
    client: { name: "owner-services-test", version: "1" }, url: gateway + "/acme",
    fetch: (input, init) => requests++ % 2 ? stack.replica(input, init) : stack.send("mcp", String(input), init),
  });
  const active = names.slice(0, paused ? 2 : 3);
  const prepared = await api.prepareReadList({ ...auth(), list, principal: "person" });
  expect(prepared.complete, JSON.stringify(prepared.reads.map(r => [r.name, r.state]))).toBe(!paused);
  if (paused) expect(prepared.reads.at(-1)).toMatchObject({ name: names[2], state: "unavailable" });
  const budget = () => api.checkReadBudget({ ...auth(), names: active });
  const clean = { complete: true, fits: true, budget: { mode: "per_tool", spent: [] } };
  const first = await budget();
  expect(first).toMatchObject(clean);
  const read = (ref: string) => active.map((name, i) => ({ name, arguments: i ? selected : { ref } }));
  const refused = await api.readGroup({
    ...auth(), prepared: first.prepared!, reads: read("unselected"), requireAllTickets: true,
  });
  expect(refused.status).not.toBe("returned");
  const next = await budget();
  expect(next).toMatchObject(clean);
  const result = await api.readGroup({
    ...auth(), prepared: next.prepared!, reads: read(selected.ref), requireAllTickets: true,
  });
  if (result.status !== "returned") throw Error("Owner reads refused " + result.reason);
  expect(result.complete, JSON.stringify(result.outcomes.map(x => [x.name, x.state]))).toBe(true);
  expect(result.outcomes.map(o => o.name)).toEqual(active);
  for (const [i, item] of result.outcomes.entries()) {
    const [app, tool] = operations[i]!;
    expect(item).toMatchObject({
      state: "success", untrustedOutput: { app, tool }, structuredContent: { label: app + "/" + tool },
    });
  }
  expect(JSON.stringify(result)).not.toContain("Other tenant");
  const receipts = new Set(result.outcomes.map(r => r.receipt));
  expect(receipts.size).toBe(active.length);
  const replay = () => api.readGroup({
    ...auth(), prepared: next.prepared!, reads: read(selected.ref), requireAllTickets: true,
  });
  if (paused) {
    // One ticket remains for a paused app. The key is valid but cannot reuse the others.
    expect(await budget()).toMatchObject({ complete: true, fits: false, budget: { mode: "per_tool", spent: active } });
    expect(await replay()).toMatchObject({ status: "refused", complete: false });
  } else {
    await expect(budget()).rejects.toThrow(/401/);
    await expect(replay()).rejects.toThrow(/401/);
  }
  const accounts = await stack.db("accounts");
  const debit = await accounts.prepare("select readGrantsUsed, readGrantMask from mcpAccessKey where readGrantLimit=3").first();
  expect(debit).toEqual({ readGrantsUsed: active.length, readGrantMask: (1 << active.length) - 1 });
  const ledgers = [];
  for (const app of ownerApps) {
    const db = await stack.db(app);
    const count = await db.prepare("select count(*) as spent from admetos_mcp_read_redemptions").first();
    ledgers.push(count!.spent);
  }
  expect(ledgers).toEqual([2, Number(!paused)]);
  console.log("MCP_TARGET_OWNERS " + JSON.stringify({
    paused, installed: ownerApps.length, delivered: active.length, receipts: receipts.size, ledgers,
    mask: debit!.readGrantMask, mismatch: refused.status, reuse: paused ? "refused" : "401", requests, approved: false, live: false,
  }));
}
