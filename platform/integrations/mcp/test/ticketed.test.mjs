import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build, render, version } from "../build.mjs";
import { collect } from "../client-guides.mjs";
import { addLocalGuides } from "../private-guides.mjs";
import { example } from "./client-guide-fixture.mjs";

const base = { base: "https://gateway.example/tools", issuer: "https://accounts.example", workspace: "lakes", surface: "core" };
const site = { ...base, profile: "ticketed" };
const url = base.base + "/" + base.workspace;
const root = fileURLToPath(new URL("../", import.meta.url));
const plugins = ["chatgpt", "claude", "grok-cli", "grok-build", "cursor", "gemini", "portable"];
const label = "admetos-tickets";
const skill = "admetos-ticket-reads";
const guidePath = "/skills/" + skill + "/SKILL.md";
const menu = ["admetos_search", "admetos_describe", "admetos_read", "admetos_read_group"];
const key = "amk_" + "x".repeat(40);
const sha = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const evidence = data => { if (process.env.MCP_EVIDENCE) console.log("MCP_TICKET_CLIENT " + JSON.stringify(data)); };
const flags = options => Object.entries(options).flatMap(([name, value]) => ["--" + name, value]);
const run = (program, ...args) => {
  const py = program.endsWith(".py");
  return spawnSync(py ? "python3" : process.execPath,
    [...(py ? ["-B"] : []), join(root, program), ...args], { encoding: "utf8", timeout: 30_000 });
};

async function fixture(t) {
  const temp = await mkdtemp(join(tmpdir(), "ticketed-client-"));
  t.after(() => rm(temp, { force: true, recursive: true }));
  const out = join(temp, "out");
  await build({ ...site, out });
  return { temp, out };
}

test("isolates personal tickets across host manifests, release entries and unpacked guides", async () => {
  const files = await render(site);
  const json = file => JSON.parse(files.get(file));
  const inventory = json("inventory.json");
  assert.deepEqual(inventory.skills, [skill]);
  assert.equal(inventory.profile, "ticketed");
  assert.equal(inventory.url, url);
  assert.equal(inventory.surface, "core");
  const text = await readFile(join(root, "agents", skill, "SKILL.md"), "utf8");
  assert.deepEqual([...files], [...await render(site)]);
  for (const [path, value] of files) {
    if (typeof value !== "string") continue;
    assert.doesNotMatch(value, /amk_[A-Za-z0-9]{40}|__ADMETOS_URL__|__TICKET_|{{\w+}}|clientSecret/);
    if (path.endsWith(".json")) json(path);
    if (path.endsWith("SKILL.md")) assert.equal(value, text);
  }
  for (const client of [...plugins, "http"]) {
    assert.deepEqual(inventory.files.filter(f => f.startsWith(client + "/skills/")), [client + guidePath]);
    assert.equal(files.get(client + guidePath), text);
  }
  assert.ok(!files.has("http/workflows.json"));
  const entry = json("http/guides.json");
  assert.equal(entry.server, url);
  assert.equal(entry.skills.length, 1);
  const uri = "admetos:/" + guidePath;
  assert.equal(entry.skills[0].uri, uri);
  assert.deepEqual(entry.skills[0].resources, [{ uri, size: Buffer.byteLength(text), digest: sha(text) }]);
  for (const client of ["claude", "grok-cli"]) {
    assert.equal(json(client + "/.claude-plugin/plugin.json").name, label);
    assert.deepEqual(json(client + "/.mcp.json"), { [label]: { type: "http", url } });
  }
  for (const client of ["cursor", "grok-build"]) {
    assert.equal(json(client + "/.cursor-plugin/plugin.json").name, label);
    assert.deepEqual(json(client + "/mcp.json").mcpServers, { [label]: { url } });
  }
  for (const client of ["chatgpt", "portable"]) {
    assert.equal(json(client + "/plugin.json").name, label);
    const server = json(client + "/mcp.json").mcpServers;
    assert.deepEqual(Object.keys(server), [label]);
    assert.equal(server[label].url, url);
    assert.equal(server[label].type, "streamable-http");
  }
  const app = json("chatgpt/plugin.json").extensions["com.openai"];
  assert.deepEqual(app.interface.capabilities, ["Read"]);
  assert.equal(app.onboardingSkill, "." + guidePath);
  const auth = json("chatgpt/mcp.json").mcpServers[label].extensions["com.openai"].auth;
  assert.deepEqual([auth.resource, auth.authorizationServerBase, auth.client.mode], [url, site.issuer, "dcr"]);
  for (const file of ["gemini/gemini-extension.json", "http/gemini-settings.json"]) {
    const servers = json(file).mcpServers;
    assert.deepEqual(Object.keys(servers), [label]);
    const spec = servers[label];
    assert.deepEqual([spec.url, spec.includeTools, spec.trust], [url, menu, false]);
  }
  assert.deepEqual(json("http/connection.json").requiredTools, menu);
  for (const file of ["http/mcp.json", "http/cursor.json", "stdio/mcp.json"]) {
    assert.deepEqual(Object.keys(json(file).mcpServers), [label]);
  }
  assert.ok(files.get("http/codex.toml").includes("enabled_tools = " + JSON.stringify(menu)));
  for (const surface of ["core", "all"]) {
    const opts = { ...base, surface, product: ["drive"] };
    assert.deepEqual([...await render(opts)], [...await render({ ...opts, profile: "standard" })]);
  }
  evidence({ plugins, label, menu, skill, bytes: Buffer.byteLength(text), digest: sha(text) });
});

