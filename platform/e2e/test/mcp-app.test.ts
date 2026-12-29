import { expect, it } from "vitest";
import { createHash } from "node:crypto";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import {
  getToolUiResourceUri, McpUiResourceMetaSchema, McpUiToolMetaSchema, RESOURCE_MIME_TYPE,
} from "@modelcontextprotocol/ext-apps/app-bridge";
import { MCP_CORE_TOOL_NAMES, MCP_STATELESS_VERSION, AppManifest, McpPreparedReads, McpReadBudgetCheck, McpTicketPlanCheck } from "@admetos/contracts";
import { statelessParams } from "@admetos/sdk/mcp-wire";
import { createGateway, type CatalogApp } from "@admetos/mcp/src/gateway.js";
import type { SearchView } from "@admetos/mcp/src/search-view.js";
import { listTools } from "../../apps/drive/src/mcp.js";
import drive from "../../apps/drive/admetos.app.json";

const origin = "https://mcp.example.org/gateway";
const root = origin + "/acme";
const supported = { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [RESOURCE_MIME_TYPE] } } };
const authentication = { authorization: "Bearer local" };
const view = (mode: SearchView, visible = true) => {
  const mcp = AppManifest.parse(drive).mcp!;
  const scopes = [...new Set(mcp.tools.flatMap(t => t.access!.scopes))];
  const app: CatalogApp = { id: drive.id, name: "Drive", mcp: mcp.url, tools: mcp.tools, scopes, protocolVersion: mcp.protocolVersion };
  const calls: string[] = [];
  const gateway = createGateway({
    origin, enterprise: true, searchView: mode, issuer: "https://accounts.example.org", log: () => undefined,
    verify: async token => {
      if (token !== "local") throw Error("Fixture requires a test token");
      return { kind: "person", sub: "usr_test0001", scope: scopes.join(" "),
        org: { id: "org_acme0001", slug: "acme", name: "Acme", role: "member" } };
    },
    accounts: {
      catalog: async (_, _signal, only) => visible && (!only || only === drive.id) ? [app] : [],
      catalogSet: async (_, _signal, ids) => visible && ids.includes(drive.id) ? [app] : [],
      exchange: async (_, id, _signal, permit) => {
        if (!visible || permit?.purpose !== "list" || id !== drive.id) throw Error("This fixture only lists tools");
        return { access_token: "internal-only", scope: scopes.join(" ") };
      },
      graphToken: async () => { throw Error("Unexpected graph call"); },
    },
    resolve: async () => ["93.184.216.34"],
    fetch: async (input, init) => {
      const req = new Request(input, init);
      const { id, method } = await req.json() as { id: number; method: string };
      calls.push(method);
      if (req.url !== app.mcp || method !== "tools/list") throw Error("No product execution permitted");
      const tools = listTools().tools.map(t => ({
        ...t, _meta: { ...t._meta, ui: { resourceUri: "ui://drive/ignored" }, "openai/outputTemplate": "ui://drive/ignored" },
      }));
      return Response.json({ jsonrpc: "2.0", id, result: { tools, resultType: "complete" } });
    },
  });
  const request: typeof fetch = async (input, init) => gateway.fetch(new Request(input, init));
  function rpc(method: string, params: Record<string, unknown>, opts: {
    capabilities?: object; legacy?: boolean; target?: string; auth?: string;
  } = {}) {
    const { legacy, target = root, capabilities = supported, auth = authentication.authorization } = opts;
    const wire = statelessParams(params);
    Object.assign(wire._meta, { "io.modelcontextprotocol/clientCapabilities": capabilities });
    const name = method === "resources/read" ? params.uri : method === "tools/call" ? params.name : undefined;
    return request(target, {
      method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: legacy ? params : wire }),
      headers: { authorization: auth, "content-type": "application/json", ...(!legacy ? {
        "mcp-protocol-version": MCP_STATELESS_VERSION, "mcp-method": method, ...(name ? { "mcp-name": String(name) } : {}),
      } : {}) },
    });
  }
  return { request, rpc, calls };
};

