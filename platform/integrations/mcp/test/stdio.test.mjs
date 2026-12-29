import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { get } from "node:http";
import { text } from "node:stream/consumers";
import { chmod, mkdtemp, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { Readable, Writable } from "node:stream";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bundle, compile } from "../stdio/build.mjs";
import { callback } from "../stdio/callback.mjs";

const issuer = "https://accounts.example.invalid";
const base = "https://gateway.example.invalid/nested";
const profile = {
  issuer, gatewayBase: base, format: "admetos.stdio/v1", surface: "all", workspace: "acme", scopes: ["drive:read"],
  redirectUri: "http://127.0.0.1:61231/oauth/callback", clientId: "public-client",
};
const query = (redirectUri, signal = AbortSignal.timeout(5000)) => ({
  url: issuer + "/oauth2/authorize?" + new URLSearchParams({ state: "random", redirect_uri: redirectUri }),
  redirectUri, signal,
});
const request = (url, options) => fetch(url, { redirect: "manual", signal: AbortSignal.timeout(2500), ...options });

test("a single callback has a fixed port, path, origin, response mode and pending request", async t => {
  const opened = [];
  const listener = await callback(issuer, 0, url => opened.push(url));
  let result;
  t.after(async () => {
    listener.close();
    await Promise.allSettled([result]);
  });
  const redirect = listener.redirectUri;
  const url = new URL(redirect);
  assert.equal(url.hostname, "127.0.0.1");
  assert.equal(url.pathname, "/oauth/callback");
  await assert.rejects(callback(issuer, Number(url.port)), { code: "EADDRINUSE" });
  const valid = new URLSearchParams({ state: "random", iss: issuer, code: "private" });
  const returned = redirect + "?" + valid;
  assert.equal((await request(returned)).status, 404);
  for (const auth of [
    { ...query(redirect), redirectUri: "https://other.invalid/" },
    { ...query(redirect), url: query(redirect).url.replace(issuer, "https://other.invalid") },
    { ...query(redirect), url: query(redirect).url + "&state=random" },
  ]) assert.throws(() => listener.authorize(auth));
  assert.equal(opened.length, 0);
  result = listener.authorize(query(redirect));
  assert.throws(() => listener.authorize(query(redirect)));
  assert.equal((await request(returned, { method: "POST" })).status, 404);
  assert.equal((await request(returned.replace("/callback?", "/other?"))).status, 404);
  assert.equal((await request(redirect)).status, 404);
  // Node 22 fetch drops an empty query. Send the exact request target
  // so the path without a query and the empty query are both covered.
  const [empty] = await once(get({
    hostname: url.hostname, port: url.port, path: url.pathname + "?", signal: AbortSignal.timeout(2500),
  }), "response");
  assert.equal(empty.statusCode, 400);
  assert.doesNotMatch(await text(empty), /private|random/);
  for (const args of ["state=wrong", "state=random&code=private", valid + "&state=random",
    valid + "&error=refused", valid + "&iss=wrong", valid + "&id_token=private", valid + "&code=other"]) {
    const refused = await request(redirect + "?" + args);
    assert.equal(refused.status, 400);
    assert.doesNotMatch(await refused.text(), /private|random/);
  }
  const response = await request(returned);
  assert.equal(await result, returned);
  assert.deepEqual(opened, [query(redirect).url]);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("referrer-policy"), "no-referrer");
  assert.match(response.headers.get("content-security-policy"), /default-src 'none'/);
  assert.doesNotMatch(await response.text(), /private|random/);
  await assert.rejects(request(returned));
  assert.throws(() => listener.authorize(query(redirect)));
});

test("closing, cancelling, or a browser-launch error releases the listener and waiter", async () => {
  for (const reason of ["close", "cancel", "launcher"]) {
    const c = new AbortController();
    const listener = await callback(issuer, 0, () => { if (reason === "launcher") throw Error("never log this"); });
    try {
      const done = listener.authorize(query(listener.redirectUri, c.signal));
      if (reason === "close") listener.close();
      if (reason === "cancel") c.abort();
      await assert.rejects(done, { message: "Sign-in cancelled" });
      await assert.rejects(request(listener.redirectUri));
    } finally { listener.close(); }
  }
});