test("requires an independently selected profile when checking every ZIP", async t => {
  const { temp, out } = await fixture(t);
  const zip = join(temp, "zip");
  const pack = run("pack.py", out, zip, "--kit");
  assert.equal(pack.status, 0, pack.stderr);
  for (const client of [...plugins, "kit"]) {
    const file = join(zip, label + "-" + client + "-" + version + ".zip");
    const check = run("verify.py", file, ...flags({ ...site, client }));
    assert.equal(check.status, 0, check.stderr);
    assert.equal(run("verify.py", file, ...flags({ ...base, client })).status, 1);
    if (client === "kit") {
      for (const bad of ["standard", "ticketed"]) {
        assert.notEqual(run("verify.py", file, ...flags({ ...site, client }), "--profile", bad).status, 0);
      }
    }
  }
});

test("never mixes personal tickets and ordinary guides, even after an address or profile switch", async t => {
  const { temp } = await fixture(t);
  const guide = JSON.stringify(example("notes")) + "\n";
  await writeFile(join(temp, "notes.guide.json"), guide);
  const input = await collect({ ...base, source: temp, guide: ["notes=" + sha(guide)] });
  const guides = join(temp, "pinned.json");
  await writeFile(guides, input.bytes);
  const pinned = { guides, "expect-guides": input.expected };
  const ordinary = await render({ ...base, ...pinned });
  assert.ok(ordinary.has("claude/skills/admetos-app-notes/SKILL.md"));
  const files = await render(site);
  await assert.rejects(addLocalGuides(files, base, input));
  await assert.rejects(addLocalGuides(await render(base), site, input));
  for (const diff of [pinned, { guides }, { "expect-guides": input.expected }, { surface: "all" },
    { product: ["drive"] }, { profile: null }, { profile: "TICKETED" }, { profile: ["ticketed"] }]) {
    await assert.rejects(render({ ...site, ...diff }));
  }
  const out = join(temp, "refused");
  for (const diff of [{ profile: "standard" }, { profile: "ticketed" }, { product: "drive" }, pinned]) {
    assert.equal(run("build.mjs", ...flags({ ...site, out }), ...flags(diff)).status, 1);
  }
  await assert.rejects(readFile(join(out, "inventory.json")), { code: "ENOENT" });
});

test("limits every xAI tool set to discovery and the two reviewed read wrappers", async t => {
  const { out } = await fixture(t);
  const { admetosTool, discovery } = await import(pathToFileURL(join(out, "xai/tool.mjs")));
  const original = process.env.ADMETOS_ACCESS_KEY;
  try {
    assert.deepEqual(discovery, menu.slice(0, 2));
    assert.ok(Object.isFrozen(discovery));
    delete process.env.ADMETOS_ACCESS_KEY;
    assert.throws(() => admetosTool());
    process.env.ADMETOS_ACCESS_KEY = key;
    assert.deepEqual(admetosTool(), { type: "mcp", server_label: "admetos_tickets", server_url: url,
      allowed_tools: discovery, authorization: "Bearer " + key });
    const core = [...menu, "admetos_change", "admetos_call", "admetos_object", "admetos_related", "admetos_brief",
      "admetos_fitness", "admetos_approval", "admetos_undo"];
    const allowed = [];
    for (let mask = 0; mask < 2 ** core.length; mask++) {
      const choice = core.filter((_, i) => mask & (1 << i));
      if (mask && mask < 16) {
        assert.deepEqual(admetosTool(choice).allowed_tools, choice);
        allowed.push(mask);
      } else assert.throws(() => admetosTool(choice));
    }
    for (const invalid of [[menu[0], menu[0]], [null], ["drive_list_files"], ["*"], menu[0], null]) {
      assert.throws(() => admetosTool(invalid));
    }
    evidence({ core, allowed });
  } finally {
    if (original === undefined) delete process.env.ADMETOS_ACCESS_KEY;
    else process.env.ADMETOS_ACCESS_KEY = original;
  }
});

