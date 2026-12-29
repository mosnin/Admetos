import { expect, it } from "vitest";
import { MCP_ORIGIN, MCP_GROUP_GRANTS_TYPE } from "@admetos/contracts";
import { verifyMcpAgentReceipts, verifyMcpReceipt } from "@admetos/conformance";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { world, type Json, AGENT } from "./mcp-products-world.js";

type World = Awaited<ReturnType<typeof world>>;
const drive = "drive_list_files";
const search = "drive_search_files";
const issues = "connections_linear_list_linear_issues";
const names = [drive, search, issues];
const single = "admetos.read-list/v1 agent\ndrive_list_files drive:read\n";
const list = "admetos.read-list/v1 agent\nconnections_linear_list_linear_issues connections:use\ndrive_list_files drive:read\ndrive_search_files drive:read\n";
const inputs = JSON.stringify({ [issues]: {}, [drive]: {}, [search]: { query: "fixture" } });
const auth = (token: string) => ({ token, signal: AbortSignal.timeout(10_000) });
const url = MCP_ORIGIN + "/acme";
const client = (w: World, fast: boolean, send = w.accountsFetch) => {
  const server = w.fresh(true, "credential", send, fast, undefined, fast);
  return createGatewayClient({ url, client: { name: "admetos-agent-reads", version: "1" },
    fetch: async (input, init) => server.fetch(new Request(input, init)) });
};
const core = ["admetos_search", "admetos_describe", "admetos_read", "admetos_read_group"];
const request = (token: string, name: string, args: Json = {}) => new Request(url, {
  method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
});

it("keeps the authenticated menu, guidance and native projection within one run", async () => {
  const w = await world(false, true, "approvals");
  try {
    const token = await w.mintRead(single);
    expect((await w.rpc(token, "tools/list")).tools?.map(t => t.name)).toEqual(core);
    expect((await w.list(token)).sort()).toEqual([...core, drive].sort());
    expect(await w.rpc(token, "initialize")).toMatchObject({ instructions: expect.stringContaining("admetos-agent-reads") });
    expect(await w.rpc(token, "prompts/list")).toMatchObject({ prompts: [{ name: "admetos-inventory" }] });
    expect(await w.rpc(token, "resources/templates/list")).toMatchObject({ resourceTemplates: [] });
    const api = client(w, true);
    const common = { ...auth(token), id: 1 };
    const result = await api.request({ ...common, method: "skills/list" });
    const entries = result.result?.skills as { uri: string; resources: { digest: string }[] }[];
    expect(entries).toHaveLength(1);
    expect(entries[0]!.uri).toBe("admetos://skills/admetos-agent-reads/SKILL.md");
    const text = await api.request({ ...common, method: "resources/read", params: { uri: entries[0]!.uri } });
    expect(text.result).toMatchObject({ contents: [{ text: expect.stringContaining("includeReadBudget") }] });
    for (const uri of ["admetos://skills/admetos-change/SKILL.md", "admetos://products/admetos-app-cards/SKILL.md"]) {
      expect(await api.request({ ...common, method: "resources/read", params: { uri } })).toEqual({ status: 400 });
    }
    const call = (name: string, args: Json = {}) => w.rpc(token, "tools/call", { name, arguments: args });
    expect(JSON.stringify(await call("admetos_search"))).toContain("drive");
    expect(JSON.stringify(await call("admetos_search", { app: "drive" }))).not.toContain(search);
    expect(JSON.stringify(await call("admetos_describe", { name: drive }))).toContain(drive);
    for (const name of ["admetos_call", "admetos_approval", "admetos_object", "admetos_change", "admetos_brief", "admetos_undo"]) {
      expect((await call(name, { name: drive })).isError).toBe(true);
      expect((await call("admetos_describe", { name })).isError).toBe(true);
    }
    expect((await call("admetos_describe", { name: drive, idempotencyKey: "old" })).isError).toBe(true);
    expect((await call("admetos_describe", { name: drive, previewChange: {} })).isError).toBe(true);
    expect((await call("admetos_search", { effect: "write" })).isError).toBe(true);
    const hidden = await w.gateway.fetch(new Request(url + "/approvals/other", { headers: { authorization: "Bearer " + token } }));
    expect(hidden.status).toBe(403);
    for (const name of [search, issues, "cards_list_cards", "drive_create_folder"]) {
      expect((await call("admetos_read", { name })).isError).toBe(true);
      const native = await w.gateway.fetch(request(token, name));
      expect(await native.json()).toMatchObject({ error: { code: -32602 } });
    }
    expect(w.policy.requests).toHaveLength(0);
    expect((await call("admetos_read", { name: drive })).isError).not.toBe(true);
    expect((await call(drive)).isError).not.toBe(true);
    expect(w.policy.requests).toHaveLength(2);
    expect(w.seen.filter(r => r.method === "tools/call").every(r => r.scope === "drive:read")).toBe(true);
    await expect(w.mintRead("admetos.read-list/v1 agent\ncards_list_cards cards:pay\n")).rejects.toThrow();
    expect((await w.list(w.agent)).length).toBeGreaterThan((await w.list(token)).length);
  } finally { w.sqlite.close(); }
}, 30_000);

