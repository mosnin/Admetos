import { expect, it } from "vitest";
import { base64url } from "jose";
import { MCP_GROUP_GRANTS_TYPE, MCP_ORIGIN, McpGroupGrantsRequest, canonicalJson } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { MCP_READ_RESOLUTION_TYPE, McpTicketResolutionRequest, type McpTicketResolutionEnvelope } from "@admetos/contracts";
import {
  decodeMcpGroupGrants, decodeMcpReadResolution, decodeMcpTicketResolution, encodeMcpReadResolution, encodeMcpTicketResolution,
} from "@admetos/sdk/mcp-wire";
import { world } from "./mcp-products-world.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import { connectGatewayOAuth } from "@admetos/sdk/mcp-oauth";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { approveScopes, oauthHost } from "../workerd/oauth.js";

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

const planInput: Record<string, Record<string, unknown>> = {
  candor_access_requests_list: {}, candor_answers_search: { query: "example" }, candor_disclosures_list: {},
  candor_evidence_list: {}, candor_review_list: {}, drive_list_files: {}, drive_search_files: { query: "fixture" },
};
const planNames = Object.keys(planInput).sort();
const planList = ["admetos.read-list/v1 person", ...planNames.map(n =>
  n + (n.startsWith("candor_") ? " drive:app" : " drive:read")), ""].join("\n");
const planReads = planNames.map(name => ({ name, arguments: planInput[name]! }));
const planLimits = { maxMixedGroups: 3, maxParallelGroups: 1 };

it.each(holders)("checks and dispatches one seven-read decision with %s", async kind => {
  const w = await world(false, true);
  try {
    const token = await issue(w, kind, 7, planList, JSON.stringify(planInput));
    const bodies: string[] = [];
    const api = client(w, (input, init) => {
      if (String(input).endsWith("/mcp/apps")) bodies.push(String(init?.body));
      return w.accountsFetch(input, init);
    }, true, false);
    const principal = kind === "agent" ? "agent" : "person";
    const report = await api.prepareTicketPlan({ ...auth(token), list: planList.replace(" person", " " + principal), principal });
    expect(report).toMatchObject({ complete: true, readCheck: 4, ticketMode: kind === "pool" ? "shared" : "per_tool",
      checkedGroups: 1, plan: { rateUnits: 2, requests: 1, ticketReads: planNames } });
    expect(bodies).toHaveLength(1);
    expect(JSON.parse(bodies[0]!)).toMatchObject({ v: 2, reads: planNames });
    expect(bodies[0]).not.toMatch(/query|arguments|fixture|sha256:|amk_/);
    expect(calls(w)).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
    const plan = api.reviewReadPlan({ report, reads: planReads, limits: planLimits });
    expect(plan).toMatchObject({ requireAllTickets: true, requests: 3 });
    const run = await api.runReadPlan({ ...auth(token), plan });
    expect(run).toMatchObject({ status: "complete", successes: 7, requestsStarted: 3 });
    expect(calls(w)).toHaveLength(7);
    if (kind !== "pool" && kind !== "key") {
      const later = await api.checkTicketPlan({ ...auth(token), names: planNames });
      expect(later).toMatchObject({ complete: true, fits: false, mode: "per_tool" });
      expect(Object.keys(later).sort()).toEqual(["complete", "fits", "mode", "readCheck", "reads"]);
    }
  } finally { w.sqlite.close(); }
}, 30_000);

