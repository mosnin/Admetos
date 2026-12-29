import { expect, it } from "vitest";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import ticketGuides from "../../apps/mcp/src/ticket-guides.json";
import { MCP_CORE_TOOL_NAMES, MCP_ORIGIN } from "@admetos/contracts";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { type Json, world } from "./mcp-products-world.js";
import { type World, auth, issue, list, names, reads } from "./mcp-issue-fixture.js";

type Server = ReturnType<World["fresh"]>;
type Mode = "standard" | "guarded";
type MenuItem = { name: string; inputSchema: { properties: Json; required: string[] } };
const base = MCP_ORIGIN + "/acme";
const four = ["admetos_search", "admetos_describe", "admetos_read", "admetos_read_group"];
const personal = ["key", "oauth", "pool"] as const;
const ticketGuide = "admetos://skills/admetos-ticket-reads/SKILL.md";
const config = (w: World, mode: Mode, group = true, send = w.accountsFetch) =>
  w.fresh(true, "credential", send, true, undefined, group, mode);
const client = (server: Server, suffix = "") => createGatewayClient({
  url: base + suffix, client: { name: "menu", version: "1" },
  fetch: (input, init) => server.fetch(new Request(input, init)),
});

async function legacy(server: Server, token: string, suffix: string, method: string, params: Json = {}) {
  const response = await server.fetch(new Request(base + suffix, {
    method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json",
      accept: "application/json, text/event-stream" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 4, method, params }),
  }));
  expect(response.status).toBe(200);
  return await response.json() as { result?: Json; error?: { code: number } };
}

it.each([...personal, "agent", "unmetered", "ordinary", "machine"] as const)(
  "selects a stable issuer-bound tool menu for %s across both protocols and addresses", async kind => {
  const w = await world(false, true);
  try {
    const token = kind === "ordinary" ? w.key : kind === "machine" ? w.agent : await issue(w, kind);
    const cells = [];
    for (const mode of ["standard", "guarded"] as const) for (const grouped of [false, true]) {
      const server = config(w, mode, grouped);
      const strict = mode === "guarded" && personal.some(name => kind === name);
      const selected = strict || kind === "agent";
      for (const suffix of ["", "/all"]) {
        const api = client(server, suffix);
        for (const modern of [false, true]) {
          const header = { ...auth(token), id: 4 };
          const hello = modern ? await api.request({ ...header, method: "server/discover" })
            : await legacy(server, token, suffix, "initialize");
          const instructions = String(hello.result?.instructions);
          expect(instructions.includes("admetos-ticket-reads")).toBe(strict);
          expect(instructions.includes("admetos-agent-reads")).toBe(kind === "agent");
          const list = modern ? await api.request({ ...header, method: "tools/list" })
            : await legacy(server, token, suffix, "tools/list");
          const tools = list.result?.tools as MenuItem[];
          expect(tools).toBeDefined();
          const core = tools.filter(t => t.name.startsWith("admetos_"));
          const direct = tools.length - core.length;
          expect(core.map(t => t.name)).toEqual(selected ? four : MCP_CORE_TOOL_NAMES);
          if (strict || !suffix) {
            expect(direct).toBe(0);
            expect(list.result?.nextCursor).toBeUndefined();
          } else if (kind !== "ordinary" && kind !== "machine") {
            expect(tools.filter(t => !core.includes(t)).map(t => t.name).sort()).toEqual(names);
          }
          const read = core.find(t => t.name === "admetos_read")!;
          const search = core.find(t => t.name === "admetos_search")!;
          const group = core.find(t => t.name === "admetos_read_group")!;
          const required = read.inputSchema.required.includes("ifReadMatches");
          expect(required).toBe(strict);
          expect("ticketReads" in search.inputSchema.properties).toBe(grouped);
          expect("requireAllTickets" in group.inputSchema.properties).toBe(grouped);
          cells.push({ mode, grouped, modern, all: !!suffix, required, direct, menu: core.length,
            bytes: new TextEncoder().encode(JSON.stringify(core)).length });
        }
      }
    }
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.some(t => t.method === "tools/call")).toBe(false);
    if (process.env.MCP_EVIDENCE) console.log("MCP_TICKET_MENU " + JSON.stringify({ kind, cells }));
  } finally { w.sqlite.close(); }
}, 45_000);