const guard = "sha256:" + "0".repeat(64);
const pair = [{ name: "drive_list_files", ifReadMatches: guard },
  { name: "notes_find", arguments: { query: "example" }, ifReadMatches: guard }];
const wide = Array.from({ length: 7 }, (_, i) => "demo_item_" + i);
const plain = (properties, required = []) => ({ type: "object", properties, required, additionalProperties: false });
const list = (minItems, maxItems, items = { type: "string" }) => ({ type: "array", items, minItems, maxItems });
const flag = { type: "boolean", enum: [true] };
function catalogue(together = true, ticket = true) {
  const name = { type: "string" };
  const read = () => plain({ name, arguments: { type: "object" },
    ifReadMatches: { type: "string", pattern: "^sha256:[0-9a-f]{64}$" } }, ["name", "ifReadMatches"]);
  const schemas = [
    plain({ effect: { enum: ["read"] }, includeReadBudget: flag, reads: list(1, 6), ...(ticket && { ticketReads: list(7, 12) }) }),
    plain({ name }, ["name"]), read(),
    plain({ reads: list(2, 3, read()), ...(together && { requireAllTickets: flag }) }, ["reads"]),
  ];
  return { tools: menu.map((name, i) => ({
    name, inputSchema: schemas[i], annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: i < 2 },
    ...(!i && { _meta: { ui: { resourceUri: "ui://search/view" } } }),
  })) };
}

const reply = (id, result) => Response.json({ jsonrpc: "2.0", id, result });
function session(serve, handle) {
  const input = new PassThrough(), output = new PassThrough();
  const lines = createInterface({ input: output });
  const reader = lines[Symbol.asyncIterator]();
  const sent = [];
  let id = 0, fault;
  const running = serve(input, output, key, async (endpoint, init) => {
    try {
      assert.equal(endpoint, url);
      assert.equal(init.headers.authorization, "Bearer " + key);
      assert.equal(init.redirect, "manual");
      assert.equal(init.cache, "no-store");
      const frame = JSON.parse(init.body);
      if (frame.method === "tools/call") assert.equal(frame.params._meta["com.admetos/accept-credential"], false);
      sent.push(frame);
      return await handle(frame, init);
    } catch (e) { fault = e; throw e; }
  });
  function write(method, params = {}, notification = false) {
    input.write(JSON.stringify({ jsonrpc: "2.0", ...(!notification && { id: ++id }), method, params }) + "\n");
    return id;
  }
  async function read() {
    const { value } = await reader.next();
    assert.ok(value && !value.includes(key));
    return JSON.parse(value);
  }
  async function request(method, params) {
    const id = write(method, params);
    const response = await read();
    if (fault) throw fault;
    assert.equal(response.id, id);
    return response;
  }
  const call = (name, args = {}) => request("tools/call", { name, arguments: args });
  async function close() {
    input.end();
    await running;
    output.end();
    lines.close();
    if (fault) throw fault;
  }
  return { sent, write, read, request, call, close };
}

async function bridge(t) {
  const { out } = await fixture(t);
  const { serve } = await import(pathToFileURL(join(out, "stdio/bridge.mjs")));
  return serve;
}