it.each(holders)("rechecks a seven-read %s decision after a competing debit", async kind => {
  const w = await world(false, true);
  try {
    const token = await issue(w, kind, 7, planList, JSON.stringify(planInput));
    const api = client(w);
    const principal = kind === "agent" ? "agent" : "person";
    const report = await api.prepareTicketPlan({ ...auth(token), list: planList.replace(" person", " " + principal), principal });
    const plan = api.reviewReadPlan({ report, reads: planReads, limits: planLimits });
    const index = plan.groups[0]!.reads[0]!;
    const other = client(w, w.accountsFetch, false, false);
    const prepared = await other.prepareReads({ ...auth(token), names: [planNames[index]!] });
    expect((await other.readPrepared({ ...auth(token), prepared, reads: [planReads[index]!] })).complete).toBe(true);
    const fresh = await api.checkTicketPlan({ ...auth(token), names: planNames });
    expect(fresh).toMatchObject({ complete: true, fits: false });
    const run = await api.runReadPlan({ ...auth(token), plan });
    if (kind === "pool") {
      // This decision never reserved all seven. Earlier complete groups
      // can run. The last group cannot consume a partial pool.
      const last = plan.groups.at(-1)!.reads.length;
      expect(run).toMatchObject({ status: "stopped", successes: 7 - last, requestsStarted: 3 });
      expect(run.groups.at(-1)).toMatchObject({ status: "refused", reason: "tickets" });
      expect(calls(w)).toHaveLength(8 - last);
    } else {
      expect(run).toMatchObject({ status: "stopped", successes: 0, requestsStarted: 1,
        groups: [{ status: "refused", reason: "tickets" }, { status: "not_started" }, { status: "not_started" }] });
      expect(calls(w)).toHaveLength(1);
    }
    const survivor = plan.groups.at(-1)!.reads[0]!;
    expect((await other.checkReadBudget({ ...auth(token), names: [planNames[survivor]!] })).fits).toBe(true);
    await expect(api.runReadPlan({ ...auth(token), plan })).rejects.toThrow(TypeError);
  } finally { w.sqlite.close(); }
}, 30_000);

