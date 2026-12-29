import { expect, it } from "vitest";
import { base64url } from "jose";
import { MCP_GROUP_GRANTS_TYPE, MCP_ORIGIN, McpGroupGrantsRequest, canonicalJson } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { decodeMcpGroupGrants } from "@admetos/sdk/mcp-wire";
import { world } from "./mcp-products-world.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import { oauthHost } from "../workerd/oauth.js";

type World = Awaited<ReturnType<typeof world>>;
const holders = ["key", "oauth", "agent", "pool"] as const;
type Holder = (typeof holders)[number];
const names = ["drive_list_files", "drive_search_files"];
const reads = [{ name: names[0]! }, { name: names[1]!, arguments: { query: "fixture" } }];
const list = "admetos.read-list/v1 person\ndrive_list_files drive:read\ndrive_search_files drive:read\n";
const exact = JSON.stringify({ drive_list_files: {}, drive_search_files: { query: "fixture" } });
const auth = (token: string) => ({ token, signal: AbortSignal.timeout(12_000) });

async function issue(w: World, kind: Holder | "unmetered", count = 2, listText = list, inputs = exact, issueTogether?: true) {
  if (kind === "agent") return w.mintRead(listText.replace(" person", " agent"), inputs, 120, true, issueTogether);
  if (kind === "oauth") {
    const host = await oauthHost({ async send(_, url, init) { return w.publicIssuer(url, init); } },
      w.acme.owner.browser, "acme", undefined, listText, inputs, undefined, issueTogether);
    return host.current;
  }
  return issueFixedReads("acme", listText, async (p, f) => (await w.submit(p, f)).text(),
    kind === "pool" ? count : undefined, inputs, kind === "key" ? true : undefined, issueTogether);
}

function client(w: World, send = w.accountsFetch, groups = true, combined = true) {
  const gw = w.fresh(true, "credential", send, combined, undefined, groups);
  return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "ticket-group", version: "1" },
    fetch: async (input, init) => gw.fetch(new Request(input, init)) });
}
const calls = (w: World) => w.seen.filter(r => r.method === "tools/call");
function group(init?: RequestInit) {
  const params = new URLSearchParams(String(init?.body));
  if (params.get("requested_token_type") !== MCP_GROUP_GRANTS_TYPE) return;
  return McpGroupGrantsRequest.parse(JSON.parse(params.get("admetos_mcp")!));
}

it.each(holders)("requires a complete private grant set for %s", async kind => {
  const w = await world(false, true);
  try {
    const token = await issue(w, kind);
    const requests: McpGroupGrantsRequest[] = [];
    const api = client(w, (input, init) => {
      const request = group(init);
      if (request) requests.push(request);
      return w.accountsFetch(input, init);
    });
    const initial = await api.checkReadBudget({ ...auth(token), names });
    expect(initial.fits).toBe(true);
    const result = await api.readGroup({ ...auth(token), prepared: initial.prepared!, reads, requireAllTickets: true });
    expect(result).toMatchObject({ status: "returned", complete: true, outcomes: names.map(name => ({ name, state: "success" })) });
    expect(requests.map(r => r.requireAllTickets)).toEqual([true]);
    expect(w.policy.requests).toHaveLength(2);
    expect(calls(w)).toHaveLength(2);
    for (const call of calls(w)) expect(call.permit).toMatchObject({ purpose: "call", singleUse: true });
    if (kind === "pool" || kind === "key") await expect(api.checkReadBudget({ ...auth(token), names })).rejects.toThrow(/401/);
    else expect(await api.checkReadBudget({ ...auth(token), names })).toMatchObject({
      complete: true, fits: false, budget: { mode: "per_tool", spent: names },
    });
  } finally { w.sqlite.close(); }
}, 30_000);

