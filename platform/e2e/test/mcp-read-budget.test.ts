import { expect, it, vi } from "vitest";
import { MCP_ORIGIN, McpReadBudgetRequest, type McpReadBudget } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { world } from "./mcp-products-world.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";

const names = ["drive_list_files", "drive_search_files"];
const list = ["admetos.read-list/v1 person", ...names.map(n => n + " drive:read"), ""].join("\n");
const calls = [{ name: names[0]! }, { name: names[1]!, arguments: { query: "fixture" } }];
const auth = (token: string) => ({ token, signal: AbortSignal.timeout(10_000) });
type World = Awaited<ReturnType<typeof world>>;
function client(w: World, send = w.accountsFetch, combined = false) {
  const gateway = w.fresh(true, "credential", send, combined, undefined, true);
  return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "budget", version: "1" },
    fetch: async (input, init) => gateway.fetch(new Request(input, init)) });
}
const limited = (w: World, max: number) => issueFixedReads("acme", list, async (p, f) => (await w.submit(p, f)).text(), max);

it("observes pooled capacity once per check including warm metadata, without spending or revealing unused headroom", async () => {
  const w = await world(false, true);
  const sql = vi.spyOn(w.sqlite, "prepare");
  try {
    const token = await limited(w, 3);
    const checks: { statements: number; budget: McpReadBudget; request: string }[] = [];
    const api = client(w, async (input, init) => {
      if (!String(input).endsWith("/mcp/apps")) return w.accountsFetch(input, init);
      const request = McpReadBudgetRequest.parse(JSON.parse(String(init?.body)));
      expect(init?.method).toBe("POST");
      expect(init?.body).not.toMatch(/fixture|query|amk_|access_token|arguments/);
      const before = sql.mock.calls.length;
      const reply = await w.accountsFetch(input, init);
      expect(reply.headers.get("cache-control")).toBe("no-store");
      const data = await reply.clone().json() as { check: { budget: McpReadBudget; request: string } };
      checks.push({ statements: sql.mock.calls.length - before, ...data.check });
      expect(request.reads.length).toBeLessThanOrEqual(3);
      return reply;
    });
    const show = (selected = names) => api.checkReadBudget({ ...auth(token), names: selected });
    const first = await show();
    expect(first).toMatchObject({ readCheck: 3, fits: true, complete: true, budget: { mode: "shared", available: 2 } });
    expect(first.prepared?.readCheck).toBe(2);
    expect((await show([names[0]!])).budget).toEqual({ mode: "shared", available: 1 });
    expect(await show()).toEqual(first);
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.every(r => r.method === "tools/list")).toBe(true);
    expect(checks).toHaveLength(3);
    expect(new Set(checks.map(c => c.request))).toHaveLength(3);
    expect(checks.map(c => c.budget)).toEqual([2, 1, 2].map(available => ({ mode: "shared", available })));
    expect(checks.every(c => c.statements > 0 && c.statements <= 2)).toBe(true);
    const denied = await show([names[0]!, "cards_list_cards", "drive_unknown"]);
    expect(denied).toMatchObject({ fits: false, complete: false, budget: { mode: "shared", available: 1 } });
    expect(denied.reads.map(r => r.state)).toEqual(["listed", "unavailable", "unavailable"]);
    expect(denied.prepared).toBeUndefined();
    expect(await client(w).readGroup({ ...auth(token), prepared: first.prepared!, reads: calls })).toMatchObject({ complete: true });
    const low = await show();
    expect(low).toMatchObject({ fits: false, complete: true, budget: { mode: "shared", available: 1 } });
    expect(low.prepared).toBeUndefined();
    const single = await show([names[1]!]);
    expect(single.fits).toBe(true);
    expect(await api.readPrepared({ ...auth(token), prepared: single.prepared!, reads: calls.slice(1) })).toMatchObject({ complete: true });
    await expect(show()).rejects.toThrow(/401/);
    expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(3);
  } finally { sql.mockRestore(); w.sqlite.close(); }
}, 30_000);

