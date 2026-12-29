import { test } from "node:test";
import { registry } from "../guide-registry.mjs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import { Readable, Writable } from "node:stream";
import { build, render, skills, target } from "../build.mjs";

const fixture = { base: "https://tenant.example.org/mcp/workspaces/", issuer: "https://accounts.example.org", workspace: "acme" };
const url = "https://tenant.example.org/mcp/workspaces/acme";
const key = "amk_" + "k".repeat(40);
const workspace = async (t) => {
  const temp = await mkdtemp(join(tmpdir(), "admetos-mcp-test-"));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const out = join(temp, "clients");
  await build({ ...fixture, out });
  return out;
};

test("all profiles point to one selected workspace and ship identical skills without credentials", async () => {
  const files = await render(fixture);
  const json = (name) => JSON.parse(files.get(name));
  assert.deepEqual([...files], [...await render(fixture)]);
  const inventory = json("inventory.json");
  assert.equal(inventory.metadata, "https://tenant.example.org/.well-known/oauth-protected-resource/mcp/workspaces/acme");
  for (const [name, text] of files) {
    if (typeof text !== "string") continue;
    assert.doesNotMatch(text, /amk_[A-Za-z0-9]{40}|__ADMETOS_URL__|{{(?:url|issuer|workspace|client|surface|version)}}|clientSecret/);
    if (name.endsWith(".json")) json(name);
  }
  const scopes = ["chatgpt", "portable", "claude", "grok-cli", "cursor", "grok-build", "gemini"];
  for (const folder of scopes) {
    assert.ok(files.get(folder + "/README.md").includes("Client profile `" + folder + "`"));
    for (const name of skills) {
      const body = files.get(folder + "/skills/" + name + "/SKILL.md");
      assert.equal(body, files.get("portable/skills/" + name + "/SKILL.md"));
      assert.ok(body.startsWith("---\nname: " + name + "\ndescription: "));
      assert.ok(body.length > 300);
    }
  }
  assert.deepEqual(json("portable/mcp.json").mcpServers.admetos, { type: "streamable-http", url });
  const chatgpt = json("chatgpt/mcp.json").mcpServers.admetos;
  assert.equal(chatgpt.url, url);
  assert.deepEqual(chatgpt.extensions["com.openai"].auth, {
    type: "oauth", authorizationServerBase: fixture.issuer, resource: url, client: { mode: "dcr" },
    authorizationUrl: fixture.issuer + "/oauth2/authorize", tokenUrl: fixture.issuer + "/oauth2/token",
    registrationUrl: fixture.issuer + "/oauth2/register",
  });
  assert.ok(files.has("chatgpt/" + json("chatgpt/plugin.json").extensions["com.openai"].onboardingSkill.slice(2)));
  for (const dir of ["claude", "grok-cli"]) {
    assert.equal(json(dir + "/.claude-plugin/plugin.json").name, "admetos");
    assert.deepEqual(json(dir + "/.mcp.json").admetos, { type: "http", url });
  }
  for (const dir of ["cursor", "grok-build"]) {
    assert.equal(json(dir + "/.cursor-plugin/plugin.json").name, "admetos");
    assert.equal(json(dir + "/mcp.json").mcpServers.admetos.url, url);
  }
  const gemini = json("gemini/gemini-extension.json");
  assert.equal(gemini.mcpServers.admetos.url, url);
  assert.equal(gemini.mcpServers.admetos.type, "http");
  assert.deepEqual(json("http/gemini-settings.json").mcpServers.admetos, { type: "http", url, trust: false });
  assert.equal(gemini.mcpServers.admetos.trust, false);
  assert.ok(files.has("gemini/" + gemini.contextFileName));
  for (const line of files.get("SHA256SUMS").trim().split("\n")) {
    const [digest, path] = line.split("  ");
    assert.equal(createHash("sha256").update(files.get(path)).digest("hex"), digest);
  }
});