it.each(holders)("spends no other %s ticket if a competing read wins after policy and before issuer debit", async kind => {
  const w = await world(false, true);
  try {
    const token = await issue(w, kind);
    const other = client(w, w.accountsFetch, false, false);
    const last = await other.prepareReads({ ...auth(token), names: names.slice(1) });
    const snapshots: number[] = [];
    let winner = false;
    const api = client(w, async (input, init) => {
      const grant = group(init);
      if (!grant) return w.accountsFetch(input, init);
      snapshots.push(w.policy.requests.length);
      winner = (await other.readPrepared({ ...auth(token), prepared: last, reads: reads.slice(1) })).complete;
      return w.accountsFetch(input, init);
    });
    const prepared = await api.prepareReads({ ...auth(token), names });
    const submit = () => api.readGroup({ ...auth(token), prepared, reads, requireAllTickets: true });
    expect(await submit()).toMatchObject({ status: "refused", complete: false, reason: "tickets" });
    expect(winner).toBe(true);
    expect(snapshots).toEqual([2]);
    expect(calls(w)).toHaveLength(1);
    // A subsequent live check catches the same shortage before policy.
    expect(await submit()).toMatchObject({ status: "refused", complete: false, reason: "tickets" });
    expect(w.policy.requests).toHaveLength(3);
    expect(snapshots).toEqual([2]);
    const remaining = await other.checkReadBudget({ ...auth(token), names: names.slice(0, 1) });
    expect(remaining.fits).toBe(true);
    expect((await other.readPrepared({ ...auth(token), prepared: remaining.prepared!, reads: reads.slice(0, 1) })).complete).toBe(true);
    expect(calls(w)).toHaveLength(2);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each(["separate", "unmetered", "capacity"] as const)("refuses %s before policy without an individual fallback", async mode => {
  const w = await world(false, true);
  try {
    const token = await issue(w, mode === "unmetered" ? mode : "pool", mode === "capacity" ? 1 : 2);
    let grants = 0;
    const api = client(w, (input, init) => {
      if (group(init)) grants++;
      return w.accountsFetch(input, init);
    }, mode !== "separate", false);
    const prepared = await api.prepareReads({ ...auth(token), names });
    const result = await api.readGroup({ ...auth(token), prepared, reads, requireAllTickets: true });
    expect(result).toMatchObject({ status: "refused", complete: false, reason: "tickets" });
    expect(w.policy.requests).toHaveLength(0);
    expect(calls(w)).toHaveLength(0);
    expect(grants).toBe(0);
    expect((await api.checkReadBudget({ ...auth(token), names: names.slice(0, 1) })).fits).toBe(true);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each(["lost", "missing", "mixed"] as const)("treats a %s private reply after debit as wholly unconfirmed", async fault => {
  const w = await world(false, true);
  try {
    const token = await issue(w, "oauth");
    let groups = 0;
    const api = client(w, async (input, init) => {
      const response = await w.accountsFetch(input, init);
      if (!group(init)) return response;
      groups++;
      const body = await response.json() as { access_token: string };
      if (fault === "lost") throw Error("Reply lost");
      const row = decodeMcpGroupGrants(body.access_token);
      if (fault === "missing") delete row.requireAllTickets;
      else row.entries[1] = null;
      const head = { ...row, entries: row.entries.map(e => e?.scope ?? null) };
      const wire = [base64url.encode(canonicalJson(head)), ...row.entries.map(e => e?.access_token ?? "")].join("~");
      return Response.json({ ...body, access_token: wire });
    });
    const prepared = await api.prepareReads({ ...auth(token), names });
    const result = await api.readGroup({ ...auth(token), prepared, reads, requireAllTickets: true });
    expect(result).toMatchObject({ status: "returned", complete: false,
      outcomes: names.map(name => ({ name, state: "unconfirmed" })) });
    expect(groups).toBe(1);
    expect(w.policy.requests).toHaveLength(2);
    expect(calls(w)).toHaveLength(0);
    expect(await api.checkReadBudget({ ...auth(token), names })).toMatchObject({
      fits: false, budget: { mode: "per_tool", spent: names },
    });
  } finally { w.sqlite.close(); }
}, 30_000);

it("advertises the constraint consistently in the live list and description for personal and agent hosts", async () => {
  const w = await world(false, true);
  try {
    for (const token of [await issue(w, "agent"), await issue(w, "key")]) {
      for (const enabled of [true, false]) {
        const api = client(w, w.accountsFetch, enabled);
        const hello = await api.request({ ...auth(token), id: 0, method: "server/discover", params: {} });
        expect(hello.result).toMatchObject({ instructions: expect.stringContaining(enabled
          ? "admetos_read_group with requireAllTickets true" : "This gateway cannot issue every ticket together") });
        const list = await api.request({ ...auth(token), id: 1, method: "tools/list", params: {} });
        const detail = await api.request({ ...auth(token), id: 2, method: "tools/call",
          params: { name: "admetos_describe", arguments: { name: "admetos_read_group" } } });
        for (const reply of [list, detail]) {
          expect(reply.result).toBeDefined();
          const text = JSON.stringify(reply.result);
          expect(text).toContain("admetos_read_group");
          expect(text.includes("requireAllTickets")).toBe(enabled);
        }
      }
    }
    expect(w.policy.requests).toHaveLength(0);
    expect(calls(w)).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each(holders)("admits one of two overlapping %s groups and leaves the unmatched ticket usable", async kind => {
  const w = await world(false, true);
  try {
    const extra = { name: "candor_evidence_list" };
    const all = [extra, ...reads];
    const token = await issue(w, kind, 3, list.replace("person\n", "person\ncandor_evidence_list drive:app\n"),
      JSON.stringify({ [extra.name]: {}, ...JSON.parse(exact) }));
    // Both calls must reach private exchange with fresh policy decisions
    // before either is allowed to compete for the primary ledger.
    let waiting = 0;
    let resume!: () => void;
    const both = new Promise<void>(resolve => { resume = resolve; });
    const send: typeof fetch = async (input, init) => {
      if (group(init)) {
        if (++waiting === 2) resume();
        await both;
      }
      return w.accountsFetch(input, init);
    };
    const a = client(w, send), b = client(w, send, true, false);
    const run = async (api: typeof a, start: number) => {
      const pair = all.slice(start, start + 2);
      const prepared = await api.prepareReads({ ...auth(token), names: pair.map(r => r.name) });
      return api.readGroup({ ...auth(token), prepared, reads: pair, requireAllTickets: true });
    };
    const results = await Promise.all([run(a, 0), run(b, 1)]);
    expect(waiting).toBe(2);
    expect(results.filter(r => r.complete)).toHaveLength(1);
    expect(results.find(r => !r.complete)).toMatchObject({ status: "refused", reason: "tickets" });
    expect(calls(w)).toHaveLength(2);
    const unmatched = [all[results[0]!.complete ? 2 : 0]!];
    const left = await b.checkReadBudget({ ...auth(token), names: unmatched.map(r => r.name) });
    expect(left.fits).toBe(true);
    const last = await b.readPrepared({ ...auth(token), prepared: left.prepared!, reads: unmatched });
    expect(last.complete).toBe(true);
    expect(calls(w)).toHaveLength(3);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each(holders)("stops a stale %s ticket plan after one competing read and preserves the other ticket", async kind => {
  const w = await world(false, true);
  try {
    const token = await issue(w, kind);
    const api = client(w);
    const principal: "agent" | "person" = kind === "agent" ? "agent" : "person";
    const input = { ...auth(token), principal, list: list.replace(" person", " " + principal) } as const;
    const report = await api.prepareTicketList(input);
    expect(report).toMatchObject({ complete: true, ticketMode: kind === "pool" ? "shared" : "per_tool" });
    const plan = api.reviewReadPlan({ report, reads, requireAllTickets: true });
    const other = client(w, w.accountsFetch, false, false);
    const winner = await other.prepareReads({ ...auth(token), names: names.slice(1) });
    expect((await other.readPrepared({ ...auth(token), prepared: winner, reads: reads.slice(1) })).complete).toBe(true);
    const result = await api.runReadPlan({ ...auth(token), plan });
    expect(result).toMatchObject({ status: "stopped", requestsStarted: 1, successes: 0, groups: [{ status: "refused", reason: "tickets" }] });
    await expect(api.runReadPlan({ ...auth(token), plan })).rejects.toThrow(TypeError);
    expect(await api.prepareTicketList(input)).toMatchObject({
      complete: false, ticketIssue: kind === "pool" ? "insufficient" : "spent",
    });
    expect((await other.checkReadBudget({ ...auth(token), names: names.slice(0, 1) })).fits).toBe(true);
    expect(calls(w)).toHaveLength(1);
    expect(w.policy.requests).toHaveLength(1);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each(["key", "agent", "oauth"] as const)("enforces the required %s group across both issuance paths and the SDK", async kind => {
  const w = await world(false, true);
  try {
    const api = client(w);
    const extra = { name: "candor_evidence_list" };
    const triple = [...reads, extra];
    const selected = list.replace("person\n", "person\ncandor_evidence_list drive:app\n");
    const token = await issue(w, kind, 3, selected, JSON.stringify({ [extra.name]: {}, ...JSON.parse(exact) }), true);
    const principal = kind === "agent" ? "agent" : "person";
    const inspect = (text: string) => api.prepareTicketList({ ...auth(token), principal, list: text.replace(" person", " " + principal) });
    const subset = await api.checkReadBudget({ ...auth(token), names });
    expect(subset).toMatchObject({ complete: true, fits: false, budget: { mode: "per_tool", spent: [], requiredGroup: "incomplete" } });
    expect(subset).not.toHaveProperty("prepared");
    expect(JSON.stringify(subset)).not.toContain(extra.name);
    expect(await inspect(list)).toMatchObject({ complete: false, ticketIssue: "group_incomplete" });
    const prepared = await api.prepareReads({ ...auth(token), names });
    expect(await api.readGroup({ ...auth(token), reads, prepared, requireAllTickets: true }))
      .toMatchObject({ status: "refused", reason: "tickets" });
    expect(w.policy.requests).toHaveLength(0);
    const separate = client(w, w.accountsFetch, false, false);
    const unavailable = await separate.checkReadBudget({ ...auth(token), names: triple.map(r => r.name) });
    expect(unavailable).toMatchObject({
      complete: true, fits: false, groupUnavailable: true, budget: { mode: "per_tool", spent: [], requiredGroup: 3 },
    });
    expect(unavailable).not.toHaveProperty("prepared");
    const blocked = await separate.prepareTicketList({ ...auth(token), principal, list: selected.replace(" person", " " + principal) });
    expect(blocked).toMatchObject({ complete: false, ticketIssue: "group_unavailable" });
    expect(w.policy.requests).toHaveLength(0);
    for (const host of [api, separate]) {
      const single = await host.prepareReads({ ...auth(token), names: names.slice(0, 1) });
      expect((await host.readPrepared({ ...auth(token), reads: reads.slice(0, 1), prepared: single })).complete).toBe(false);
      const full = await host.prepareReads({ ...auth(token), names: triple.map(r => r.name) });
      // A complete membership list alone cannot opt in to a whole-group debit.
      expect((await host.readGroup({ ...auth(token), reads: triple, prepared: full })).complete).toBe(false);
    }
    expect(calls(w)).toHaveLength(0);
    const report = await inspect(selected);
    expect(report).toMatchObject({ complete: true, requiredGroup: 3, ticketMode: "per_tool" });
    expect(() => api.reviewReadPlan({ report, reads })).toThrow(TypeError);
    const plan = api.reviewReadPlan({ report, reads: triple.reverse(), limits: { maxMixedGroups: 1 } });
    expect(plan).toMatchObject({ requests: 1, requiredGroup: 3, requireAllTickets: true });
    const run = await api.runReadPlan({ ...auth(token), plan });
    expect(run).toMatchObject({ status: "complete", successes: 3, requestsStarted: 1 });
    expect(calls(w)).toHaveLength(3);
    const events = w.sqlite.prepare(`select detail from auditLog where action='token.exchanged'
      and outcome='success' and json_extract(detail,'$.purpose')='call'`).pluck().all();
    expect(events).toHaveLength(3);
    for (const event of events) expect(JSON.parse(String(event))).toMatchObject({ issueTogether: true });
  } finally { w.sqlite.close(); }
}, 30_000);