async function installed(t, profile) {
  const directory = await mkdtemp(join(tmpdir(), "admetos-stdio-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const out = join(directory, "stable path with spaces");
  await bundle({ out, base, issuer, profile });
  const host = join(out, "admetos-stdio.mjs");
  const file = join(directory, "profile.json");
  const command = ["serve", "--profile", file, "--browser"];
  const { run } = await import(pathToFileURL(host));
  return { directory, out, host, run, file, command };
}

test("standalone installation is reproducible, self-contained and pinned at build time", async t => {
  const { directory, out, host } = await installed(t);
  const second = await compile({ base, issuer });
  assert.deepEqual((await readdir(out)).sort(), [...second.keys()].sort());
  for (const [name, text] of second) {
    assert.equal(await readFile(join(out, name), "utf8"), text);
    if (name !== "SHA256SUMS") {
      const digest = createHash("sha256").update(text).digest("hex");
      assert.ok(second.get("SHA256SUMS").includes(digest + "  " + name + "\n"));
    }
  }
  for (const pkg of ["jose", "zod", "oauth4webapi", "Apache"]) assert.ok(second.get("NOTICES.txt").includes(pkg));
  assert.ok(second.get("README.md").includes(base));
  assert.ok(second.get("README.md").includes(issuer));
  await assert.rejects(bundle({ out, base, issuer }), { code: "EEXIST" });
  await assert.rejects(compile({ base, issuer: issuer + "/path" }));
  await assert.rejects(compile({ base: "http://gateway.invalid", issuer }));
  const cli = args => spawnSync(process.execPath, [host, ...args], {
    cwd: directory, encoding: "utf8", timeout: 6000,
    env: { ADMETOS_ACCESS_KEY: "should-not-appear", ADMETOS_ISSUER: "https://changed.invalid" },
  });
  const info = cli(["--help"]);
  assert.equal(info.status, 0, info.stderr);
  assert.equal(info.stderr, "");
  assert.ok(info.stdout.includes(base));
  assert.ok(info.stdout.includes(issuer));
  assert.doesNotMatch(info.stdout, /should-not-appear|changed.invalid/);
  const failed = cli(["serve", "--profile", "private-path"]);
  assert.equal(failed.status, 1);
  assert.equal(failed.stdout, "");
  assert.doesNotMatch(failed.stderr, /private-path|should-not-appear|changed.invalid/);
});

test("a profile cannot select credentials, a server, a remote return, or unreviewed permissions", async t => {
  const { directory, run, file, command } = await installed(t);
  const actions = [];
  const options = {
    fetch: async () => { actions.push("fetch"); throw Error(); },
    open: async () => { actions.push("browser"); throw Error(); },
  };
  const save = data => writeFile(file, JSON.stringify(data), { mode: 0o600 });
  await save(profile);
  for (const args of [
    command.slice(0, -1), [...command, "--issuer", issuer], ["serve", "--profile", "relative", "--browser"],
    ["register", "--workspace", "acme", "--out", directory],
    ["register", "--workspace", "acme", "--scope", "ANY", "--out", join(directory, "new")],
  ]) await assert.rejects(run(args, options));
  for (const fields of [
    { issuer: "https://different.invalid" }, { gatewayBase: base + "/other" }, { format: "legacy" },
    { redirectUri: "https://other.invalid/callback" }, { redirectUri: "http://127.0.0.1:1234/elsewhere" },
    { redirectUri: "http://127.0.0.1:1234/oauth/callback?query" }, { clientId: "bad id" },
    { workspace: "acme/all" }, { scopes: ["openid"] }, { scopes: ["drive:read", "drive:read"] },
    { surface: "other" }, { secret: "private" }, { scopes: ["x".repeat(16 * 1024)] },
  ]) {
    await save({ ...profile, ...fields });
    await assert.rejects(run(command, options));
  }
  if (process.platform !== "win32") {
    await save(profile);
    await chmod(file, 0o640);
    await assert.rejects(run(command, options));
    await chmod(file, 0o600);
    const link = join(directory, "link");
    await symlink(file, link);
    await assert.rejects(run(["serve", "--profile", link, "--browser"], options));
  }
  assert.deepEqual(actions, []);
});

test("version probes and pre-login notifications run without a browser, secret or gateway", async t => {
  const { run, file, command } = await installed(t);
  await writeFile(file, JSON.stringify(profile), { mode: 0o600 });
  const actions = [];
  const options = {
    fetch: async () => { actions.push("fetch"); throw Error(); },
    open: async () => { actions.push("browser"); throw Error(); },
  };
  const probe = (id, version) => ({
    jsonrpc: "2.0", id, method: "server/discover", params: { _meta: {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
    } },
  });
  const rows = [
    { jsonrpc: "2.0", method: "notifications/initialized" }, probe(1, "2026-07-28"), probe(2, "2030-01-01"),
    { jsonrpc: "2.0", id: 3, method: "server/discover" },
  ];
  const input = Readable.from(rows.map(row => Buffer.from(JSON.stringify(row) + "\n")));
  let stdout = "";
  const output = new Writable({ write(data, encoding, done) { stdout += data; done(); } });
  await run(command, { ...options, input, output });
  assert.deepEqual(actions, []);
  const responses = stdout.trim().split("\n").map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  assert.equal(responses.length, 3);
  assert.ok(responses[0].result.capabilities.extensions["io.modelcontextprotocol/skills"]);
  assert.equal(responses[0].result.ttlMs, 0);
  assert.equal(responses[1].error.code, -32022);
  assert.equal(responses[2].error.code, -32601);
  assert.doesNotMatch(stdout, /public-client|acme|61231|drive:read/);
});

const sum = value => "sha256:" + createHash("sha256").update(value).digest("hex");
const encoded = value => JSON.stringify(value, null, 2) + "\n";
const released = {
  format: "admetos.stdio.tickets/v1", issuer, gatewayBase: base, workspace: "acme", surface: "core",
  scopes: ["drive:read"], clientId: profile.clientId, redirectUri: profile.redirectUri,
};
const reads = "admetos.read-list/v1 person\ndrive_list_files drive:read\n";

test("the ticketed OAuth build binds its approved guide and local probes do not authenticate", async t => {
  const { out, host, file, run, command } = await installed(t, "ticketed");
  const second = await compile({ base, issuer, profile: "ticketed" });
  const name = "skills/admetos-ticket-reads/SKILL.md";
  assert.equal(second.get(name), await readFile(new URL("../agents/admetos-ticket-reads/SKILL.md", import.meta.url), "utf8"));
  for (const [path, text] of second) assert.equal(await readFile(join(out, path), "utf8"), text);
  assert.ok(!second.get("admetos-stdio.mjs").includes("__ADMETOS_TICKETS__"));
  await assert.rejects(compile({ profile: "typo" }));
  const cli = spawnSync(process.execPath, [host, "--help"], { encoding: "utf8" });
  assert.equal(cli.status, 0);
  assert.match(cli.stdout, /Admetos Tickets/);
  assert.doesNotMatch(cli.stdout, /offline_access|drive:write/);
  const actions = [];
  const options = {
    fetch: async () => { actions.push("fetch"); throw Error(); },
    open: async () => { actions.push("browser"); throw Error(); },
  };
  const probe = (id, version) => ({
    jsonrpc: "2.0", id, method: "server/discover", params: { _meta: {
      "io.modelcontextprotocol/protocolVersion": version,
      "io.modelcontextprotocol/clientCapabilities": {},
    } },
  });
  const rows = [
    { jsonrpc: "2.0", method: "notifications/initialized" }, probe(1, "2026-07-28"), probe(2, "2030-01-01"),
    { jsonrpc: "2.0", id: 3, method: "server/discover" },
    { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "admetos_read" } },
    { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "admetos_search" } },
    { jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: "admetos://skills/admetos-change/SKILL.md" } },
  ];
  const data = encoded(released);
  await writeFile(file, data, { mode: 0o600 });
  const input = Readable.from(rows.map(row => Buffer.from(JSON.stringify(row) + "\n")));
  let stdout = "";
  const output = new Writable({ write(bytes, _, done) { stdout += bytes; done(); } });
  await run([...command, "--expect-profile", sum(data)], { ...options, input, output });
  assert.deepEqual(actions, []);
  const replies = stdout.trim().split("\n").map(line => JSON.parse(line)).sort((a, b) => a.id - b.id);
  assert.equal(replies.length, 6);
  assert.equal(replies[0].result.ttlMs, 0);
  assert.match(replies[0].result.instructions, /local protocol declaration/i);
  assert.ok(replies[0].result.capabilities.extensions["io.modelcontextprotocol/skills"]);
  assert.deepEqual(replies.slice(1).map(row => row.error.code), [-32022, -32601, -32602, -32602, -32602]);
  assert.doesNotMatch(stdout, /public-client|admetos_change|admetos_call|acme|61231|drive:read/);
});