test("resolves only a trusted, explicit origin and never overwrites a bundle", async (t) => {
  const out = await workspace(t);
  await assert.rejects(build({ ...fixture, out }), { code: "EEXIST" });
  assert.equal(target({ ...fixture, surface: "all" }).url, url + "/all");
  assert.equal(target({ workspace: "acme" }).url, "https://mcp.admetos.org/acme");
  for (const workspace of [undefined, "root/other", "a", "-team", "Acme", "a\n", "x".repeat(41)]) {
    assert.throws(() => target({ ...fixture, workspace }));
  }
  for (const base of ["http://localhost", "https://name:pass@example.org", "https://host?key=x", "https://host/path/../other", "https://host/#x"]) {
    assert.throws(() => target({ ...fixture, base }));
    assert.throws(() => target({ ...fixture, issuer: base }));
  }
  assert.throws(() => target({ ...fixture, surface: "extra" }));
  const name = join(out, "stdio", "bridge.mjs");
  assert.ok((await readFile(name, "utf8")).includes(url));
  const failure = spawnSync(process.execPath, [name], { env: { ADMETOS_ACCESS_KEY: "private-marker" }, encoding: "utf8", timeout: 5000 });
  assert.equal(failure.status, 1);
  assert.doesNotMatch(failure.stderr + failure.stdout, /private-marker/);
});

test("the xAI API adapter never silently enables all tools", async (t) => {
  const out = await workspace(t);
  const { admetosTool } = await import(pathToFileURL(join(out, "xai/tool.mjs")));
  const original = process.env.ADMETOS_ACCESS_KEY;
  t.after(() => {
    if (original === undefined) delete process.env.ADMETOS_ACCESS_KEY;
    else process.env.ADMETOS_ACCESS_KEY = original;
  });
  delete process.env.ADMETOS_ACCESS_KEY;
  assert.throws(() => admetosTool());
  process.env.ADMETOS_ACCESS_KEY = key;
  assert.deepEqual(admetosTool(), {
    type: "mcp", server_label: "admetos", server_url: url,
    allowed_tools: ["admetos_search", "admetos_describe"], authorization: "Bearer " + key,
  });
  assert.throws(() => admetosTool([]));
  assert.throws(() => admetosTool(["*"]));
  assert.deepEqual(admetosTool(["admetos_read"]).allowed_tools, ["admetos_read"]);
  assert.deepEqual(admetosTool(["admetos_read_group"]).allowed_tools, ["admetos_read_group"]);
  assert.deepEqual(admetosTool(["admetos_change"]).allowed_tools, ["admetos_change"]);
  assert.deepEqual(admetosTool(["admetos_call", "admetos_call"]).allowed_tools, ["admetos_call"]);
});

const rpc = (id, method, params = {}) => JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n";
async function bridge(t) {
  const out = await workspace(t);
  const { serve } = await import(pathToFileURL(join(out, "stdio/bridge.mjs")));
  return async (chunks, handler) => {
    let data = "";
    const sink = new Writable({ write(chunk, _, done) { data += chunk; done(); } });
    const input = Readable.from(chunks.map((v) => Buffer.from(v)));
    await serve(input, sink, key, handler);
    assert.equal(data.includes(key), false);
    return data.trim() ? data.trim().split("\n").map((line) => JSON.parse(line)) : [];
  };
}

