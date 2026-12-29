import { expect } from "vitest";
import { formatMcpReadList, MCP_ACCESS_KEY_CLIENT } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { org, register, type Env } from "@admetos/accounts/test/helpers.js";
import type { fixture } from "../workerd/fixture.js";
import { recordApps } from "../workerd/stack.mjs";

type Workspace = Awaited<ReturnType<typeof org>>;
type Stack = Awaited<ReturnType<typeof fixture>>;

export async function installRecordWorkers(env: Env, acme: Workspace, registration: (app: string) => unknown,
  independent: readonly string[] = recordApps) {
  const { browser } = acme.owner;
  for (const app of independent) {
    await register(env, registration(app));
    // Use the actual org installation form including its authority review.
    const page = await browser.fetch("/install?app=" + app);
    expect(page.status).toBe(200);
    const digest = /name="digest" value="([^"]+)"/.exec(await page.text())?.[1];
    if (!digest) throw Error("Missing installation review");
    const result = await browser.post("/install", { app, organizationId: acme.id, digest });
    expect(result.status).toBe(303);
  }
}

/** Use the same twelve deployments and exact inputs with separate
 * disposable keys. No simulation of budget, dispatch or redemption. */
async function ticketPlans(stack: Stack, acme: Workspace, url: string, paused: boolean, list: string,
  exact: string, reads: { name: string; arguments: { id: string } }[]) {
  const db = await stack.db("accounts");
  const ledgers = async () => (await db.prepare(
    "select readGrantsUsed as used, readGrantMask as mask from mcpAccessKey where readGrantLimit=12 order by readGrantsUsed",
  ).all<{ used: number; mask: number }>()).results;
  const totals: { used: number; mask: number }[] = [];
  const delivered = new Map(recordApps.map(app => [app, 0]));
  const receipts = new Set<string>();
  const attempts = paused ? [false] : [false, true];
  for (const { snapshot, competing } of [false, true].flatMap(snapshot => attempts.map(competing => ({ snapshot, competing })))) {
    const marker = snapshot ? "MCP_PLAN_SNAPSHOT " : "MCP_TICKET_PLAN ";
    const before = receipts.size;
    const token = await stack.fixedRead(acme.member.browser, "acme", list, undefined, exact, true);
    const auth = () => ({ token, signal: AbortSignal.timeout(30_000) });
    let requests = 0;
    const api = createGatewayClient({ url, client: { name: "ticket-list", version: "1" },
      fetch: (input, init) => requests++ % 2 ? stack.replica(input, init) : stack.send("mcp", String(input), init) });
    const inspect = { ...auth(), principal: "person" as const, list };
    const report = await (snapshot ? api.prepareTicketPlan(inspect) : api.prepareTicketList(inspect));
    expect(requests).toBe(snapshot ? 1 : 2);
    if (snapshot) expect(report).toMatchObject({
      readCheck: 4, checkedGroups: 1, plan: { requests: 1, rateUnits: 2, productListings: 12 },
    });
    const control = { paused, competing, checks: requests };
    if (paused) {
      expect(report).toMatchObject({ complete: false, ticketIssue: "checks" });
      expect(report).not.toHaveProperty("prepared");
      expect(() => api.reviewReadPlan({ report, reads })).toThrow(TypeError);
      totals.push({ used: 0, mask: 0 });
      expect(await ledgers()).toEqual(totals);
      console.log(marker + JSON.stringify({ ...control, requests, groups: 0, successes: 0, spent: 0 }));
      continue;
    }
    expect(report).toMatchObject({ complete: true, ticketMode: "per_tool" });
    const plan = api.reviewReadPlan({ report, reads, requireAllTickets: true,
      limits: { maxMixedGroups: 4, maxParallelGroups: competing ? 1 : 2, maxInFlightReads: 6 } });
    expect(plan).toMatchObject({ requireAllTickets: true, requests: 4, waveCount: competing ? 4 : 2 });
    const charged: number[] = [];
    if (competing) {
      const rival = createGatewayClient({ url, client: { name: "competing", version: "1" }, fetch: stack.replica });
      const index = plan.groups[1]!.reads[0]!;
      const read = reads[index]!;
      const prepared = await rival.prepareReads({ ...auth(), names: [read.name] });
      const winner = await rival.readPrepared({ ...auth(), prepared, reads: [read] });
      expect(winner.complete).toBe(true);
      charged.push(index);
    }
    const run = await api.runReadPlan({ ...auth(), plan });
    expect(run).toMatchObject({ status: competing ? "stopped" : "complete", wavesStarted: 2,
      requestsStarted: competing ? 2 : 4, successes: competing ? 3 : 12 });
    if (competing) expect(run.groups).toMatchObject([
      { status: "returned" }, { status: "refused", reason: "tickets" }, { status: "not_started" }, { status: "not_started" },
    ]);
    for (const group of run.groups) {
      if (group.status !== "returned") continue;
      for (const item of group.outcomes) {
        const index = reads.findIndex(r => r.name === item.name);
        const app = recordApps[index]!;
        expect(item).toMatchObject({
          state: "success", untrustedOutput: { app, tool: "get_record" }, structuredContent: { title: "Title " + app },
        });
        receipts.add(item.receipt);
        charged.push(index);
      }
    }
    expect(JSON.stringify(run)).not.toContain("Other tenant");
    expect(receipts.size - before).toBe(competing ? 3 : 12);
    await expect(api.runReadPlan({ ...auth(), plan })).rejects.toThrow(TypeError);
    expect(requests).toBe(control.checks + run.requestsStarted);
    const mask = charged.reduce((sum, i) => sum | 1 << i, 0);
    totals.push({ used: charged.length, mask });
    totals.sort((a, b) => a.used - b.used);
    expect(await ledgers()).toEqual(totals);
    for (const index of charged) {
      const app = recordApps[index]!;
      delivered.set(app, delivered.get(app)! + 1);
    }
    console.log(marker + JSON.stringify({ ...control, requests, groups: run.requestsStarted,
      successes: run.successes, spent: charged.length }));
  }
  return { delivered, ledgers, totals };
}