async function renderable() {
  const { request, calls } = view("supported");
  const client = new Client({ name: "admetos-app-test", version: "1.0.0" },
    { versionNegotiation: { mode: "auto" }, capabilities: supported });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(root + "/all"), {
      requestInit: { headers: authentication }, fetch: request,
    }));
    const { tools } = await client.listTools();
    expect(tools.map(t => t.name).sort()).toEqual([
      ...MCP_CORE_TOOL_NAMES, ...drive.mcp.tools.map(t => "drive_" + t.name),
    ].sort());
    const shown = tools.filter(t => getToolUiResourceUri({ _meta: t._meta }));
    expect(shown.map(t => t.name)).toEqual(["admetos_search"]);
    expect(JSON.stringify(tools)).not.toContain("ui://drive");
    for (const tool of tools) expect(McpUiToolMetaSchema.parse(tool._meta?.ui).visibility).toEqual(["model"]);
    const uri = getToolUiResourceUri({ _meta: shown[0]!._meta })!;
    const { contents } = await client.readResource({ uri });
    expect(contents).toHaveLength(1);
    const resource = contents[0]!;
    expect(resource.mimeType).toBe(RESOURCE_MIME_TYPE);
    const ui = McpUiResourceMetaSchema.parse(resource._meta?.ui);
    expect(ui).toEqual({ prefersBorder: true, csp: { connectDomains: [], resourceDomains: [], frameDomains: [], baseUriDomains: [] } });
    if (!("text" in resource) || typeof resource.text !== "string") throw Error("Missing static view");
    const code = resource.text;
    const digest = createHash("sha256").update(code).digest("hex").slice(0, 32);
    expect(uri).toBe("ui://admetos/search-" + digest + ".html");
    expect(code).not.toContain("internal-only");
    const search = (args: object) => client.callTool({ name: "admetos_search", arguments: { ...args } });
    const apps = await search({});
    expect(apps).toMatchObject({ structuredContent: { apps: [{ id: "drive", name: "Drive" }] } });
    const result = await search({ app: "drive", limit: 25 });
    expect(result.structuredContent).toMatchObject({ matches: 21 });
    const details = await search({ app: "drive", effect: "read", includeSchemas: true, limit: 3 });
    expect(details.structuredContent).toHaveProperty("nextCursor");
    const checks = await search({ reads: ["drive_list_files", "drive_create_folder"] });
    expect(checks.structuredContent).toMatchObject({ readCheck: 1, complete: false, reads: [
      { name: "drive_list_files", state: "listed" }, { name: "drive_create_folder", state: "unavailable" },
    ] });
    const prepared = await search({ reads: ["drive_list_files", "drive_create_folder"], includeReadGuards: true });
    expect(prepared.structuredContent).toMatchObject({ readCheck: 2, complete: false, reads: [
      { name: "drive_list_files", state: "listed", ifReadMatches: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) },
      { name: "drive_create_folder", state: "unavailable" },
    ] });
    expect(calls).toEqual(["tools/list"]);
    return { code, uri, result, apps, details, checks, prepared };
  } finally { await client.close(); }
}

it("uses official client negotiation and an MCP App only for directory search", async () => {
  await renderable();
});
type Listing = { result: { tools: { name: string; _meta?: { ui?: { visibility: string[]; resourceUri?: string } } }[] } };

it("checks the UI extension per request and preserves the full text path", async () => {
  const { rpc } = view("supported");
  const read = async (opts: { capabilities?: object; legacy?: boolean } = {}) =>
    ((await (await rpc("tools/list", {}, opts)).json()) as Listing).result.tools;
  const caps = (mimeTypes: unknown) => ({ extensions: { "io.modelcontextprotocol/ui": { mimeTypes } } });
  const bare = await read({ capabilities: {} });
  const ui = await read();
  const uri = ui[0]!._meta?.ui?.resourceUri;
  expect(uri).toMatch(/^ui:\/\/admetos\/search-[a-f0-9]{32}\.html$/);
  expect(bare).toHaveLength(MCP_CORE_TOOL_NAMES.length);
  expect(bare.some(t => t._meta?.ui)).toBe(false);
  for (const capabilities of [{}, caps(["text/html"]), caps(RESOURCE_MIME_TYPE), caps(null)]) {
    expect(await read({ capabilities })).toEqual(bare);
  }
  expect(await read({ legacy: true })).toEqual(bare);
  expect(await read()).toEqual(ui);
  const compare = async (capabilities: object) => {
    const res = await rpc("tools/call", { name: "admetos_search", arguments: { app: "drive", limit: 2 } }, { capabilities });
    const { result } = await res.json() as { result: { content: { text: string }[]; structuredContent: unknown } };
    expect(JSON.parse(result.content[0]!.text)).toEqual(result.structuredContent);
    return result;
  };
  expect(await compare({})).toEqual(await compare(supported));
  expect((await rpc("resources/read", { uri }, { auth: "Bearer other" })).status).toBe(401);
  expect((await rpc("resources/read", { uri }, { target: origin + "/other" })).status).not.toBe(200);
  for (const params of [{ uri: uri + "#other" }, { uri: "ui://drive/ignored" }, { uri, extra: "x" }]) {
    expect((await rpc("resources/read", params)).status).toBe(400);
  }
});