test("refuses every incompatible combination of menu changes and closes on an incompatible relist", async t => {
  const serve = await bridge(t);
  const accepted = [];
  for (let mask = 0; mask < 256; mask++) {
    const entry = catalogue();
    const [search, describe, read, group] = entry.tools;
    if (mask & 1) describe.name = menu[0];
    if (mask & 2) entry.tools.push({ ...read, name: "drive_list_files" });
    if (mask & 4) read.inputSchema.required.pop();
    if (mask & 8) group.inputSchema.properties.reads.items.required.pop();
    if (mask & 16) describe.inputSchema.properties.previewChange = flag;
    if (mask & 32) delete search.inputSchema.properties.includeReadBudget;
    if (mask & 64) group.annotations.readOnlyHint = false;
    if (mask & 128) entry.nextCursor = "another";
    const s = session(serve, ({ id }) => reply(id, entry));
    try {
      const result = await s.request("tools/list");
      if (!result.error) accepted.push(mask);
      if (mask) {
        assert.equal(result.error.code, -32001);
        assert.equal((await s.call(menu[0])).error.code, -32001);
        assert.equal(s.sent.length, 1);
      } else assert.ok(!result.result.tools[0]._meta);
    } finally { await s.close(); }
  }
  assert.deepEqual(accepted, [0]);
  const other = [
    row => row.tools.pop(),
    row => row.tools[0].inputSchema.properties.effect.enum.push("write"),
    row => row.tools[1].inputSchema.additionalProperties = true,
    row => row.tools[2].annotations.idempotentHint = true,
    row => row.tools[2].inputSchema.properties.ifReadMatches.pattern = ".+",
    row => row.tools[3].inputSchema.properties.reads.maxItems = 4,
    row => row.tools[3].inputSchema.properties.requireAllTickets = { type: "boolean" },
    row => row.tools[3].inputSchema.required = [],
  ];
  for (const change of other) {
    const entry = catalogue();
    const s = session(serve, ({ id }) => reply(id, entry));
    try {
      assert.ok((await s.request("tools/list")).result);
      change(entry);
      assert.equal((await s.request("tools/list")).error.code, -32001);
      assert.equal((await s.call(menu[0])).error.code, -32001);
      assert.equal(s.sent.length, 2);
    } finally { await s.close(); }
  }
  evidence({ maskCount: 256, accepted, relists: other.length });
});

test("respects the separately offered ticket checks and whole-group debit options", async t => {
  const serve = await bridge(t);
  const optional = [];
  for (const together of [false, true]) for (const ticket of [false, true]) {
    const s = session(serve, ({ id, method }) => reply(id,
      method === "tools/list" ? catalogue(together, ticket) : { content: [] }));
    try {
      const ready = !!(await s.request("tools/list")).result;
      const offered = [
        [menu[0], { reads: pair.map(r => r.name), includeReadBudget: true }],
        [menu[0], { ticketReads: wide }],
        [menu[1], { name: "notes_find" }],
        [menu[2], pair[0]],
        [menu[3], { reads: pair }],
        [menu[3], { reads: pair, requireAllTickets: true }],
      ];
      const flags = [];
      for (const [name, args] of offered) flags.push(!!(await s.call(name, args)).result);
      assert.equal(ready, !ticket || together);
      assert.deepEqual(flags, [true, ticket, true, true, true, together].map(f => f && ready));
      assert.equal(s.sent.length, 1 + flags.filter(Boolean).length);
      optional.push({ together, ticket, ready, flags });
    } finally { await s.close(); }
  }
  evidence({ optional });
});