test("desktop launch requires the exact release role, reviewed bytes and a coherent scope union", async t => {
  const { run, file, command } = await installed(t, "ticketed");
  const standard = await installed(t);
  const actions = [];
  const options = () => ({
    input: Readable.from([]),
    fetch: async () => { actions.push("fetch"); throw Error(); },
    open: async () => { actions.push("browser"); throw Error(); },
  });
  const named = {
    format: released.format, issuer, gatewayBase: base, workspace: "acme", surface: "core", scopes: ["drive:read"],
    reads, clientId: released.clientId, redirectUri: released.redirectUri,
  };
  const pin = sum(encoded(named));
  const args = token => [...command, "--expect-profile", token];
  const save = raw => writeFile(file, raw, { mode: 0o600 });
  await save(encoded(named));
  await run(args(pin), options());
  await assert.rejects(run(command, options()));
  await assert.rejects(run(args(""), options()));
  await assert.rejects(run([...args(pin), "--profile", file], options()));
  await assert.rejects(run([...args(pin), "--expect-profile", pin], options()));
  await assert.rejects(standard.run(command, options()));
  const compatible = [];
  for (let mask = 0; mask < 64; mask++) {
    const record = {
      ...named,
      ...(mask & 1 && { workspace: "other" }),
      ...(mask & 2 && { clientId: "other" }),
      ...(mask & 4 && { redirectUri: named.redirectUri.replace("61231", "61232") }),
      ...(mask & 8 && { reads: reads.replace("list_files", "other") }),
      ...(mask & 16 && { issuer: issuer + "/other" }),
      ...(mask & 32 && { gatewayBase: base + "/other" }),
    };
    await save(encoded(record));
    try { await run(args(pin), options()); compatible.push(mask); }
    catch (error) { assert.match(error.message, /fingerprint/); }
  }
  assert.deepEqual(compatible, [0]);
  // Independently supplying a matching pin must not authorize a bad role,
  // shape, credential class, list or a surplus or omitted scope.
  for (const fields of [
    { clientSecret: "unused" }, { surface: "all" }, { format: profile.format }, { reads: null },
    { reads: reads.replace("person", "agent") }, { reads: reads.trim() },
    { reads: reads + "drive_list_files drive:read\n" },
    { reads: reads.replace("drive:read","events:read") },
    { scopes: [] }, { scopes: ["drive:write"] }, { scopes: ["drive:read", "offline_access"] },
    { scopes: ["drive:read", "events:read"] }, { scopes: ["drive:read", "drive:read"] },
  ]) {
    const raw = encoded({ ...named, ...fields });
    await save(raw);
    await assert.rejects(run(args(sum(raw)), options()));
  }
  assert.deepEqual(actions, []);
  if (process.env.MCP_EVIDENCE) console.log("MCP_TICKET_DESKTOP " + JSON.stringify({ profiles: 64, compatible, actions }));
});