it("separates shared balances six and seven with one live check and withholds incomplete decisions", async () => {
  const w = await world(false, true);
  try {
    const api = client(w);
    const paired = [await issue(w, "pool", 6, planList, JSON.stringify(planInput)),
      await issue(w, "pool", 7, planList, JSON.stringify(planInput))];
    for (const [index, token] of paired.entries()) {
      const split = await api.prepareTicketList({ ...auth(token), principal: "person", list: planList });
      expect(split).toMatchObject({ complete: false, ticketIssue: "shared_split" });
      const result = await api.checkTicketPlan({ ...auth(token), names: planNames });
      expect(result).toMatchObject({ complete: true, mode: "shared", fits: index === 1 });
      expect(Object.keys(result).sort()).toEqual(["complete", "fits", "mode", "readCheck", "reads"]);
      const fewer = await api.checkTicketPlan({ ...auth(token), names: ["drive_missing", ...planNames.slice(1)] });
      expect(fewer).toMatchObject({ complete: false, fits: false });
      expect(fewer.reads[0]).toEqual({ name: "drive_missing", state: "unavailable" });
    }
    const unmetered = await issue(w, "unmetered", 7, planList, JSON.stringify(planInput));
    expect(await api.prepareTicketPlan({ ...auth(unmetered), list: planList, principal: "person" }))
      .toMatchObject({ complete: false, ticketIssue: "unmetered" });
    expect(calls(w)).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it("refuses stale or inconsistent plan replies before either window and keeps the wide POST private", async () => {
  const w = await world(false, true);
  try {
    const token = await issue(w, "pool", 100, planList, JSON.stringify(planInput));
    let fault = "", attempts = 0;
    let first: Request | undefined, replay: unknown;
    const api = client(w, async (input, init) => {
      const reply = await w.accountsFetch(input, init);
      if (!String(input).endsWith("/mcp/apps")) return reply;
      attempts++;
      first ??= new Request(input, init);
      const data = await reply.json() as Record<string, unknown> & { check: { request: string; plan: unknown } };
      if (!fault) replay = data;
      if (fault === "earlier") return Response.json(replay);
      if (fault === "missing") delete data.apps;
      if (fault === "v1") data.selection = 1;
      if (fault === "workspace") data.org = { id:"wrong", slug:"acme" };
      if (fault === "targets") data.targets = ["drive"];
      if (fault === "no approvals") data.apps = [];
      if (fault === "mode") data.check.plan = { mode:"per_tool", fits:true };
      if (fault === "count") data.check.plan = { mode:"shared", fits:true, available:7 };
      if (fault === "earlier format") return Response.json({ ...data, check:{ request:data.check.request, budget:{ mode:"shared", available:6 } } });
      if (fault === "lost") throw Error("Simulated interruption");
      return Response.json(data);
    }, true, false);
    const inspect = () => api.checkTicketPlan({ ...auth(token), names:planNames });
    expect(await inspect()).toMatchObject({ complete:true, fits:true, mode:"shared" });
    const before = w.counts.product;
    for (fault of ["earlier", "missing", "v1", "workspace", "targets", "no approvals", "mode", "count", "earlier format", "lost"]) {
      const initial = attempts;
      await expect(inspect(), fault).rejects.toThrow(/HTTP 503/);
      expect(attempts).toBe(initial + 1);
      expect(w.counts.product).toBe(before);
    }
    const req = first!;
    const headers = new Headers(req.headers);
    const body = await req.text();
    const delegate = { method:"POST", headers, body };
    const current = JSON.parse(body);
    expect(body).toBe(canonicalJson(current));
    expect((await w.publicIssuer(req.url, delegate)).status).toBe(404);
    expect((await w.accountsFetch(req.url + "?selection=2", delegate)).status).toBe(404);
    const bearer = new Headers(headers);
    bearer.set("authorization", bearer.get("authorization")!.replace(/^Admetos-Subject /, "Bearer "));
    expect((await w.accountsFetch(req.url, { ...delegate, headers:bearer })).status).toBe(404);
    for (const text of [body + "\n", '{"v":2,' + body.slice(1), " ".repeat(4096) + body,
      canonicalJson({ ...current, v:1 }), canonicalJson({ ...current, reads:planNames.slice(1) }),
      canonicalJson({ ...current, reads:[...planNames, ...planNames] }),
      canonicalJson({ ...current, fits:true }), canonicalJson({ ...current, reads: [...planNames, "admetos_read"] })]) {
      expect((await w.accountsFetch(req.url, { ...delegate, body:text })).status).toBe(400);
    }
    const moved = canonicalJson({ ...current, org:{ ...current.org, slug:"other" } });
    expect((await w.accountsFetch(req.url, { ...delegate, body:moved })).status).toBe(401);
    expect(w.policy.requests).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it("offers ticketReads only on a capable gateway and keeps it separate from every other search option", async () => {
  const w = await world(false, true);
  try {
    const token = await issue(w, "key", 7, planList, JSON.stringify(planInput));
    for (const groups of [true, false]) {
      const api = client(w, w.accountsFetch, groups, false);
      const list = await api.request({ ...auth(token), method:"tools/list", id:1, params:{} });
      const schema = (list.result?.tools as { name:string; inputSchema:{ properties:object } }[])
        .find(tool => tool.name === "admetos_search")!.inputSchema;
      expect(Object.hasOwn(schema.properties, "ticketReads")).toBe(groups);
      const before = w.counts.directory;
      for (const args of [
        { ticketReads:planNames.slice(1) }, { ticketReads:[...planNames, planNames[0]] },
        { ticketReads:planNames, query:"text" }, { ticketReads:planNames, includeReadBudget:true },
        { ticketReads:planNames, reads:planNames.slice(0, 2) }, { ticketReads:planNames, rankWindows:1 },
      ]) {
        const bad = await api.request({ ...auth(token), method:"tools/call", id:2,
          params:{ name:"admetos_search", arguments:args } });
        expect(bad.result?.isError).toBe(true);
      }
      if (!groups) await expect(api.checkTicketPlan({ ...auth(token), names:planNames })).rejects.toThrow(/Unconfirmed read check/);
      expect(w.counts.directory).toBe(before);
    }
    expect(w.seen).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it("keeps two disjoint narrow listings for eight reads in one product", async () => {
  const w = await world(false, true);
  try {
    const inputs = {
      candor_access_requests_list: {}, candor_answers_search: { query: "fixture" }, candor_disclosure_log_verify: {},
      candor_disclosures_list: {}, candor_evidence_get: { evidence: "urn:admetos:candor:evidence:ev_sample" },
      candor_evidence_list: {}, candor_review_get: { review: "urn:admetos:candor:review:rev_sample" }, candor_review_list: {},
    };
    const names = Object.keys(inputs);
    const list = ["admetos.read-list/v1 person", ...names.map(n => n + " drive:app"), ""].join("\n");
    const token = await issue(w, "key", 8, list, JSON.stringify(inputs));
    const checked = await client(w).checkTicketPlan({ ...auth(token), names: [...names].reverse() });
    expect(checked).toMatchObject({ readCheck: 4, complete: true, fits: true });
    expect(checked.reads.map(r => r.name)).toEqual([...names].reverse());
    expect(w.listings.map(row => row.names.length).sort()).toEqual([2, 6]);
    expect(w.listings.flatMap(row => row.names).sort()).toEqual(names.map(n => n.slice("candor_".length)));
    for (const { selected, names } of w.listings) expect([...selected].sort()).toEqual(names);
    expect(calls(w)).toEqual([]);
  } finally { w.sqlite.close(); }
}, 30_000);

it("retains a proof-bound host review after OAuth refresh and refuses a second plan", async () => {
  const w = await world(false, true);
  try {
    const proofs = new Set<string>();
    const gateway = w.fresh(true, "credential", w.accountsFetch, true, {
      reserve({ key }) {
        if (proofs.has(key)) return false;
        proofs.add(key);
        return true;
      },
    }, true);
    const scopes = ["offline_access", "drive:read", "drive:app"] as const;
    const signal = () => AbortSignal.timeout(15_000);
    const session = await connectGatewayOAuth({
      issuer: ISSUER, gatewayBase: MCP_ORIGIN, workspace: "acme", signal: signal(), scopes,
      client: { name: "Local ticket review", version: "1" }, redirectUri: "http://127.0.0.1:6274/oauth/callback",
      authorize: async ({ url, redirectUri }) => (await approveScopes(
        { async send(_, u, init) { return w.publicIssuer(u, init); } },
        w.acme.owner.browser, new URL(url), redirectUri, scopes, true, planList, JSON.stringify(planInput),
      )).href,
      fetch: async (input, init) => {
        const req = new Request(input, init);
        if (new URL(req.url).origin === MCP_ORIGIN) return gateway.fetch(req);
        expect(new URL(req.url).origin).toBe(ISSUER);
        return w.publicIssuer(req);
      },
    });
    const check = () => session.checkTicketPlan({ signal: signal(), names: planNames });
    const args = { list: planList, principal: "person" as const };
    const before = proofs.size;
    await expect(session.prepareTicketPlan({ ...args, signal: signal(), principal: "agent" as "person" })).rejects.toThrow(TypeError);
    await expect(session.checkTicketPlan({ signal: signal(), names: planNames.slice(1) })).rejects.toThrow(TypeError);
    expect(proofs.size).toBe(before);
    expect(await check()).toMatchObject({ complete: true, fits: true, mode: "per_tool" });
    const report = await session.prepareTicketPlan({ ...args, signal: signal() });
    const plan = session.reviewReadPlan({ report, reads: planReads, limits: planLimits });
    await session.refresh(signal());
    expect(await session.runReadPlan({ plan, signal: signal() })).toMatchObject({
      status: "complete", successes: 7, requestsStarted: 3,
    });
    expect(await check()).toMatchObject({ complete: true, fits: false });
    expect(await session.prepareTicketPlan({ ...args, signal: signal() })).toMatchObject({
      complete: false, ticketIssue: "unavailable",
    });
    expect(proofs.size).toBe(before + 7);
    expect(calls(w)).toHaveLength(7);
    await session.disconnect(signal());
  } finally { w.sqlite.close(); }
}, 30_000);

it("binds both cold windows to one current authority read and refuses a changed joint listing", async () => {
  const w = await world(false, true);
  try {
    const token = await issue(w, "agent", 7, planList, JSON.stringify(planInput));
    let earlier: string, mutation = "", completed = 0, attempts = 0;
    const changes: Record<string, (e: McpTicketResolutionEnvelope) => void> = {
      missing: e => { e.entries.pop(); },
      workspace: e => { e.org.id = "different"; },
      nonce: e => { e.request = "sha256:" + "0".repeat(64); },
      mode: e => { e.plan = { mode: "shared", fits: true }; },
      scope: e => { e.entries[0]!.scope = "events:read"; },
      wrongGrant: e => { e.entries[1]!.access_token = e.entries[0]!.access_token; },
    };
    const host = (cache: "credential" | "off") => {
      const gw = w.fresh(true, cache, async (input, init) => {
        attempts++;
        const result = await w.accountsFetch(input, init);
        if (String(input).endsWith("/mcp/apps")) return result;
        const fields = new URLSearchParams(String(init?.body));
        expect(fields.get("requested_token_type")).toBe(MCP_READ_RESOLUTION_TYPE);
        const raw = fields.get("admetos_mcp")!;
        const request = McpTicketResolutionRequest.parse(JSON.parse(raw));
        expect(request.targets.flatMap(t => t.reads.map(n => t.app + "_" + n))).toEqual(planNames);
        expect(raw).not.toMatch(/fixture|arguments|available|spent|ticketMode/);
        const data = await result.json() as { access_token: string };
        const envelope = decodeMcpTicketResolution(data.access_token);
        expect(envelope.plan).toEqual({ mode: "per_tool", fits: true });
        expect(envelope.entries.map(e => e.product.id)).toEqual(["candor", "drive"]);
        expect(() => decodeMcpReadResolution(data.access_token)).toThrow();
        if (!mutation) earlier = data.access_token;
        else if (mutation === "old") data.access_token = earlier;
        else if (mutation === "version") {
          const { plan: _, ...rest } = envelope;
          data.access_token = encodeMcpReadResolution({ ...rest, v: 1 });
        } else {
          changes[mutation]!(envelope);
          data.access_token = encodeMcpTicketResolution(envelope);
        }
        completed++;
        return Response.json(data);
      }, true, undefined, true);
      return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "fresh-plans", version: "1" },
        fetch: (input, init) => gw.fetch(new Request(input, init)) });
    };
    const warm = host("credential"), cold = host("off");
    const inspect = (api: typeof cold) => api.checkTicketPlan({ ...auth(token), names: [...planNames].reverse() });
    const full = await inspect(warm);
    expect(full).toMatchObject({ fits: true, complete: true });
    expect(full.reads.map(r => r.name)).toEqual([...planNames].reverse());
    expect({ attempts, completed, products: w.listings.length }).toEqual({ attempts: 1, completed: 1, products: 2 });
    expect(w.listings.map(r => r.selected.length).sort()).toEqual([2, 5]);
    expect(await inspect(warm)).toEqual(full);
    expect({ attempts, completed, products: w.listings.length }).toEqual({ attempts: 2, completed: 1, products: 2 });
    for (mutation of ["old", "version", ...Object.keys(changes)]) {
      const before = attempts;
      await expect(inspect(cold), mutation).rejects.toThrow(/HTTP 503/);
      expect({ attempts, completed, products: w.listings.length }, mutation)
        .toEqual({ attempts: before + 1, completed: before, products: 2 });
    }
    expect(w.policy.requests).toHaveLength(0);
    expect(calls(w)).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

// Keep authorization independent even while the first issuer reply is
// withheld. A later inspector can see a debit the earlier one did not.
it.each([3, 4])("authorizes overlapping version %i checks independently when the first snapshot is delayed", async version => {
  const w = await world(false, true);
  let start!: () => void, release!: () => void;
  const pending = new Promise<void>(resolve => { start = resolve; });
  const resume = new Promise<void>(resolve => { release = resolve; });
  try {
    const token = await issue(w, "agent", 7, planList, JSON.stringify(planInput));
    const selected = version === 3 ? names : planNames;
    const observations: { nonce: string; combined: boolean }[] = [];
    const api = client(w, async (input, init) => {
      const form = new URLSearchParams(String(init?.body));
      const combined = form.get("requested_token_type") === MCP_READ_RESOLUTION_TYPE;
      if (!combined && !String(input).endsWith("/mcp/apps")) return w.accountsFetch(input, init);
      const { nonce } = JSON.parse(combined ? form.get("admetos_mcp")! : String(init!.body));
      const first = !observations.length;
      observations.push({ nonce, combined });
      const response = await w.accountsFetch(input, init);
      if (first) { start(); await resume; }
      return response;
    });
    const check = () => version === 3 ? api.checkReadBudget({ ...auth(token), names: selected })
      : api.checkTicketPlan({ ...auth(token), names: selected });
    const first = check();
    try {
      await Promise.race([pending, first.then(() => { throw Error("Missing issuer hold"); })]);
      // A second process checks and spends one ticket. The same API and
      // connection as the first caller must see the new state immediately.
      const other = client(w, w.accountsFetch, false, false);
      const prepared = await other.prepareReads({ ...auth(token), names: [names[0]!] });
      const used = await other.readPrepared({ ...auth(token), prepared, reads: [reads[0]!] });
      expect(used.complete).toBe(true);
      const later = await check();
      expect(later).toMatchObject({ readCheck: version, complete: true, fits: false });
      expect(observations).toHaveLength(2);
      expect(new Set(observations.map(item => item.nonce)).size).toBe(2);
      for (const { nonce } of observations) expect(nonce).toMatch(/^[a-f0-9-]{36}$/);
    } finally { release(); }
    expect(await first).toMatchObject({ readCheck: version, complete: true, fits: true });
    expect(await check()).toMatchObject({ readCheck: version, complete: true, fits: false });
    expect(observations.map(r => r.combined)).toEqual([true, false, false]);
    expect(calls(w)).toHaveLength(1);
    if (process.env.MCP_EVIDENCE) console.log("MCP_OVERLAP " + JSON.stringify({ version, issuedWithLookup: observations.map(r => r.combined) }));
  } finally { release(); w.sqlite.close(); }
}, 30_000);

it.each([3, 4])("rechecks all eight version %i requests before any early issuer response", async version => {
  const w = await world(false, true);
  try {
    const token = await issue(w, "agent", 7, planList, JSON.stringify(planInput));
    const selected = version === 3 ? planNames.slice(1) : planNames;
    let resume!: () => void;
    const pending = new Promise<void>(resolve => { resume = resolve; });
    let resolved = 0;
    const nonces = new Set<string>();
    const api = client(w, async (input, init) => {
      const fields = new URLSearchParams(String(init?.body));
      const combined = fields.get("requested_token_type") === MCP_READ_RESOLUTION_TYPE;
      if (combined || String(input).endsWith("/mcp/apps")) {
        if (combined) resolved++;
        const { nonce } = JSON.parse(combined ? fields.get("admetos_mcp")! : String(init!.body));
        nonces.add(nonce);
        if (nonces.size === 8) resume();
        await pending;
      }
      return w.accountsFetch(input, init);
    });
    const replies = await Promise.all(Array.from({ length: 8 }, async (_, n) => {
      const picks = n % 2 ? selected.slice().reverse() : selected;
      const args = { ...auth(token), names: picks };
      const result = await (version === 3 ? api.checkReadBudget(args) : api.checkTicketPlan(args));
      expect(result).toMatchObject({ readCheck: version, complete: true, fits: true });
      expect(result.reads.map(r => r.name)).toEqual(picks);
      return n % 2 ? result.reads.slice().reverse() : result.reads;
    }));
    for (const result of replies) expect(result).toEqual(replies[0]);
    expect(nonces.size).toBe(8);
    expect(resolved).toBe(1);
    expect(w.listings).toHaveLength(2);
    expect(calls(w)).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
    if (process.env.MCP_EVIDENCE) console.log("MCP_BARRIER " + JSON.stringify({ version, resolved, checks: nonces.size, listings: w.listings.length }));
  } finally { w.sqlite.close(); }
}, 30_000);

it.each([3, 4])("releases the early hint after rejected version %i resolution without retrying it", async version => {
  const w = await world(false, true);
  try {
    const token = await issue(w, "agent", 7, planList, JSON.stringify(planInput));
    const observed: string[] = [];
    const api = client(w, async (input, init) => {
      const combined = new URLSearchParams(String(init?.body)).get("requested_token_type") === MCP_READ_RESOLUTION_TYPE;
      observed.push(combined ? "early" : String(input).endsWith("/mcp/apps") ? "directory" : "other");
      if (observed.length === 1) return Response.json({ error: "temporarily_unavailable" }, { status: 503 });
      return w.accountsFetch(input, init);
    });
    const inspect = () => version === 3 ? api.checkReadBudget({ ...auth(token), names })
      : api.checkTicketPlan({ ...auth(token), names: planNames });
    await expect(inspect()).rejects.toThrow(/503/);
    expect(observed).toEqual(["early"]);
    expect(w.listings).toHaveLength(0);
    const full = await inspect();
    expect(full).toMatchObject({ readCheck: version, complete: true, fits: true });
    expect(await inspect()).toEqual(full);
    expect(observed).toEqual(["early", "early", "directory"]);
    expect(w.listings).toHaveLength(version === 3 ? 1 : 2);
    expect(calls(w)).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it("keeps separate verified partitions, selections and protocols out of an existing early hint", async () => {
  const w = await world(false, true);
  let resume!: () => void;
  const pending = new Promise<void>(resolve => { resume = resolve; });
  try {
    const agent = await issue(w, "agent", 7, planList, JSON.stringify(planInput));
    const person = await issue(w, "oauth", 7, planList, JSON.stringify(planInput));
    let decisions = 0, early = 0;
    const api = client(w, async (input, init) => {
      const combined = new URLSearchParams(String(init?.body)).get("requested_token_type") === MCP_READ_RESOLUTION_TYPE;
      if (combined || String(input).endsWith("/mcp/apps")) {
        if (combined) early++;
        if (++decisions === 4) resume();
        await pending;
      }
      return w.accountsFetch(input, init);
    });
    const different = await Promise.all([
      api.checkReadBudget({ ...auth(agent), names }),
      api.checkReadBudget({ ...auth(agent), names: names.slice(1) }),
      api.checkTicketPlan({ ...auth(agent), names: planNames }),
      api.checkReadBudget({ ...auth(person), names }),
    ]);
    expect(early).toBe(4);
    expect(decisions).toBe(4);
    expect(different.every(d => d.complete && d.fits)).toBe(true);
    expect(different.map(d => d.reads.length)).toEqual([2, 1, 7, 2]);
    expect(different[0]!.reads).not.toEqual(different[3]!.reads);
    expect(calls(w)).toHaveLength(0);
  } finally { resume(); w.sqlite.close(); }
}, 30_000);
