/**
 * Local integration gate for independent service owners. Only test code
 * can provide handlers. The network policy and data stores are fixtures.
 */
import { DatabaseSync } from "node:sqlite";
import { expect } from "vitest";
import {
  MCP_GROUP_GRANTS_TYPE, MCP_ORIGIN, MCP_READ_LIST_APPS, MCP_READ_RESOLUTION_TYPE, MCP_SERVICE_REVIEW_APPS, federatedToolName, formatMcpReadList,
  nativeMcpName, type McpReadGroup, type Scope,
} from "@admetos/contracts";
import { MCP_READ_REDEMPTIONS_SQL, sqliteMcpReadRedemptions } from "@admetos/sdk/mcp";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import type { AdapterExample } from "./mcp-adapter-fixture.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import { world, type Json } from "./mcp-products-world.js";
import type { TicketFactory } from "./mcp-ticket-fixture.js";

type Read = { name: string; arguments: Json };
type Member = Read & { app: string; tool: string; scopes: Scope[]; source?: AdapterExample };
const auth = (token: string) => ({ token, signal: AbortSignal.timeout(20_000) });
const member = (app: string, tool: string, scope: Scope): Member =>
  ({ app, tool, scopes: [scope], name: federatedToolName(app, tool), arguments: {} });
const anchors = [
  member("drive", "list_files", "drive:read"),
  member("candor", "evidence_list", "drive:app"),
  member("collab", "recent_notifications", "collab:inbox"),
];
const owner = [
  { name: "billing_wallet_summary", arguments: {} },
  { name: "research_catalog_search", arguments: { query: "publish backlinks" } },
];
const agent = ["cards_list_cards", "messaging_peek", "connections_linear_list_linear_issues"]
  .map(name => ({ name, arguments: {} }));

// Every group gets a built-in read. Cover Drive, Candor and Collab
// at least once, then fit up to two independent services per group.
// Three distinct built-ins allow up to three groups on the same key.
// Split evenly across the minimum number of keys. Each key sees at
// most three consecutive groups and therefore no repeated anchor.
function partitions(candidates: Member[]) {
  const n = candidates.length;
  const count = Math.max(Math.ceil(n / 2), Math.ceil((n + anchors.length) / 3));
  const groups = Array.from({ length: count }, (_, i) => [anchors[i % anchors.length]!]);
  [...candidates, ...anchors.slice(count)].forEach((r, i) => groups[i % count]!.push(r));
  const keys = Math.ceil(count / anchors.length);
  const size = Math.floor(count / keys);
  let offset = 0;
  return Array.from({ length: keys }, (_, i) => {
    const width = size + Number(i < count % keys);
    const slice = groups.slice(offset, offset + width);
    offset += width;
    return slice;
  });
}

/** Each factory receives one disposable member mapping and an independent
 * SQLite redemption store. Never supply tenant data or production services. */
export async function exerciseMcpWorkspace(factories: readonly TicketFactory[]) {
  if (factories.length < 1 || factories.length > MCP_READ_LIST_APPS) throw Error("Supply 1–12 private read fixtures");
  return exerciseMcpServiceWorkspace(factories);
}

type WorkspaceService = AdapterExample & {
  /** Inspect a disposable service-owned ledger, e.g. a local PostgreSQL primary. */
  spentTickets?(): Promise<number>;
};
type ServiceFactory = (...args: Parameters<TicketFactory>) => WorkspaceService | Promise<WorkspaceService>;

/** A release may span multiple selections. Never combine their credentials
 * or use a release document as an approval of any user's selection. */