test("blocks unsupported requests locally before, during and after menu verification", async t => {
  const serve = await bridge(t);
  for (const invalid of ["", null, key + "y", key.slice(1), "oauth", "amk_" + "!".repeat(40)]) {
    await assert.rejects(serve(undefined, undefined, invalid), /protected|secret manager/);
  }
  let hold = false;
  const waiting = Promise.withResolvers();
  const s = session(serve, ({ id, method }) => {
    const list = method === "tools/list";
    const result = () => reply(id, list ? catalogue() : { content: [] });
    return list && hold ? waiting.promise.then(result) : result();
  });
  const read = { name: menu[2], arguments: pair[0] };
  try {
    const denied = async (method, args) => assert.equal((await s.request(method, args)).error.code, -32602);
    await denied("tools/call", { name: menu[0] });
    s.write("tools/call", read, true);
    assert.equal(s.sent.length, 0);
    assert.ok((await s.request("tools/list")).result);
    const local = [
      ["skills/get", { uri: "admetos://skills/admetos-change/SKILL.md" }],
      ["resources/read", { uri: "admetos://products/admetos-app-drive/SKILL.md" }],
      ["prompts/get", { name: "admetos-plan" }],
      ["prompts/get", { name: "admetos-inventory", arguments: { other: "" } }],
      ["tools/list", { cursor: "stale" }], ["tasks/get", {}],
      ["tools/call", { ...read, actor: "owner" }],
      ["tools/call", { name: ["admetos_read"], arguments: pair[0] }],
    ];
    for (const [method, args] of local) await denied(method, args);
    const invalid = [
      ["drive_list_files", {}], ["admetos_call", {}], ["admetos_object", {}], ["admetos_approval", {}],
      [menu[0], { effect: "write" }], [menu[0], { ticketReads: wide, reads: ["notes_find"] }],
      [menu[0], { ticketReads: wide.slice(1) }], [menu[0], { reads: wide }],
      [menu[0], { reads: ["notes_find", "notes_find"] }], [menu[0], { reads: [["notes_find"]] }],
      [menu[0], { query: key }], [menu[0], { includeReadBudget: true }], [menu[0], null],
      [menu[1], { name: "admetos_change" }], [menu[1], { name: "notes_find", idempotencyKey: "key" }],
      [menu[2], []], [menu[2], { name: "notes_find" }], [menu[2], { ...pair[0], ifReadMatches: guard + "0" }],
      [menu[2], { ...pair[0], name: "admetos_call" }], [menu[2], { ...pair[0], arguments: [] }],
      [menu[3], { reads: [pair[0]] }], [menu[3], { reads: [...pair, ...pair] }],
      [menu[3], { reads: [pair[0], pair[0]] }], [menu[3], { reads: pair, requireAllTickets: false }],
      [menu[3], { reads: [pair[0], { name: "notes_find" }] }],
      [menu[3], { reads: [pair[0], { ...pair[1], extra: {} }] }],
    ];
    for (const [name, args] of invalid) await denied("tools/call", { name, arguments: args });
    s.write("tools/call", read, true);
    assert.equal(s.sent.length, 1);
    hold = true;
    const id = s.write("tools/list");
    await denied("tools/call", read);
    await denied("tools/list", {});
    assert.equal(s.sent.length, 2);
    waiting.resolve();
    assert.equal((await s.read()).id, id);
    assert.ok((await s.request("tools/call", { ...read, _meta: { "com.admetos/accept-credential": true } })).result);
    assert.equal(s.sent.length, 3);
    evidence({ refused: 3 + local.length + invalid.length, notifications: 2, sent: s.sent.map(r => r.method) });
  } finally {
    waiting.resolve();
    await s.close();
  }
});

test("fails closed on changed instructions, skill bytes, protocol metadata and transport errors", async t => {
  const serve = await bridge(t);
  const files = await render(site);
  const skill = JSON.parse(files.get("http/guides.json")).skills[0];
  const uri = skill.uri;
  const file = { uri, mimeType: "text/markdown", text: files.get("http" + guidePath) };
  const json = { "content-type": "application/json" };
  const bad = [
    ["initialize", {}, { instructions: "Other menu" }],
    ["server/discover", {}, { instructions: "" }],
    ["prompts/list", {}, { prompts: [{ name: "admetos-plan" }] }],
    ["prompts/get", { name: "admetos-inventory" }, { messages: [{ role: "assistant" }] }],
    ["skills/list", {}, { skills: [skill, skill] }],
    ["skills/list", {}, { skills: [{ ...skill, frontmatter: { ...skill.frontmatter, description: "Other" } }] }],
    ["skills/get", { uri }, { skill: { ...skill, resources: [{ ...skill.resources[0], digest: guard }] } }],
    ["resources/list", {}, { resources: [{ uri }], nextCursor: "" }],
    ["resources/templates/list", {}, { resourceTemplates: [{ name: "other" }] }],
    ["resources/read", { uri }, { contents: [{ ...file, text: file.text + "\n" }] }],
    ["resources/read", { uri }, { contents: [{ ...file, text: "x" + file.text.slice(1) }] }],
    ["resources/read", { uri }, { contents: [file, file] }],
    ["resources/read", { uri }, { contents: [{ ...file, mimeType: "text/html" }] }],
    ["tools/list", {}, { ...catalogue(), token: key }],
    ["tools/list", {}, { ...catalogue(), token: Buffer.from(key).toString("base64") }],
  ];
  const transport = [
    id => reply(id + 1, catalogue()),
    id => Response.json({ jsonrpc: "2.0", id, result: catalogue(), error: {} }),
    id => new Response(JSON.stringify({ jsonrpc: "2.0", id, result: catalogue() })),
    id => new Response(JSON.stringify({ jsonrpc: "2.0", id, result: catalogue() }), { headers: {
      ...json, "content-length": 96 * 1024 + 1,
    } }),
    id => reply(id, { ...catalogue(), padding: " ".repeat(96 * 1024) }),
    () => new Response(Buffer.from([0xf8]), { headers: json }),
    () => new Response("{", { headers: json }),
    () => new Response(null, { status: 307, headers: { location: "https://elsewhere.example/" } }),
    ...[401, 403, 500].map(status => () => new Response(null, { status })),
  ];
  for (const [method, params, handler] of [
    ...bad.map(([method, params, data]) => [method, params, id => reply(id, data)]),
    ...transport.map(handler => ["tools/list", {}, handler]),
  ]) {
    let fresh = true;
    const s = session(serve, ({ id }) => fresh ? reply(id, catalogue()) : handler(id));
    try {
      assert.ok((await s.request("tools/list")).result);
      fresh = false;
      assert.equal((await s.request(method, params)).error.code, -32001);
      assert.equal((await s.call(menu[2], pair[0])).error.code, -32001);
      assert.equal((await s.request("tools/list")).error.code, -32001);
      assert.equal(s.sent.length, 2);
    } finally { await s.close(); }
  }
  evidence({ metadata: bad.length, transport: transport.length });
});