it.each(personal)("rejects unguarded and unrelated tools before a %s ticket can be spent", async kind => {
  const w = await world(false, true, "approvals");
  try {
    const token = await issue(w, kind);
    const server = config(w, "guarded");
    const name = names[0]!;
    const rejected: [string, Json][] = [
      ...MCP_CORE_TOOL_NAMES.filter(tool => !four.includes(tool)).flatMap(tool =>
        [[tool, { name }], ["admetos_describe", { name: tool }]] as [string, Json][]),
      ["admetos_describe", { name, idempotencyKey: "old" }],
      ["admetos_describe", { name, checkProduct: true }],
      ["admetos_describe", { name, previewChange: {} }],
      ["admetos_search", { effect: "write" }],
      ["admetos_search", { effect: "destructive" }],
      ["admetos_search", { effect: "external" }],
      ["admetos_read", { name }],
      ["admetos_read", { name, ifReadMatches: "" }],
      ["admetos_read", { name, ifReadMatches: null }],
      ["admetos_read", { name, arguments: { ifReadMatches: "stale" } }],
      ["admetos_read_group", { reads }],
    ];
    const hidden = await server.fetch(new Request(base + "/approvals/other", { headers: { authorization: "Bearer " + token } }));
    expect(hidden.status).toBe(403);
    for (const suffix of ["", "/all"]) {
      const invoke = (tool: string, args: Json) => legacy(server, token, suffix, "tools/call", { name: tool, arguments: args });
      expect((await legacy(server, token, suffix, "tools/list", { cursor: "old" })).error?.code).toBe(-32602);
      for (const [tool, args] of rejected) {
        expect((await invoke(tool, args)).result?.isError, tool).toBe(true);
      }
      for (const tool of [name, "drive_create_folder"]) {
        expect((await invoke(tool, {})).error?.code).toBe(-32602);
      }
    }
    expect(w.seen).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
    const api = client(server, "/all");
    const checked = await api.checkReadBudget({ ...auth(token), names });
    expect(checked.fits).toBe(true);
    const other = checked.reads[1];
    if (other?.state !== "listed") throw Error("Expected second approved read");
    const wrong = await api.request({ ...auth(token), method: "tools/call", id: 1,
      params: { name: "admetos_read", arguments: { name, ifReadMatches: other.ifReadMatches } } });
    expect(wrong.result?.isError).toBe(true);
    expect(w.policy.requests).toHaveLength(0);
    expect(w.seen.some(t => t.method === "tools/call")).toBe(false);
    const complete = await api.readGroup({ ...auth(token), prepared: checked.prepared!, reads, requireAllTickets: true });
    expect(complete).toMatchObject({ status: "returned", complete: true, outcomes: names.map(name => ({ name, state: "success" })) });
    expect(w.policy.requests).toHaveLength(2);
    expect(w.seen.filter(t => t.method === "tools/call")).toHaveLength(2);
    if (process.env.MCP_EVIDENCE) console.log("MCP_TICKET_MENU_GATE " + JSON.stringify({
      kind, refused: rejected.length, addresses: 2, direct: 2, spent: 2,
    }));
  } finally { w.sqlite.close(); }
}, 45_000);

it.each(personal)("keeps personal guidance, schemas and a single confirmed %s read in sync", async kind => {
  const w = await world(false, true);
  try {
    const token = await issue(w, kind);
    const server = config(w, "guarded", false);
    const api = client(server);
    const common = { ...auth(token), id: 1 };
    const one = await api.request({ ...common, method: "skills/list" });
    const [review] = ticketGuides;
    const uri = ticketGuide;
    const skill = { uri, frontmatter: { name: review!.name, description: review!.description },
      resources: [{ uri, size: review!.size, digest: review!.digest }] };
    expect(one.result?.skills).toEqual([skill]);
    expect((await api.request({ ...common, method: "skills/get", params: { uri } })).result?.skill).toEqual(skill);
    expect((await api.readGuide({ ...auth(token), approved: { server: base, skill } })).text).toBe(review!.text);
    expect((await api.request({ ...common, method: "prompts/list" })).result?.prompts)
      .toEqual([expect.objectContaining({ name: "admetos-inventory" })]);
    expect((await api.request({ ...common, method: "resources/list" })).result?.resources)
      .toEqual([expect.objectContaining({ uri, name: review!.name })]);
    expect((await api.request({ ...common, method: "resources/templates/list" })).result?.resourceTemplates).toEqual([]);
    for (const denied of [
      "admetos://skills/admetos-agent-reads/SKILL.md",
      "admetos://skills/admetos-change/SKILL.md",
      "admetos://products/admetos-app-drive/SKILL.md",
    ]) {
      expect((await legacy(server, token, "", "resources/read", { uri: denied })).error?.code).toBe(-32002);
    }
    expect((await legacy(server, token, "", "prompts/get", { name: "admetos-plan" })).error?.code).toBe(-32602);
    const tools = (await api.request({ ...common, method: "tools/list" })).result?.tools as MenuItem[];
    const call = async (name: string, args: Json) => (await api.request({
      ...auth(token), id: 1, method: "tools/call", params: { name, arguments: args },
    })).result;
    for (const row of tools) {
      const described = await call("admetos_describe", { name: row.name });
      expect(described?.structuredContent).toMatchObject({ name: row.name, inputSchema: row.inputSchema });
    }
    expect(JSON.stringify(await call("admetos_search", {}))).toContain("drive");
    const described = await call("admetos_describe", { name: names[0] });
    expect(described?.structuredContent).toMatchObject({ name: names[0] });
    const check = await api.checkReadBudget({ ...auth(token), names: names.slice(0, 1) });
    expect(check.fits).toBe(true);
    const answer = await api.readPrepared({ ...auth(token), prepared: check.prepared!, reads: reads.slice(0, 1) });
    expect(answer.complete).toBe(true);
    expect(w.policy.requests).toHaveLength(1);
    expect(w.seen.filter(t => t.method === "tools/call")).toHaveLength(1);
  } finally { w.sqlite.close(); }
}, 30_000);