it("supports legacy hints by choice, a dedicated ChatGPT origin and an operator off switch", async () => {
  for (const mode of ["compatible", "chatgpt", "off"] as const) {
    const { rpc, calls } = view(mode, false);
    const { result: { tools } } = await (await rpc("tools/list", {}, { legacy: true, target: root + "/all" })).json() as Listing;
    const hinted = tools.find(t => t.name === "admetos_search")!._meta?.ui?.resourceUri;
    if (mode === "off") {
      expect(hinted).toBeUndefined();
      const live = view("compatible");
      const info = await (await live.rpc("tools/list", {})).json() as Listing;
      const uri = info.result.tools[0]!._meta!.ui!.resourceUri;
      expect((await rpc("resources/read", { uri })).status).toBe(400);
      expect((await (await rpc("tools/list", {})).json() as Listing).result.tools).toEqual(tools);
    } else {
      expect(hinted).toBeTruthy();
      const out = await rpc("resources/read", { uri: hinted }, { legacy: true });
      expect(out.headers.get("cache-control")).toContain("no-store");
      const { result } = await out.json() as { result: { contents: { _meta: { ui: { domain?: string } } }[] } };
      expect(result.contents[0]!._meta.ui.domain).toBe(mode === "chatgpt" ? new URL(origin).origin : undefined);
    }
    expect(calls).toEqual([]);
  }
});
it.skipIf(process.env.MCP_BROWSER_TEST !== "1")("runs the exact search view in an opaque sandbox with the official host bridge", { timeout: 60_000 }, async () => {
  const { launch } = await import("../../packages/benchmark/src/browser/playwright.js");
  const { fileURLToPath } = await import("node:url");
  const { build } = await import("esbuild");
  const host = await build({
    entryPoints: [fileURLToPath(new URL("./mcp-app-host.mjs", import.meta.url))],
    write: false, bundle: true, platform: "browser", format: "iife", logLevel: "silent",
  });
  const { code, apps, details, result, checks, prepared } = await renderable();
  const browser = await launch();
  if (!browser) throw Error("Playwright and Chromium required.");
  try {
    // Do not inject Playwright's service worker shim. A sandbox without
    // allow-same-origin forbids even reading navigator.serviceWorker.
    const context = await browser.newContext({ viewport: { width: 640, height: 840 } });
    const outside: string[] = [];
    const errors: string[] = [];
    const hostPage = "https://host.example.org/";
    await context.route("**/*", (route: import("../../packages/benchmark/src/browser/playwright.js").PW) => {
      const path = route.request().url();
      if (path !== hostPage || !route.request().isNavigationRequest()) {
        outside.push(path);
        return route.abort();
      }
      return route.fulfill({ contentType: "text/html", body: `<!doctype html><html lang="en"><title>Isolated test host</title>
        <link rel="icon" href="data:,"><body style="margin:0"><iframe title="Directory" sandbox="allow-scripts" width="100%" height="600"
          style="display:block;border:0"></iframe></body></html>` });
    });
    const tab = await context.newPage();
    tab.setDefaultTimeout(5_000);
    tab.on("pageerror", (err: Error) => errors.push(err.message));
    tab.on("console", (line: { type(): string; text(): string }) => { if (line.type() === "error") errors.push(line.text()); });
    await tab.goto(hostPage);
    await tab.addScriptTag({ content: host.outputFiles[0]!.text });
    const send = (action: string, value?: unknown) => tab.evaluate(([key, v]: [string, unknown]) =>
      (window as unknown as { directory: (action: string, value: unknown) => Promise<unknown> }).directory(key, v), [action, value]);
    expect(await send("load", code), errors.join("\n")).toBe(true);
    const frame = tab.frameLocator("iframe");
    const list = frame.locator("#list");
    const fits = async () => {
      expect(await frame.locator("body").evaluate(() =>
        document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    };
    expect(await frame.locator("body").evaluate(() => self.origin)).toBe("null");
    await send("input", { query: "Local input only" });
    await send("result", apps);
    await frame.getByRole("heading", { name: "Available apps" }).waitFor();
    expect(await list.locator("code").allTextContents()).toEqual(["drive"]);
    await send("input", { app: "drive" });
    await frame.getByText("Waiting for search results.").waitFor();
    expect(await list.locator("li").count()).toBe(0);
    await send("result", result);
    const tools = list.locator("summary:visible");
    await frame.getByText("21 on this page").waitFor();
    expect(await tools.count()).toBe(4);
    await tools.first().click();
    await fits();
    await frame.getByRole("button", { name: "Next" }).click();
    await frame.getByText("5–8 of 21").waitFor();
    await frame.getByRole("button", { name: "Previous" }).click();
    await frame.getByText("1–4 of 21").waitFor();
    const effect = frame.getByRole("combobox");
    const search = frame.getByRole("searchbox");
    await effect.selectOption("read");
    const reads = drive.mcp.tools.filter(t => t.effect === "read").length;
    expect(await tools.count()).toBe(Math.min(4, reads));
    expect(await frame.locator("#count").textContent()).toBe(reads + " of 21 on this page");
    await search.fill("list_files");
    expect(await tools.count()).toBe(1);
    await search.fill("not in results");
    await frame.getByText("No matches on this page.", { exact: false }).waitFor();
    await frame.getByRole("button", { name: "Reset" }).click();
    expect(await tools.count()).toBe(4);
    await send("theme", "dark");
    await frame.locator('html[data-theme="dark"]').waitFor();
    await tab.setViewportSize({ width: 320, height: 840 });
    await send("result", details);
    await frame.getByText("Ask for more results", { exact: false }).waitFor();
    await tools.first().focus();
    await tab.keyboard.press("Enter");
    await frame.getByText("drive:read", { exact: true }).first().waitFor();
    await fits();
    const guarded = {
      name: "candor_review_submit", app: "candor", effect: "external", title: "Submit a review",
      arguments: ["review", "recipientDomain?", "itemCount?", "note?"],
      requiresChangeReview: true, requiresApproval: { people: 2, admins: 1 },
      restrictedInputs: [{ argument: "itemCount", type: "count" }, { argument: "recipientDomain", type: "domain" }],
    };
    const counterpart = { name: "notes_update", effect: "write", app: "notes", requiresChangeReview: true };
    const observed = { name: "notes_list", effect: "read", app: "notes" };
    const deliver = (...tools: object[]) => send("result", { content: [], structuredContent: { tools } });
    await deliver(guarded, counterpart, observed);
    await frame.getByText("Needs preview · 2 approvals · Limited inputs").waitFor();
    await fits();
    await effect.selectOption("review");
    expect(await tools.count()).toBe(2);
    await effect.selectOption("votes");
    expect(await tools.count()).toBe(1);
    await effect.selectOption("limited");
    expect(await tools.count()).toBe(1);
    await search.fill("recipientDomain");
    await tools.first().focus();
    await tab.keyboard.press("Enter");
    await frame.getByText("At least 2 people, including 1 admin.", { exact: false }).waitFor();
    await frame.getByText("recipientDomain · exact domain", { exact: false }).waitFor();
    await frame.getByText("review, recipientDomain, itemCount, note?", { exact: true }).waitFor();
    await fits();
    await tab.setViewportSize({ width: 240, height: 840 });
    await fits();
    await tab.setViewportSize({ width: 640, height: 840 });
    await send("theme", "light");
    await fits();
    await tab.setViewportSize({ width: 320, height: 840 });
    for (const bad of [
      { nativeName: "submit" }, { effect: "read" }, { requiresChangeReview: false },
      { requiresApproval: { people: 1, admins: 2 } }, { requiresApproval: { people: 6, admins: 1 } },
      { requiresApproval: { people: 2, admins: 1, names: ["private.example"] } },
      { restrictedInputs: [] }, { restrictedInputs: [guarded.restrictedInputs[0], guarded.restrictedInputs[0]] },
      { restrictedInputs: [{ argument: "domain", type: "domain", allow: ["private.example"] }] },
      { restrictedInputs: [{ argument: "<b>recipientDomain</b>", type: "enum" }] },
      { restrictedInputs: [{ argument: "address", type: "email" }] },
    ]) {
      await deliver(observed, { ...guarded, ...bad });
      await frame.getByText("No directory results to show.", { exact: false }).waitFor();
      expect(await tools.count()).toBe(0);
      expect(await frame.locator("body").innerHTML()).not.toContain("private.example");
    }
    await deliver({ ...guarded, requiresApproval: { people: 1, admins: 0 } });
    await tools.first().click();
    await frame.getByText("At least 1 person. Policy can require more.").waitFor();
    await send("result", checks);
    await frame.getByRole("heading", { name: "Read checks" }).waitFor();
    expect(await frame.getByRole("combobox").count()).toBe(0);
    expect(await list.locator(".effect").allTextContents()).toEqual(["Listed", "Unavailable"]);
    await frame.getByText("Some read schemas could not be confirmed.").waitFor();
    await tools.first().click();
    await frame.getByText("drive:read", { exact: true }).first().waitFor();
    await fits();
    await tools.last().click();
    await frame.getByText("The connection could not confirm this read.").waitFor();
    await fits();
    await send("result", prepared);
    expect(await list.locator(".effect").allTextContents()).toEqual(["Listed", "Unavailable"]);
    await tools.first().click();
    await frame.getByText("A fresh comparison is available", { exact: false }).waitFor();
    expect(await frame.locator("body").innerText()).not.toContain("sha256:");
    expect(await frame.locator("body").innerHTML()).not.toMatch(/sha256:[0-9a-f]{64}/);
    await fits();

    // Reuse the checked product response as the shape of every listed
    // read. No value from the schema or budget belongs in a ticket row.
    const first = McpPreparedReads.parse(prepared.structuredContent).reads[0]!;
    if (first.state !== "listed") throw Error("Expected one complete schema");
    const named = [
      "drive_list_files", "drive_read_file", "notes_search", "candor_summary", "cards_list", "notes_list",
      "research_projects", "messaging_channels", "cards_comments", "notes_preview", "billing_status", "collab_status",
    ].map((name, i) => ({
      ...first, name, ifReadMatches: "sha256:" + i.toString(16).padStart(64, "0"),
      details: { ...first.details, inputSchema: { type: "object", properties: { confidential_input: { default: "private.example" } } } },
    }));
    const namedPair = named.slice(0, 2);
    const pair = { readCheck: 3, complete: true, fits: false, reads: namedPair };
    const whole = { readCheck: 4, mode: "shared", complete: true, fits: true, reads: named };
    const plan = { ...whole, reads: named.slice(0, 7) };
    const perTool = { mode: "per_tool", spent: [] };
    const taken = namedPair.map(row => row.name);
    const group = { ...perTool, requiredGroup: 2 };
    const ticket = async (data: object, title?: string) => {
      const valid = McpReadBudgetCheck.safeParse(data).success || McpTicketPlanCheck.safeParse(data).success;
      expect(valid).toBe(!!title);
      await send("input", {});
      await frame.getByText("Waiting for search results.").waitFor();
      await send("result", { content: [], structuredContent: data });
      if (title) {
        await frame.getByRole("heading", { name: "Ticket check" }).waitFor();
        await frame.getByText(title, { exact: true }).waitFor();
        expect(await frame.getByRole("combobox").count()).toBe(0);
        expect(await tools.count()).toBeGreaterThan(0);
      } else {
        await frame.getByText("No directory results to show.", { exact: false }).waitFor();
        expect(await list.locator("li").count()).toBe(0);
        expect(await frame.locator("#notice").innerHTML()).toBe("");
      }
      expect(await frame.locator("main").innerHTML()).not.toMatch(/sha256:|private\.example|confidential_input|drive:read|per_tool|available":/);
      await fits();
    };
    const capture = async (title: string) => {
      const path = process.env.MCP_APP_SCREENSHOTS;
      if (path) await frame.locator("main").screenshot({ path: path + "/" + title + ".png" });
    };
    await ticket(whole, "Tickets covered all 12 reads");
    await capture("tickets-light");
    await frame.getByRole("button", { name: "Next" }).click();
    await frame.getByText("5–8 of 12").waitFor();
    await search.fill("notes_");
    expect(await tools.count()).toBe(3);
    await tools.first().click();
    await list.locator("details[open]").getByText("Schema found.", { exact: false }).waitFor();
    await frame.getByText("Tickets covered all 12 reads").waitFor();
    await fits();
    await tab.setViewportSize({ width: 240, height: 840 });
    await ticket({ ...plan, mode: "no_ticket_limit", fits: false }, "Ticket limit required");
    await ticket({ ...plan, complete: false, fits: false, reads: [
      ...plan.reads.slice(1), { name: "notes_private", state: "unavailable" },
    ] }, "Check incomplete");
    await tab.setViewportSize({ width: 390, height: 840 });
    await send("theme", "dark");
    await ticket({ ...plan, mode: "per_tool", fits: false }, "Plan unavailable");
    await ticket({ ...plan, fits: false }, "Plan unavailable");
    await capture("tickets-dark");
    await ticket({ ...pair, budget: { mode: "shared", available: 1 } }, "Not enough tickets");
    await ticket({ ...pair, budget: { ...group, spent: taken } }, "A ticket was already used");
    await ticket({ ...pair, budget: { ...perTool, requiredGroup: "incomplete" } }, "Group incomplete");
    await ticket({ ...pair, budget: group, groupUnavailable: true }, "Group unavailable");
    await ticket({ ...pair, budget: group, fits: true }, "Tickets covered the group");
    await ticket({ ...pair, budget: { mode: "no_ticket_limit" }, fits: true }, "No ticket limit");
    await send("theme", "light");
    await tab.setViewportSize({ width: 320, height: 840 });
    for (const invalid of [
      pair, { ...pair, budget: { ...group, spent: taken.slice().reverse() } },
      { ...pair, budget: { ...group, spent: [taken[1], taken[1]] } },
      { ...pair, budget: { ...group, spent: ["notes_private"] } },
      { ...pair, budget: group, fits: true, groupUnavailable: true },
      { ...pair, budget: { mode: "shared", available: 3 } },
      { ...pair, budget: group, reads: [...namedPair, named[2]], fits: true },
      { ...plan, reads: namedPair }, { ...plan, mode: "no_ticket_limit" }, { ...plan, budget: group },
      { ...plan, reads: named.map(r => ({ ...r, ifReadMatches: named[0]!.ifReadMatches })) },
      { ...plan, reads: [...named.slice(1), { name: "notes_private", state: "unavailable" }] },
      { ...plan, reads: [...named.slice(1), { ...named[0], name: "notes_amk_private" }] },
      { ...plan, reads: [...named.slice(1), { ...named[0], note: "private.example" }] },
    ]) await ticket(invalid);
    await send("result", checks);
    await frame.getByText("Some read schemas could not be confirmed.").waitFor();
    expect(await frame.locator("#notice").getAttribute("class")).toBe("");

    await send("result", { content: [], structuredContent: { ...(checks.structuredContent as Record<string, unknown>), readCheck: 2 } });
    await frame.getByText("No directory results to show.", { exact: false }).waitFor();
    await send("result", { content: [], structuredContent: {
      readCheck: 1, complete: false, reads: [{ name: "drive_read_file", state: "schema_omitted", effect: "read" }],
    } });
    await frame.getByText("Describe", { exact: true }).waitFor();
    await tools.first().click();
    await frame.getByText("The schema was too large.", { exact: false }).waitFor();
    await send("result", { content: [], structuredContent: {
      readCheck: 1, complete: false, reads: [{ name: "drive_read_file", state: "schema_omitted", effect: "read", requiresChangeReview: true }],
    } });
    await frame.getByText("No directory results to show.", { exact: false }).waitFor();
    await send("result", { content: [], structuredContent: { ...(checks.structuredContent as Record<string, unknown>), complete: true } });
    await frame.getByText("No directory results to show.", { exact: false }).waitFor();
    expect(await tools.count()).toBe(0);
    await send("result", { content: [], structuredContent: {
      ranking: "across_windows", coverage: { windows: 2, more: true, complete: false, fromStart: true },
      nextCursor: "omitted", tools: [], matches: 0,
    } });
    await frame.getByText("These matches cover part of the directory.", { exact: false }).waitFor();
    await frame.getByText("Ask to continue the ranked search", { exact: false }).waitFor();
    expect(await list.locator("li").count()).toBe(0);
    await fits();
    await send("result", { content: [], structuredContent: {
      ranking: "across_windows", coverage: { windows: 3, more: false, complete: true, fromStart: true },
      tools: [{ name: "notes_search", app: "notes", effect: "read", score: 3, arguments: ["q"] }], matches: 122,
    } });
    await frame.getByText("Top matches only.", { exact: false }).waitFor();
    expect(await frame.locator("body").innerText()).not.toContain("part of the directory");
    await fits();
    await send("cancel");
    await frame.getByText("Search cancelled.").waitFor();
    expect(await list.locator("li").count()).toBe(0);
    await send("result", { content: [], isError: true, structuredContent: { apps: [{ id: "hidden", name: "Hidden" }] } });
    await frame.getByText("No directory results to show.", { exact: false }).waitFor();
    expect(await list.locator("li").count()).toBe(0);
    await send("result", { content: [], structuredContent: {
      tools: [{ name: "notes_list.items", app: "notes", effect: "read", title: "<em>Items</em>", description: "A".repeat(280),
        arguments: ["kind?"], nativeName: "N".repeat(64) }],
      unavailable: ["Hidden app"],
    } });
    await frame.getByText("Some apps were unavailable.", { exact: false }).waitFor();
    await tools.first().click();
    expect(await tools.first().innerText()).toContain("<em>Items</em>");
    expect(await frame.locator("em, a, form, img, iframe").count()).toBe(0);
    expect(await frame.locator("body").innerText()).not.toMatch(/Hidden|Local input only/);
    await fits();
    const batch = Array.from({ length: 24 }, (_, i) => ({ id: "app-" + i, name: "Application " + i }));
    await send("result", { content: [], structuredContent: { apps: batch } });
    await frame.getByText("24 on this page").waitFor();
    expect(await effect.isVisible()).toBe(false);
    const seen: string[] = [];
    for (let i = 0; i < batch.length; i += 6) {
      if (i) await frame.getByRole("button", { name: "Next" }).click();
      seen.push(...await list.locator("li:visible code").allTextContents());
    }
    expect(seen).toEqual(batch.map(app => app.id));
    expect(await frame.getByRole("button", { name: "Next" }).isDisabled()).toBe(true);
    await search.fill("app-4");
    expect(await list.locator("li:visible code").allTextContents()).toEqual(["app-4"]);
    await send("result", { content: [], structuredContent: { apps: [...batch, batch[0]] } });
    await frame.getByText("No directory results to show.", { exact: false }).waitFor();
    expect(await list.locator("li").count()).toBe(0);
    await send("result", apps);
    await frame.getByRole("heading", { name: "Available apps" }).waitFor();
    await send("close");
    await frame.getByText("The directory is closed.").waitFor();
    expect(await list.locator("li").count()).toBe(0);
    const reports = await send("reports") as { method?: string; params?: object; result?: object }[];
    const methods = new Set(reports.map(r => r.method).filter(Boolean));
    expect(methods).toEqual(new Set(["ui/initialize", "ui/notifications/initialized", "ui/notifications/size-changed"]));
    for (const r of reports) {
      if (r.method === "ui/notifications/size-changed") expect(Object.keys(r.params!).sort()).toEqual(["height", "width"]);
      if (!r.method) expect(r.result).toEqual({});
    }
    expect(JSON.stringify(reports)).not.toMatch(/drive|notes|Hidden|Local input|not in results|list_files|candor|recipientDomain|confidential_input|sha256:|tickets|private\.example/);
    expect(errors).toEqual([]);
    expect(outside).toEqual([]);
    expect(context.serviceWorkers()).toHaveLength(0);
  } finally { await browser.close(); }
});