test("desktop registration drops malformed selections before issuer discovery", async t => {
  const { run, directory, file } = await installed(t, "ticketed");
  const actions = [];
  const options = {
    fetch: async () => { actions.push("fetch"); throw Error(); },
    open: async () => { actions.push("browser"); throw Error(); },
  };
  const path = join(directory, "not-registered");
  const register = ["register", "--out", path, "--workspace", "acme"];
  await writeFile(file, reads, { mode: 0o600 });
  const scoped = ["--scope", "drive:read"];
  for (const invalid of [
    [], [...scoped, "--surface", "all"], [...scoped, ...scoped], ["--scope", "drive:write"],
    ["--scope", "offline_access"], ["--scope", "research:read"], ["--scope", "wallet:charge"],
    ["--reads", "relative"], ["--reads", file, ...scoped], ["--reads", file, "--reads", file],
    [...scoped, "--workspace", "other"],
  ]) await assert.rejects(run([...register, ...invalid], options));
  for (const invalid of [
    "", reads + "drive_list_files drive:read\n", reads.replace("person", "agent"), reads.replace("read\n", "write\n"),
    reads + "x".repeat(24 * 1024), "\uFEFF" + reads, Buffer.from([0xfe]),
  ]) {
    await writeFile(file, invalid);
    await assert.rejects(run([...register, "--reads", file], options));
  }
  if (process.platform !== "win32") {
    await writeFile(file, reads);
    await chmod(file, 0o644);
    await assert.rejects(run([...register, "--reads", file], options));
  }
  await assert.rejects(readdir(path), { code: "ENOENT" });
  assert.deepEqual(actions, []);
});