test("does not replay a tool after an interrupted response, refusal or rate limit", async t => {
  const serve = await bridge(t);
  for (const [response, code] of [
    [() => Response.error(), -32603],
    [id => reply(id + 1, { content: [] }), -32603],
    [id => reply(id, { content: [{ type: "text", text: key }] }), -32603],
    [() => new Response(null, { status: 403 }), -32001],
    [() => new Response(null, { status: 429 }), -32029],
  ]) {
    const s = session(serve, ({ id, method }) => method === "tools/list" ? reply(id, catalogue()) : response(id));
    try {
      assert.ok((await s.request("tools/list")).result);
      const result = await s.call(menu[2], pair[0]);
      assert.equal(result.error.code, code);
      if (code === -32603) assert.match(result.error.message, /may have run/);
      assert.equal(s.sent.length, 2);
    } finally { await s.close(); }
  }
});

test("local OAuth read lists admit only contained requests for every subset of eight names", {
  skip: process.env.MCP_EVIDENCE !== "1",
}, async () => {
  const { ticketGuard } = await import("../runtime/ticket-guard.mjs");
  const guide = JSON.parse((await render(site)).get("http/guides.json")).skills[0];
  const all = Array.from({ length: 8 }, (_, n) => "drive_record_" + n);
  const subsets = Array.from({ length: 255 }, (_, bits) => all.filter((_, i) => (bits + 1) & (1 << i)));
  const requests = [];
  for (const selection of subsets) {
    const size = selection.length;
    requests.push([selection, menu[0], size < 7 ? { reads: selection, includeReadBudget: true } : { ticketReads: selection }]);
    if (size === 1) {
      requests.push([selection, menu[1], { name: selection[0] }], [selection, menu[2], { name: selection[0], ifReadMatches: guard }]);
    }
    if (size === 2 || size === 3) requests.push([selection, menu[3],
      { reads: selection.map(name => ({ name, ifReadMatches: guard })), requireAllTickets: true }]);
  }
  const decisions = [];
  const counts = [0, 0, 0, 0];
  for (const selection of subsets) {
    const held = new Set(selection);
    const marker = reply(1, { content: [] });
    const send = ticketGuard({ names: menu, guide, selection }, async (_, msg) =>
      msg.method === "tools/list" ? reply(msg.id, catalogue()) : marker);
    const ask = (method, params) => {
      const msg = { jsonrpc: "2.0", id: 1, method, params };
      return send({ body: JSON.stringify(msg) }, msg);
    };
    const list = await (await ask("tools/list", {})).json();
    assert.equal(list.result.tools.length, 4);
    for (const [chosen, name, args] of requests) {
      const forwarded = await ask("tools/call", { name, arguments: args }) === marker;
      assert.equal(forwarded, chosen.every(n => held.has(n)));
      if (forwarded) counts[menu.indexOf(name)]++;
      decisions.push(Number(forwarded));
    }
  }
  assert.equal(decisions.length, 90_525);
  console.log("MCP_TICKET_DESKTOP_SETS " + JSON.stringify({
    width: all.length, selected: subsets.length, perList: requests.length, counts,
    decisions: decisions.length, digest: sha(Buffer.from(decisions)),
  }));
});