it("keeps one run's guards separate and sends independent product proofs through grouped and ordinary exchange", async () => {
  const w = await world(false, true);
  try {
    const one = await w.mintRead(list, inputs), two = await w.mintRead(list, inputs);
    let groups = 0;
    const send: typeof fetch = async (input, init) => {
      const body = new URLSearchParams(String(init?.body));
      if (body.get("requested_token_type") === MCP_GROUP_GRANTS_TYPE) groups++;
      expect(decodeURIComponent(body.toString())).not.toContain("fixture");
      return w.accountsFetch(input, init);
    };
    const slow = client(w, false, send), fast = client(w, true, send);
    const prepared = await slow.prepareReads({ ...auth(one), names });
    expect(prepared.complete).toBe(true);
    const reads = [{ name: drive }, { name: search, arguments: { query: "fixture" } }, { name: issues }];
    const changed = reads.map(r => r.name === search ? { ...r, arguments: { query: "different" } } : r);
    expect((await fast.readGroup({ ...auth(one), reads: changed, prepared })).complete).toBe(false);
    expect((await fast.readGroup({ ...auth(two), prepared, reads })).complete).toBe(false);
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(0);
    for (const api of [fast, slow]) {
      w.seen.length = 0;
      Object.assign(w.counts, { directory: 0, exchanges: 0, product: 0 });
      const reply = await api.readGroup({ ...auth(one), prepared, reads });
      expect(reply).toMatchObject({ status: "returned", complete: true, outcomes: names.map(name =>
        ({ name, state: "success", receipt: expect.any(String) })) });
      const calls = w.seen.filter(r => r.method === "tools/call");
      expect(calls).toHaveLength(3);
      expect(calls.map(r => r.app).sort()).toEqual(["connections", "drive", "drive"]);
      expect(calls.every(r => r.permit.purpose === "call" && r.permit.effect === "read" && r.permit.fixedInput?.app === r.app)).toBe(true);
      if (api === fast) expect(w.counts).toEqual({ directory: 0, exchanges: 2, product: 5 });
    }
    expect(groups).toBe(1);
    const original = await fast.prepareReads({ ...auth(one), names });
    expect(original).toEqual(prepared);
    w.sqlite.prepare("update agentPrincipal set status='revoked' where agentId=?").run(AGENT.id);
    const before = w.policy.requests.length;
    w.seen.length = 0;
    await expect(fast.prepareReads({ ...auth(one), names })).rejects.toThrow();
    await expect(fast.readGroup({ ...auth(one), prepared, reads })).rejects.toThrow();
    expect(w.policy.requests).toHaveLength(before);
    expect(w.seen).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it("requires a private issuer without attempting fallback or exposing the agent token over HTTP", async () => {
  const w = await world();
  try {
    const token = await w.mintRead(single);
    const before = { ...w.counts };
    const response = await w.gateway.fetch(request(token, drive));
    expect(response.status).toBe(401);
    expect(w.counts).toEqual(before);
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 20_000);

it("issues one ticket per input across private and individual exchanges and rejects duplicate delivery at both products", async () => {
  const w = await world(false, true);
  try {
    const run = await w.mintRead(list, inputs, 120, true);
    expect(await w.rpc(run, "initialize")).toMatchObject({ instructions: expect.stringContaining("One ticket per selected tool") });
    const fast = client(w, true);
    const slow = client(w, false);
    const modern = await fast.request({ ...auth(run), id: 1, method: "server/discover" });
    expect(modern.result).toMatchObject({ instructions: expect.stringContaining("One ticket per selected tool") });
    const prepared = await fast.prepareReads({ ...auth(run), names });
    expect(prepared.complete).toBe(true);
    expect(await slow.checkReadBudget({ ...auth(run), names })).toMatchObject({
      fits: true, budget: { mode: "per_tool", spent: [] }, prepared,
    });
    expect(w.sqlite.prepare("select count(*) from mcpAgentReadUse").pluck().get()).toBe(0);
    const reads = [{ name: drive }, { name: search, arguments: { query: "fixture" } }, { name: issues }];
    const submit = (api: typeof fast) => api.readGroup({ ...auth(run), prepared, reads });
    const pair = await Promise.all([submit(fast), submit(slow)]);
    const successes = pair.flatMap(p => {
      if (!("outcomes" in p)) throw Error("Expected a result per read");
      return p.outcomes.filter(o => o.state === "success").map(o => o.name);
    });
    expect(successes.sort()).toEqual([...names].sort());
    expect(w.seen.filter(r => r.method === "tools/call").map(r => r.app).sort()).toEqual(["connections", "drive", "drive"]);
    expect(w.deliveries).toHaveLength(3);
    for (const again of w.deliveries) expect(again).toMatchObject({
      result: { isError: true, content: [{ text: expect.stringContaining("Read grant unavailable") }] },
    });
    const reversed = [...names].reverse();
    const observed = await fast.checkReadBudget({ ...auth(run), names: reversed });
    expect(observed).toMatchObject({ complete: true, fits: false, budget: { mode: "per_tool", spent: reversed } });
    expect(observed.prepared).toBeUndefined();
    const next = await w.mintRead(list, inputs, 120, true);
    expect(await slow.checkReadBudget({ ...auth(next), names })).toMatchObject({ fits: true, budget: { spent: [] } });
    const after = await submit(fast);
    expect(after.complete).toBe(false);
    if (!("outcomes" in after)) throw Error("Expected a refusal per read");
    expect(after.outcomes.every(o => o.state !== "success")).toBe(true);
    expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(3);
    expect(w.sqlite.prepare("select spent from mcpAgentReadUse").all()).toEqual([{ spent: 7 }]);
  } finally { w.sqlite.close(); }
}, 30_000);

it("matches exported policy files against the audit and distinguishes old snapshots from live access", async () => {
  const w = await world(false, true);
  try {
    const { browser } = w.acme.owner;
    const workspace = async (revision: number, agents: "fixed" | "off") => {
      const fields = { org: "acme", list: "connected", action: "settings", revision: String(revision), intent: "preview",
        oauth: "all", dpop: "off", keys: "on", agents, agentPolicy: "1", specialists: "on" };
      const preview = await browser.post("/mcp-clients", fields);
      expect(preview.status).toBe(200);
      const confirmation = /name="confirmation" value="(v3\.[0-9]+\.[^"]+)"/.exec(await preview.text())?.[1]!;
      expect(confirmation).toBeTruthy();
      expect((await browser.post("/mcp-clients", { ...fields, confirmation, intent: "save" })).status).toBe(200);
    };
    const target = "agent:" + AGENT.id;
    const page = (choice: string) => browser.fetch("/mcp-permissions?org=acme&target=" + choice).then(r => r.text());
    const hidden = (html: string) => Object.fromEntries(Array.from(
      html.matchAll(/type="hidden" name="([^"]+)" value="([^"]+)"/g), m => [m[1]!, m[2]!]));
    const take = async (choice: string, revision: number) => {
      const form = (await page(choice)).split('action="/mcp-permissions/receipt"')[1]?.split("</form>")[0];
      expect(form).toBeTruthy();
      const input = hidden(form!);
      expect(input.revision).toBe(String(revision));
      const res = await browser.post("/mcp-permissions/receipt", input);
      expect(res.status).toBe(200);
      const bytes = new Uint8Array(await res.arrayBuffer());
      const expected = w.sqlite.prepare(`select json_extract(detail,'$.receipt') from auditLog
        where organizationId=? and action='mcp_permissions.changed' and target=?
          and json_extract(detail,'$.revision')=?`).pluck()
        .get(w.acme.id, choice === "workspace" ? "workspace" : "agent", revision) as string;
      expect(await (await browser.fetch("/orgs/acme/audit?kind=mcp")).text()).toContain(expected);
      return { bytes, expected };
    };

    await workspace(0, "fixed");
    const ws = await take("workspace", 1);
    const binding = /name="seen\.drive" value="([^"]+)"/.exec(await page(target))?.[1]!;
    expect(binding).toBeTruthy();
    expect((await browser.post("/mcp-permissions", {
      org: "acme", target, revision: "0", preset: "custom", "binding.drive": binding, tool: drive, scope: "drive/drive:read",
    })).status).toBe(200);
    const prior = await take(target, 1);
    const ask = { org: "acme", target, revision: "1", step: "review", agentReads: "once" };
    const confirm = hidden(await (await browser.post("/mcp-safety", ask)).text());
    expect((await browser.post("/mcp-safety", confirm)).status).toBe(200);
    const one = await take(target, 2);
    const readList = single;
    const match = { rule: "once" as const, readList };
    expect(await verifyMcpReceipt(one, { target: "agent", agentRule: "once", readList })).toMatchObject({ ok: true });
    expect(await verifyMcpAgentReceipts(ws, prior, match)).toEqual({ ok: false, problem: "different_combined_rule" });
    const result = await verifyMcpAgentReceipts(ws, one, match);
    expect(result).toMatchObject({ ok: true, workspace: { rule: "fixed" }, agent: { rule: "once" }, coversAgentApps: true });
    const exact = JSON.stringify({ [drive]: {} });
    await expect(w.mintRead(single, exact)).rejects.toThrow();
    const run = await w.mintRead(single, exact, 120, true);
    expect(await w.list(run)).toContain(drive);
    await workspace(1, "off");
    expect(await w.list(run)).not.toContain(drive);
    expect(await verifyMcpAgentReceipts(ws, one, match)).toEqual(result);
    expect(await verifyMcpAgentReceipts(await take("workspace", 2), one, match))
      .toEqual({ ok: false, problem: "different_combined_rule" });
    for (const secret of [AGENT.id, w.acme.id, run, binding, one.expected, ws.expected, drive]) {
      expect(JSON.stringify(result)).not.toContain(secret);
    }
  } finally { w.sqlite.close(); }
}, 30_000);