export async function exerciseRecordWorkers(stack: Stack, acme: Workspace, env: Env, gateway: string, paused: boolean) {
  const issuer = env.config.ISSUER;
  const { id: user, browser } = acme.member;
  const version = env.sqlite.prepare(
    'select version from "membershipVersion" where "organizationId"=? and "userId"=?',
  ).get(acme.id, user) as { version: number } | undefined;
  const active = recordApps.slice(0, paused ? -1 : undefined);
  const missing = active.at(-1)!;
  for (const app of recordApps) {
    const db = await stack.db(app);
    for (const [orgId, local] of [[acme.id, "main"], ["org_neighbor", "other"]] as const) {
      await db.batch([
        db.prepare("insert into workspace_links values (?,?,?,?)").bind(issuer, app, orgId, local),
        db.prepare("insert into actor_links values (?,'person',?,'actor-1')").bind(local, user),
        db.prepare(`insert into local_links (grant_id,issuer,app_id,org_id,kind,subject,client_id,workspace_id,
          actor_id,role,membership_version,active,get_record) values (?,?,?,?,'person',?,?,?,'actor-1','member',?,1,1)`)
          .bind(local, issuer, app, orgId, user, MCP_ACCESS_KEY_CLIENT, local, version?.version ?? null),
        db.prepare("insert into records values (?,'same-id',?)").bind(local, local === "main" ? "Title " + app : "Other tenant"),
        db.prepare("insert into record_access values (?,?,'same-id',0)").bind(local, local),
      ]);
    }
  }
  const name = (app: string) => app + "_get_record";
  const args = { id: "same-id" };
  const list = formatMcpReadList({
    principal: "person", rows: recordApps.map(app => ({ name: name(app), scopes: ["context:read"] })),
  });
  const exact = JSON.stringify(Object.fromEntries(recordApps.map(app => [name(app), args])));
  const url = gateway + "/acme";
  const trials = await ticketPlans(stack, acme, url, paused, list, exact, recordApps.map(app => ({ name: name(app), arguments: args })));
  await (await stack.db(missing)).prepare(`create trigger withdraw after insert on admetos_mcp_read_redemptions begin
    update local_links set active=0, revision=revision+1 where grant_id='main';
  end`).run();
  const token = await stack.fixedRead(browser, "acme", list, undefined, exact, true);
  const auth = () => ({ token, signal: AbortSignal.timeout(30_000) });
  let requests = 0;
  const api = createGatewayClient({
    client: { name: "private-record-trial", version: "1" }, url,
    fetch: (input, init) => requests++ % 2 ? stack.replica(input, init) : stack.send("mcp", String(input), init),
  });
  const preparation = await api.prepareReadList({ ...auth(), list, principal: "person" });
  expect(preparation.complete, JSON.stringify(preparation.reads.map(r => [r.name, r.state]))).toBe(!paused);
  if (paused) expect(preparation.reads.at(-1)).toMatchObject({ name: name(recordApps.at(-1)!), state: "unavailable" });
  let deliveries = 0;
  const receipts = new Set<string>();
  for (let i = 0; i < active.length; i += 3) {
    const batch = active.slice(i, i + 3);
    const names = batch.map(name);
    const budget = await api.checkReadBudget({ ...auth(), names });
    expect(budget).toMatchObject({ complete: true, fits: true, budget: { mode: "per_tool", spent: [] } });
    const result = await api.readGroup({
      ...auth(), prepared: budget.prepared!, reads: names.map(n => ({ name: n, arguments: args })), requireAllTickets: true,
    });
    if (result.status !== "returned") throw Error("Read group refused " + result.reason);
    expect(result.complete).toBe(!batch.includes(missing));
    expect(result.outcomes.map(o => o.name)).toEqual(names);
    for (const [index, item] of result.outcomes.entries()) {
      const app = batch[index]!;
      receipts.add(item.receipt);
      if (app === missing) {
        expect(item).toEqual({ name: name(app), receipt: item.receipt, state: "tool_error" });
      } else {
        expect(item).toMatchObject({
          state: "success", untrustedOutput: { app, tool: "get_record" }, structuredContent: { title: "Title " + app },
        });
        deliveries++;
      }
    }
    expect(JSON.stringify(result)).not.toContain("Other tenant");
  }
  expect(receipts.size).toBe(active.length);
  expect(deliveries).toBe(active.length - 1);
  const ledgers = await trials.ledgers();
  expect(ledgers).toEqual([...trials.totals, { used: active.length, mask: (1 << active.length) - 1 }]);
  for (const app of recordApps) {
    const db = await stack.db(app);
    const count = await db.prepare("select count(*) as used from admetos_mcp_read_redemptions").first();
    expect(count).toEqual({ used: trials.delivered.get(app)! + Number(active.includes(app)) });
  }
  console.log("MCP_TARGET_RECORDS " + JSON.stringify({
    paused, installed: recordApps.length, active: active.length, delivered: deliveries, receipts: receipts.size,
    mask: ledgers.at(-1)!.mask, withdrawn: 1, requests, approved: false, live: false,
  }));
}