it("restricts budget discovery to the delegated private issuer, exact JSON and the current workspace", async () => {
  const w = await world(false, true);
  try {
    let capture: Request | undefined;
    const api = client(w, async (input, init) => {
      if (String(input).endsWith("/mcp/apps")) capture = new Request(input, init);
      return w.accountsFetch(input, init);
    });
    const current = await api.checkReadBudget({ ...auth(w.key), names });
    expect(current).toMatchObject({ complete: true, fits: true, budget: { mode: "no_ticket_limit" } });
    const req = capture!;
    const headers = new Headers(req.headers);
    const body = await req.text();
    const delegate = { headers, method: "POST", body };
    expect((await w.publicIssuer(req.url, delegate)).status).toBe(404);
    const bearer = new Headers(headers);
    bearer.set("authorization", bearer.get("authorization")!.replace(/^Admetos-Subject /, "Bearer "));
    expect((await w.accountsFetch(req.url, { ...delegate, headers: bearer })).status).toBe(404);
    expect((await w.accountsFetch(req.url + "?access=1", delegate)).status).toBe(404);
    const raw = JSON.parse(body);
    for (const changed of [
      body.replace('{"accessVersion"', '{"v":1,"accessVersion"'), " " + body, "\ufeff" + body,
      JSON.stringify({ ...raw, reads: [...names, ...names] }),
      JSON.stringify({ ...raw, arguments: {} }), JSON.stringify({ ...raw, reads: [] }), "{", " ".repeat(4096) + body,
    ]) expect((await w.accountsFetch(req.url, { ...delegate, body: changed })).status).toBe(400);
    const moved = { ...raw, org: { ...raw.org, slug: "other" } };
    expect((await w.accountsFetch(req.url, { ...delegate, body: JSON.stringify(moved) })).status).toBe(401);
    expect(w.seen.every(r => r.method === "tools/list")).toBe(true);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each([false, true])("hides previously spent names after a personal access change, combined %s", async combined => {
  const w = await world(false, true);
  try {
    const input = JSON.stringify({ drive_list_files: {}, drive_search_files: { query: "fixture" } });
    const token = await issueFixedReads("acme", list, async (p, f) => (await w.submit(p, f)).text(), undefined, input, true);
    const api = client(w, w.accountsFetch, combined);
    const show = () => api.checkReadBudget({ ...auth(token), names });
    expect((await show()).fits).toBe(true);
    const first = await api.checkReadBudget({ ...auth(token), names: names.slice(0, 1) });
    expect(await api.readPrepared({ ...auth(token), prepared: first.prepared!, reads: calls.slice(0, 1) })).toMatchObject({ complete: true });
    expect((await show()).budget).toEqual({ mode: "per_tool", spent: names.slice(0, 1) });
    const disabled = await w.submit("/mcp-permissions", new URLSearchParams({
      org: "acme", revision: "0", target: "me", preset: "off",
    }));
    expect(disabled.status).toBe(200);
    const before = w.counts.product;
    const hidden = await show();
    expect(hidden).toEqual({ readCheck: 3, complete: false, fits: false, reads: names.map(name => ({ name, state: "unavailable" })),
      budget: { mode: "per_tool", spent: [] } });
    expect(w.counts.product).toBe(before);
  } finally { w.sqlite.close(); }
}, 30_000);

it("rejects stale, incomplete and contradictory budget replies before product discovery, without fallback", async () => {
  const w = await world(false, true);
  try {
    const token = await limited(w, 3);
    const faults = ["prior", "absent", "workspace", "target", "mode", "extra", "oversized", "lost"];
    let last: unknown;
    let attempts = 0;
    let fault = "";
    const api = client(w, async (input, init) => {
      const reply = await w.accountsFetch(input, init);
      if (!String(input).endsWith("/mcp/apps")) return reply;
      attempts++;
      const data = await reply.json() as Record<string, unknown> & {
        check: { request: string; budget: unknown };
      };
      if (!fault) last = data;
      if (fault === "prior") return Response.json(last);
      if (fault === "absent") return Response.json({ ...data, check: undefined });
      if (fault === "workspace") return Response.json({ ...data, org: { id: "other", slug: "acme" } });
      if (fault === "target") return Response.json({ ...data, targets: ["messaging"] });
      if (fault === "mode") data.check.budget = { mode: "no_ticket_limit" };
      if (fault === "extra") data.check.budget = { mode: "shared", available: 2, details: [] };
      if (fault === "oversized") data.check.budget = { mode: "shared", available: 3 };
      if (fault === "lost") throw Error("Simulated interruption");
      return Response.json(data);
    });
    const show = () => api.checkReadBudget({ ...auth(token), names });
    expect((await show()).fits).toBe(true);
    const before = { ...w.counts };
    for (fault of faults) await expect(show(), fault).rejects.toThrow(/HTTP 503/);
    expect(attempts).toBe(faults.length + 1);
    expect(w.counts.directory).toBe(before.directory + faults.length);
    expect(w.counts.product).toBe(before.product);
    expect(w.policy.requests).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);
