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

async function installed(t) {
  const directory = await mkdtemp(join(tmpdir(), "admetos-stdio-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const out = join(directory, "stable path with spaces");
  await bundle({ out, base, issuer });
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