export async function exerciseMcpServiceWorkspace(factories: readonly ServiceFactory[]) {
  if (factories.length < 1 || factories.length > MCP_SERVICE_REVIEW_APPS) throw Error("Supply 1–64 private read fixtures");
  const expanded = factories.length > MCP_READ_LIST_APPS;
  const cleanup: Array<() => void | Promise<void>> = [];
  const products: Member[] = [];
  const stores: Array<() => Promise<number>> = [];
  try {
    const w = await world(false, true, "standard", async identity => {
      const instances: AdapterExample[] = [];
      for (const create of factories) {
        const db = new DatabaseSync(":memory:");
        cleanup.push(() => db.close());
        db.exec(MCP_READ_REDEMPTIONS_SQL);
        const source = await create(identity, sqliteMcpReadRedemptions(db));
        stores.push(async () => {
          const spent = Number(db.prepare("select count(*) as n from admetos_mcp_read_redemptions").get()!.n);
          if (!source.spentTickets) return spent;
          expect(spent).toBe(0);
          return source.spentTickets();
        });
        instances.push(source);
        cleanup.push(() => source.dispose?.());
        const app = source.catalog.appId;
        const tool = source.catalog.mcp.tools[0];
        if (!tool?.access) throw Error("Expected a declared local read");
        products.push({ app, tool: tool.name, scopes: tool.access.scopes,
          name: federatedToolName(app, tool.name), arguments: source.arguments, source });
      }
      return instances;
    });
    cleanup.push(() => { w.sqlite.close(); });
    const sorted = [...products].sort((a, b) => a.app < b.app ? -1 : 1);
    const page = (items: Member[]) => formatMcpReadList({
      principal: "person", rows: items.map(({ name, scopes }) => ({ name, scopes })),
    });
    const lists = [];
    for (let i = 0; i < sorted.length; i += MCP_READ_LIST_APPS) lists.push(page(sorted.slice(i, i + MCP_READ_LIST_APPS)));
    expect(w.combinedReadLists).toEqual(lists);
    if (expanded) expect(() => page(sorted)).toThrow("Invalid MCP read list");
    const grants: string[] = [];
    const send: typeof fetch = (input, init) => {
      const type = new URLSearchParams(String(init?.body)).get("requested_token_type");
      if (type) grants.push(type);
      return w.accountsFetch(input, init);
    };
    const replicas = [w.fresh(true, "credential", send, true, undefined, true),
      w.fresh(true, "off", send, true, undefined, true)];
    let requests = 0, groups = 0, aliases = 0, refusals = 0, debits = 0, exhausted = 0;
    const api = createGatewayClient({
      url: MCP_ORIGIN + "/acme", client: { name: "owner-rehearsal", version: "1" },
      fetch: async (input, init) => replicas[requests++ % 2]!.fetch(new Request(input, init)),
    });
    const receipts = new Map<string, string>();
    const record = (reply: McpReadGroup, names: string[], denied?: string) => {
      if (reply.status !== "returned") throw Error("Read group refused before delivery");
      expect(reply.complete).toBe(!denied);
      expect(reply.outcomes.map(row => row.name)).toEqual(names);
      groups++;
      for (const row of reply.outcomes) {
        expect(receipts.has(row.receipt)).toBe(false);
        receipts.set(row.receipt, row.name);
        if (row.name === denied) {
          expect(row).toEqual({ name: denied, receipt: row.receipt, state: "tool_error" });
          continue;
        }
        if (row.state !== "success") throw Error("An independent read failed for " + row.name);
        const target = products.find(p => p.name === row.name);
        if (target) {
          expect(row.untrustedOutput).toMatchObject({ app: target.app, tool: target.tool });
          expect(row.structuredContent).toEqual(target.source!.expected);
          expect(row.text).toEqual([JSON.stringify(row.structuredContent)]);
        }
      }
    };

    async function hidden(token: string, names: string[]) {
      const before = w.policy.requests.length;
      const result = await api.checkReads({ ...auth(token), names });
      expect(result.reads).toEqual(names.map(name => ({ name, state: "unavailable" })));
      expect(w.policy.requests).toHaveLength(before);
      refusals += names.length;
    }
    const submit = async (path: string, fields: URLSearchParams) => (await w.acme.member.browser.fetch(path, {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: fields.toString(),
    })).text();

    async function authorize(rows: Member[]) {
      const list = formatMcpReadList({ principal: "person", rows: rows.map(({ name, scopes }) => ({ name, scopes })) });
      const exact = JSON.stringify(Object.fromEntries(rows.map(r => [r.name, r.arguments])));
      const key = await issueFixedReads("acme", list, submit, undefined, exact, true);
      const review = await api.prepareReadList({ ...auth(key), principal: "person", list });
      expect(review.complete, JSON.stringify(review.reads.map(r => [r.name, r.state]))).toBe(true);
      return key;
    }

    async function selection(batches: Member[][], lose?: Member) {
      const rows = batches.flat();
      const key = await authorize(rows);
      if (!lose) {
        const available = (await w.list(key)).filter(name => !name.startsWith("admetos_"));
        const expected = rows.flatMap(r => nativeMcpName(r.app, r.tool) ?? []);
        expect(available.sort()).toEqual(expected.sort());
        aliases += expected.filter(name => name.startsWith("D_")).length;
        const outside = expanded ? products.find(p => !rows.includes(p)) : undefined;
        if (expanded) expect(outside).toBeDefined();
        await hidden(key, [agent[1]!.name, owner[0]!.name, "drive_create_folder", ...(outside ? [outside.name] : [])]);
      }
      for (const batch of batches) {
        const names = batch.map(r => r.name);
        const reads = batch.map(({ name, arguments: args }) => ({ name, arguments: args }));
        const before = w.policy.requests.length;
        const budget = await api.checkReadBudget({ ...auth(key), names });
        expect(budget).toMatchObject({ complete: true, fits: true, budget: { mode: "per_tool", spent: [] } });
        expect(w.policy.requests).toHaveLength(before);
        if (lose) lose.source!.withdrawDuringNextRead();
        const start = grants.length;
        const group = await api.readGroup({ ...auth(key), prepared: budget.prepared!, reads, requireAllTickets: true });
        record(group, names, lose?.name);
        expect(grants.slice(start)).toEqual([MCP_READ_RESOLUTION_TYPE, MCP_GROUP_GRANTS_TYPE]);
        expect(w.policy.requests).toHaveLength(before + names.length);
        debits += reads.length;
      }
      await expect(api.checkReadBudget({ ...auth(key), names: [rows[0]!.name] })).rejects.toThrow(/401/);
      exhausted++;
    }

    const form = new URLSearchParams({ org: "acme", name: "Workspace integration", days: "1", selection: "inherit" });
    for (const scope of ["billing:summary", "catalog:call"]) form.append("scope", scope);
    const issued = await w.submit("/mcp-keys", form);
    const ownerToken = /value="(amk_[A-Za-z0-9]+)"/.exec(await issued.text())?.[1];
    if (!ownerToken) throw Error("Missing scoped owner credential");
    for (const [token, forbidden] of [[ownerToken, agent[1]!.name], [w.agent, owner[0]!.name]] as const) {
      const names = [forbidden, ...products.map(p => p.name)];
      for (let i = 0; i < names.length; i += 6) await hidden(token, names.slice(i, i + 6));
    }
    for (const [token, reads] of [[ownerToken, owner], [w.agent, agent]] as const) {
      const names = reads.map(r => r.name);
      const prepared = await api.prepareReads({ ...auth(token), names });
      expect(prepared.complete).toBe(true);
      record(await api.readGroup({ ...auth(token), prepared, reads }), names);
    }
    expect(products.every(p => p.source!.queries() === 0)).toBe(true);
    for (const batches of partitions(products)) await selection(batches);
    expect(products.every(p => p.source!.queries() === 1)).toBe(true);

    // A later withdrawal of one product must leave the built-in sibling
    // intact and withhold all data from the withdrawn query. A complete
    // reservation can still lead to a partial delivery.
    const last = products.at(-1)!;
    const pair = [last, anchors[0]!];
    const held = await authorize(pair);
    const names = pair.map(p => p.name);
    const prepared = await api.prepareReads({ ...auth(held), names });
    expect(prepared.complete).toBe(true);
    const { id } = w.sqlite.prepare("select id from mcpAccessKey where readGrantMask is not null and readGrantsUsed=0")
      .get() as { id: unknown };
    if (typeof id !== "string") throw Error("Expected a second unspent credential");
    await selection([pair], last);
    expect(last.source!.queries()).toBe(2);

    // This second, unspent credential has its own pre-withdrawal guards.
    // The live list must refuse the entire pair before policy or debit.
    const reads = pair.map(({ name, arguments: args }) => ({ name, arguments: args }));
    const old = await api.readGroup({ ...auth(held), prepared, reads, requireAllTickets: true });
    expect(old).toMatchObject({ status: "refused", reason: "confirmation", complete: false });
    const stopped = await api.checkReadBudget({ ...auth(held), names });
    expect(stopped).toMatchObject({ complete: false, fits: false });
    expect(stopped.prepared).toBeUndefined();
    const sibling = await api.checkReadBudget({ ...auth(held), names: [anchors[0]!.name] });
    expect(sibling).toMatchObject({ complete: true, fits: true, budget: { mode: "per_tool", spent: [] } });
    expect(w.sqlite.prepare("select readGrantsUsed as n from mcpAccessKey where id=?").get(id)).toEqual({ n: 0 });
    await w.acme.member.browser.post("/mcp-keys/revoke", { key: id });
    await expect(api.prepareReads({ ...auth(held), names })).rejects.toThrow(/401/);
    expect(last.source!.queries()).toBe(2);
    const redemptions = await Promise.all(stores.map(count => count()));
    expect(redemptions).toEqual(products.map(p => p === last ? 2 : 1));
    const calls = w.seen.filter(r => r.method === "tools/call");
    const distinct = new Set(calls.map(r => r.app));
    expect(distinct.size).toBe(8 + products.length);
    expect(calls.every(r => r.org === w.acme.id && r.permit.purpose === "call" && r.permit.effect === "read")).toBe(true);
    expect(calls.filter(r => r.permit.purpose === "call" && r.permit.singleUse)).toHaveLength(debits);
    expect(calls).toHaveLength(receipts.size);
    expect(new Set(calls.map(r => r.receipt))).toEqual(new Set(receipts.keys()));
    for (const { app, receipt, permit } of calls) {
      if (!receipt || permit.purpose !== "call") throw Error("Missing product receipt");
      expect(receipts.get(receipt)).toBe(federatedToolName(app, permit.tool));
    }
    expect(w.policy.requests).toHaveLength(receipts.size);
    const audited = w.sqlite.prepare(`select target as app, json_extract(detail,'$.tool') as tool,
      json_extract(detail,'$.readGrantSlot') as slot from auditLog where action='token.exchanged'
      and outcome='success' and json_extract(detail,'$.purpose')='call'`)
      .all() as { app: string; tool: string; slot: number | null }[];
    expect(audited.map(row => federatedToolName(row.app, row.tool)).sort()).toEqual([...receipts.values()].sort());
    expect(audited.filter(r => r.slot !== null)).toHaveLength(debits);
    return {
      ...(expanded ? { format: "admetos.workspace-check/v2", lists: lists.length } : { format: "admetos.workspace-check/v1" }),
      products: distinct.size, added: products.length,
      groups, decisions: receipts.size, delivered: receipts.size - 1, withdrawn: 1, hidden: refusals,
      debits, exhausted, aliases, stopped: 1, revoked: 1, clientRequests: requests, live: false, approved: false,
    };
  } finally {
    const failures: unknown[] = [];
    for (const dispose of cleanup.reverse()) {
      try { await dispose(); } catch (e) { failures.push(e); }
    }
    if (failures.length) throw Error("Workspace fixture cleanup failed");
  }
}