test("stdio forwards both protocol generations and handles chunk boundaries", async (t) => {
  const run = await bridge(t);
  const seen = [];
  const msg = rpc(0, "initialize") + rpc(undefined, "notifications/initialized") +
    rpc("a", "tools/call", { name: "admetos_search", arguments: { query: "café" },
      _meta: { "com.admetos/accept-credential": true, "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} } });
  const responses = await run(Array.from(Buffer.from(msg), (b) => Buffer.of(b)), async (endpoint, options) => {
    seen.push({ endpoint, options });
    const { id } = JSON.parse(options.body);
    return id === undefined ? new Response(null, { status: 202 }) : Response.json({ jsonrpc: "2.0", id, result: {} });
  });
  assert.equal(seen.length, 3);
  for (const { endpoint, options } of seen) {
    assert.equal(endpoint, url);
    assert.equal(options.headers.authorization, "Bearer " + key);
    assert.equal(options.redirect, "manual");
  }
  const { headers, body } = seen.at(-1).options;
  assert.equal(headers["mcp-method"], "tools/call");
  assert.equal(headers["mcp-name"], "admetos_search");
  assert.equal(headers["mcp-protocol-version"], "2026-07-28");
  assert.equal(JSON.parse(body).params.arguments.query, "café");
  assert.equal(JSON.parse(body).params._meta["com.admetos/accept-credential"], false);
  assert.deepEqual(responses.map((r) => r.id), [0, "a"]);
});

test("stdio rejects oversize input and invalid replies, without a retry or echo", async (t) => {
  const run = await bridge(t);
  let calls = 0;
  const responses = await run(["bad\n", "x".repeat(1024 * 1024), "over\n", rpc(1, "ping"), rpc(2, "tools/call"),
    rpc(3, "tools/list"), rpc(4, "tools/call"), rpc(5, "tools/call")], async (_, options) => {
    calls++;
    const { id } = JSON.parse(options.body);
    if (id === 1) return Response.json({ jsonrpc: "2.0", id, result: { token: key } });
    if (id === 2) throw Error("sensitive " + key);
    if (id === 3) return new Response("", { status: 307 });
    if (id === 4) return Response.json({ jsonrpc: "2.0", id: 99, result: {} });
    return new Response("denied " + key, { status: 401 });
  });
  assert.equal(calls, 5);
  assert.equal(responses.length, 7);
  assert.ok(responses.every((r) => r.error));
  assert.equal(responses.find((r) => r.id === 5).error.code, -32001);
  assert.ok(responses.find((r) => r.id === 2).error.message.includes("may have run"));
});

test("stdio cancellation stops the local wait without sending a duplicate or claiming rollback", async (t) => {
  const run = await bridge(t);
  let calls = 0;
  const answers = await run([rpc(1, "tools/call") + rpc(undefined, "notifications/cancelled", { requestId: 1 })],
    (_, { signal }) => new Promise((_, reject) => {
      calls++;
      signal.addEventListener("abort", () => reject(Error("stopped")), { once: true });
    }));
  assert.equal(calls, 1);
  assert.equal(answers[0].error.code, -32603);
  assert.match(answers[0].error.message, /may have run/);
});
test("selected product instructions and pinned guide records agree across every profile and the Worker", async () => {
  const product = registry.products;
  const all = await render({ ...fixture, product: [...product].reverse() });
  assert.deepEqual([...all], [...await render({ ...fixture, product })]);
  const names = [...skills, ...product.map(id => "admetos-app-" + id)];
  assert.deepEqual(JSON.parse(all.get("inventory.json")).skills, names);
  const index = JSON.parse(all.get("http/guides.json"));
  assert.equal(index.version, 1);
  assert.equal(index.server, url);
  assert.deepEqual(index.skills.map(s => s.frontmatter.name), names);
  const remote = (await Promise.all(["guides", "product-guides"].map(async file => JSON.parse(
    await readFile(new URL("../../../apps/mcp/src/" + file + ".json", import.meta.url), "utf8"))))).flat();
  const folders = ["chatgpt", "portable", "claude", "grok-cli", "cursor", "grok-build", "gemini"];
  for (const { name, digest, description, size, text, app } of remote) {
    const uri = (app ? "admetos://products/" + name : "admetos://skills/" + name) + "/SKILL.md";
    assert.equal(digest, "sha256:" + createHash("sha256").update(text).digest("hex"));
    assert.equal(size, Buffer.byteLength(text));
    assert.deepEqual(index.skills.find(s => s.uri === uri), {
      uri, frontmatter: { name, description }, resources: [{ uri, digest, size }],
    });
    for (const dir of folders) {
      assert.equal(all.get(dir + "/skills/" + name + "/SKILL.md"), text);
      assert.ok(all.get(dir + "/README.md").includes(product.join(", ")));
    }
  }
  const one = await render({ ...fixture, product: ["drive"] });
  assert.deepEqual(JSON.parse(one.get("inventory.json")).skills, [...skills, "admetos-app-drive"]);
  assert.ok(![...one.keys()].some(f => f.includes("admetos-app-billing")));
  for (const invalid of [null, "drive", [""], ["Drive"], ["/private"], ["__proto__"], ["drive", "drive"], ["unknown"]])
    await assert.rejects(render({ ...fixture, product: invalid }), /Choose each product/);
});