it("keeps an open-input allowance separate from the other menus on a shared isolate", async () => {
  const w = await world(false, true);
  try {
    const key = await issueFixedReads("acme", list, async (path, form) => (await w.submit(path, form)).text(), 2);
    const regular = await issue(w, "unmetered");
    const run = await issue(w, "agent");
    const server = config(w, "guarded");
    const api = client(server);
    const menus = async (token: string) => {
      const input = { ...auth(token), id: 1 };
      const [{ result }, guide] = await Promise.all([
        api.request({ ...input, method: "tools/list" }), api.request({ ...input, method: "skills/list" }),
      ]);
      const tools = result?.tools as MenuItem[];
      const resources = guide.result?.skills as { uri: string }[];
      return [tools.length, tools.find(t => t.name === "admetos_read")!.inputSchema.required,
        resources.length, resources[0]!.uri];
    };
    const ticket = [4, ["name", "ifReadMatches"], 1, ticketGuide];
    const common = [12, ["name"], 7, "admetos://skills/admetos-setup/SKILL.md"];
    const agent = [4, ["name"], 1, "admetos://skills/admetos-agent-reads/SKILL.md"];
    expect(await Promise.all([key, regular, run, w.key, key].map(menus))).toEqual([ticket, common, agent, common, ticket]);

    // An opt-in for the sandbox can change only the presentation fields.
    const view = createGatewayClient({ url: base, client: { name: "negotiated", version: "1" },
      async fetch(input, init) {
        const message = JSON.parse(String(init?.body));
        message.params._meta["io.modelcontextprotocol/clientCapabilities"] = {
          extensions: { "io.modelcontextprotocol/ui": { mimeTypes: ["text/html;profile=mcp-app"] } },
        };
        return server.fetch(new Request(input, { ...init, body: JSON.stringify(message) }));
      },
    });
    const shown = (await view.request({ ...auth(key), id: 1, method: "tools/list" })).result?.tools as
      (MenuItem & { _meta: { ui: { resourceUri?: string; visibility: string[] } } })[];
    expect(shown.map(t => t.name)).toEqual(four);
    expect(shown.filter(t => t._meta.ui.resourceUri).map(t => t.name)).toEqual(["admetos_search"]);
    for (const tool of shown) expect(tool._meta.ui.visibility).toEqual(["model"]);
    const uri = shown[0]!._meta.ui.resourceUri;
    const resource = await legacy(server, key, "", "resources/read", { uri });
    expect(resource.result?.contents).toEqual([expect.objectContaining({ uri, mimeType: "text/html;profile=mcp-app" })]);
    expect((await legacy(server, run, "", "resources/read", { uri })).error?.code).toBe(-32002);

    const single = names.slice(1);
    const report = await api.checkReadBudget({ ...auth(key), names: single });
    expect(report).toMatchObject({ complete: true, fits: true, budget: { mode: "shared" } });
    const answer = await api.readPrepared({ ...auth(key), prepared: report.prepared!,
      reads: [{ name: single[0]!, arguments: { query: "approved search" } }] });
    expect(answer.complete).toBe(true);
    expect(w.policy.requests).toHaveLength(1);
    expect(await menus(key)).toEqual(ticket);
  } finally { w.sqlite.close(); }
}, 30_000);