test("local inventory rejects invalid or unpinned files and flags without an issuer request", async t => {
  const service = await installed(t);
  const guarded = await installed(t, "ticketed");
  let touches = 0;
  const never = async () => { touches++; throw Error("Unexpected sign-in"); };
  const options = { open: never, fetch: never, output: { write() { touches++; } } };
  const text = encoded({ ...released, format: "admetos.stdio/v1" });
  const pin = sum(text);
  await writeFile(service.file, text, { mode: 0o600 });
  const baseline = join(service.directory, "capture.json");
  const data = JSON.stringify({ format: "admetos.inventory-review/v1", profile: pin,
    salt: "abcdef12-3456-4000-8111-123456789abc", account: sum("subject"), effect: null, tools: [] }) + "\n";
  await writeFile(baseline, data, { mode: 0o600 });
  const bare = ["inventory", "--profile", service.file, "--browser"];
  const access = [...bare, "--expect-profile", pin];
  const compare = [...access, "--baseline", baseline, "--expect-baseline", sum(data), "--check"];
  const invalid = [
    bare, [...bare, "--expect-profile", sum("other")], [...access, "--check"], [...access, "--effect", "all"],
    [...access, "--browser"], [...access, "--profile", service.file], [...access, "--secret", "provided"],
    [...access, "--out", service.directory], [...access, "--out", "./relative"],
    [...access, "--expect-baseline", pin], [...access, "--baseline", baseline],
    [...access, "--baseline", baseline, "--expect-baseline", sum("elsewhere")], [...compare, "--check"],
    [...compare, "--effect", "read"], [...compare, "--baseline", baseline],
  ];
  for (const args of invalid) await assert.rejects(service.run(args, options));
  await assert.rejects(guarded.run(access, options), /Unknown command/);
  const altered = data.replace("tools", "unapproved");
  await writeFile(baseline, altered);
  await assert.rejects(service.run([...compare.slice(0, -2), sum(altered)], options));
  await writeFile(baseline, data);
  if (process.platform !== "win32") {
    await chmod(baseline, 0o640);
    await assert.rejects(service.run(compare, options));
    await chmod(baseline, 0o600);
    const link = join(service.directory, "alias");
    await symlink(baseline, link);
    await assert.rejects(service.run(compare.map(item => item === baseline ? link : item), options));
    await chmod(service.file, 0o640);
    await assert.rejects(service.run(access, options));
  }
  assert.equal(touches, 0);
});
