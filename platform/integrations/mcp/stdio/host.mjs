#!/usr/bin/env node
import { constants } from "node:fs";
import { createHash } from "node:crypto";
import { open, mkdir, writeFile, lstat } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { MCP_CLIENT_SCOPES, MCP_READ_LIST_BYTES, Slug, formatMcpReadList, isMcpReadScope, parseMcpReadList } from "../../../packages/contracts/src/index.ts";
import { connectGatewayOAuth, registerGatewayOAuth, GatewayOAuthError, INVENTORY_BASELINE_BYTES, validateInventoryReview } from "../../../packages/sdk/src/mcp-oauth.ts";
import { gatewayDiscovery, SERVER_INFO } from "../../../apps/mcp/src/handshake.ts";
import { modernResult, protocol } from "../../../packages/sdk/src/mcp-wire.ts";
import { serveTransport } from "../runtime/frames.mjs";
import { ticketGuard } from "../runtime/ticket-guard.mjs";
import { callback, systemBrowser } from "./callback.mjs";

// Set at build time. Neither a profile, environment variable nor
// an MCP request can change either trust anchor.
const site = Object.freeze(__ADMETOS_SITE__);
const tickets = __ADMETOS_TICKETS__;
const client = { name: tickets ? "Admetos Tickets for desktop" : "Workspace stdio connector", version: "1.0.0" };
const format = tickets ? "admetos.stdio.tickets/v1" : "admetos.stdio/v1";
const host = fileURLToPath(import.meta.url);
const encode = value => JSON.stringify(value, null, 2) + "\n";

export function help() {
  if (tickets) return [
    "Admetos Tickets · OAuth stdio host · Node 22 or later",
    "Gateway " + site.gatewayBase,
    "Issuer " + site.issuer,
    "Register once in a new directory. Choose a reviewed personal list or repeat --scope for eligible read scopes.",
    "  node admetos-stdio.mjs register --out ./reader --workspace acme --reads /absolute/path/reads.txt",
    "  node admetos-stdio.mjs register --out ./reader --workspace acme --scope drive:read",
    "Review profile.json and its SHA-256 in mcp.json before installing admetos-tickets.",
    "Use one-time OAuth reads in Accounts. No expanded address, refresh or key fallback.",
    "A fresh tools/list from a guarded server is required before tool calls.",
    "  node admetos-stdio.mjs serve --profile /absolute/path/reader/profile.json --expect-profile sha256:<digest> --browser",
  ].join("\n");
  return [
    "Admetos OAuth stdio host · Node 22 or later",
    "Gateway " + site.gatewayBase,
    "Issuer " + site.issuer,
    "Register a public client once using a new output directory.",
    "  node admetos-stdio.mjs register --out ./reader --workspace acme --scope drive:read",
    "Repeat --scope for each permission. Use --surface all for direct tool names.",
    "Optional scopes include " + MCP_CLIENT_SCOPES.filter(s => s !== "openid").join(", "),
    "Review the generated mcp.json and merge its entry in the local host.",
    "The first gateway request per process opens your browser and requires consent.",
    "  node admetos-stdio.mjs serve --profile /absolute/path/reader/profile.json --browser",
    "Review current tool counts locally. Use the approved SHA-256 of the private profile.",
    "  node admetos-stdio.mjs inventory --profile /absolute/path/reader/profile.json --expect-profile sha256:<digest> --browser",
    "Optional --effect read|write|destructive|external and --out /new/private/directory for names.",
    "Compare using --baseline /absolute/inventory.json --expect-baseline sha256:<digest>. Add --check to exit 2 on differences.",
  ].join("\n");
}

function validate(workspace, surface, scopes) {
  if (!Slug.safeParse(workspace).success || !["all", "core"].includes(surface) || !Array.isArray(scopes) ||
      scopes.length > MCP_CLIENT_SCOPES.length || new Set(scopes).size !== scopes.length ||
      !scopes.every(s => s !== "openid" && MCP_CLIENT_SCOPES.includes(s))) throw new Error("Invalid profile");
  if (tickets && (surface !== "core" || !scopes.length || !scopes.every(isMcpReadScope))) {
    throw Error("Expected a core read selection");
  }
  return { workspace, surface, scopes };
}

const pin = data => "sha256:" + createHash("sha256").update(data).digest("hex");

function options(args, spec, repeat) {
  const { values, tokens } = parseArgs({ args, tokens: true, options: spec });
  const names = tokens.filter(t => t.kind === "option" && t.name !== repeat).map(t => t.name);
  if (new Set(names).size !== names.length) throw Error("Repeated option");
  return values;
}

async function privateText(file, limit, expected) {
  if (!file || !isAbsolute(file)) throw new Error("An absolute private file path is required");
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, flags);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || !stat.size || stat.size > limit || ((tickets || expected !== undefined) && stat.nlink !== 1) ||
        (process.platform !== "win32" && (stat.uid !== process.getuid() || (stat.mode & 0o077)))) {
      throw new Error("Private file required");
    }
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(data);
    if (bytesRead !== stat.size) throw new Error("File changed during read");
    const bytes = data.subarray(0, bytesRead);
    if (expected !== undefined && expected !== pin(bytes)) throw new Error("Review the profile fingerprint");
    return new TextDecoder("utf-8", { fatal: true, ignoreBOM: !!tickets || expected !== undefined }).decode(bytes);
  } finally { await handle.close(); }
}

function reviewed(text) {
  const list = parseMcpReadList(text);
  if (list?.principal !== "person") throw new Error("Expected a personal read list");
  const scopes = [...new Set(list.rows.flatMap(row => row.scopes))].sort();
  return { reads: formatMcpReadList(list), scopes, names: list.rows.map(row => row.name) };
}

async function loadProfile(file, expected) {
  if (tickets && (typeof expected !== "string" || !/^sha256:[a-f0-9]{64}$/.test(expected))) {
    throw Error("Missing profile fingerprint");
  }
  const raw = await privateText(file, 16 * 1024 + (tickets ? MCP_READ_LIST_BYTES : 0), expected);
  const profile = JSON.parse(raw);
  const { workspace, surface, scopes, clientId, redirectUri } = profile;
  const selection = validate(workspace, surface, scopes);
  const port = Number(new URL(redirectUri).port);
  if (profile.format !== format || profile.issuer !== site.issuer || profile.gatewayBase !== site.gatewayBase ||
      !Number.isInteger(port) || port < 1024 || redirectUri !== `http://127.0.0.1:${port}/oauth/callback` ||
      typeof clientId !== "string" || !clientId || clientId.length > 2048 || /[\x00-\x20\x7f]/.test(clientId)) {
    throw new Error("Invalid profile");
  }
  // Rebuild even a correctly pinned profile. The launch pin identifies
  // reviewed bytes. It cannot turn other roles or fields into valid ones.
  const local = tickets && profile.reads !== undefined ? reviewed(profile.reads) : undefined;
  if (tickets || expected !== undefined) {
    const canonical = { format, ...site, ...selection, ...(local && { reads: local.reads }), clientId, redirectUri };
    if (raw !== encode(canonical) || (local && JSON.stringify(local.scopes) !== JSON.stringify(scopes))) {
      throw new Error("Invalid local selection");
    }
  } else if (Object.keys(profile).sort().join(",") !== "clientId,format,gatewayBase,issuer,redirectUri,scopes,surface,workspace") {
    throw new Error("Invalid profile");
  }
  return { ...selection, clientId, redirectUri, port, names: local?.names };
}

async function register(args, network, signal) {
  const values = options(args, {
    out: { type: "string" }, workspace: { type: "string" },
    surface: { type: "string", default: "core" }, scope: { type: "string", multiple: true, default: [] },
    ...(tickets && { reads: { type: "string" } }),
  }, "scope");
  if (!values.out) throw new Error("A new directory is required");
  if (values.reads !== undefined && values.scope.length) throw Error("Choose either the private list or scopes");
  const local = values.reads === undefined ? undefined : reviewed(await privateText(values.reads, MCP_READ_LIST_BYTES));
  const selected = validate(values.workspace, values.surface, local?.scopes ?? values.scope);
  const out = resolve(values.out);
  // Refuse an occupied output directory before registering anything.
  await mkdir(out, { mode: 0o700 });
  const listener = await callback(site.issuer, 0);
  try {
    const { redirectUri, clientId } = await registerGatewayOAuth({
      ...site, ...selected, client, redirectUri: listener.redirectUri, signal, fetch: network,
    });
    const profile = { format, ...site, ...selected, ...(local && { reads: local.reads }), clientId, redirectUri };
    const file = join(out, "profile.json");
    const data = encode(profile);
    const guard = tickets ? ["--expect-profile", pin(data)] : [];
    const command = { command: process.execPath, args: [host, "serve", "--profile", file, ...guard, "--browser"] };
    const label = tickets ? "admetos-tickets" : "admetos";
    await writeFile(file, data, { flag: "wx", mode: 0o600 });
    await writeFile(join(out, "mcp.json"), encode({ mcpServers: { [label]: command } }), { flag: "wx", mode: 0o600 });
  } finally { listener.close(); }
}

// A separate local command. MCP messages cannot select files or start
// another sign-in. Only the standard distribution supports this command.
async function inventory(args, network, launch, output, signal) {
  const values = options(args, {
    profile: { type: "string" }, "expect-profile": { type: "string" }, browser: { type: "boolean" },
    effect: { type: "string" }, out: { type: "string" }, baseline: { type: "string" },
    "expect-baseline": { type: "string" }, check: { type: "boolean" },
  });
  const profile = values["expect-profile"], expected = values["expect-baseline"];
  const digest = value => typeof value === "string" && /^sha256:[a-f0-9]{64}$/.test(value);
  if (!values.browser || !digest(profile) ||
      (values.baseline === undefined ? expected !== undefined || values.check : !digest(expected))) {
    throw Error("Review the profile and baseline digests before sign-in");
  }
  const { port, names: _, ...registration } = await loadProfile(values.profile, profile);
  const baseline = values.baseline === undefined ? undefined :
    { text: await privateText(values.baseline, INVENTORY_BASELINE_BYTES, expected), digest: expected };
  const query = { profile, effect: values.effect, signal, baseline };
  await validateInventoryReview(query);
  if (values.out !== undefined) {
    if (!isAbsolute(values.out)) throw Error("Choose an absolute private output directory");
    const occupied = await lstat(values.out).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (occupied) throw Error("Choose a new directory");
  }
  signal.throwIfAborted();
  const listener = await callback(site.issuer, port, launch);
  let session, result;
  try {
    try {
      session = await connectGatewayOAuth({
        ...site, ...registration, client, signal, fetch: network, authorize: listener.authorize,
      });
    } finally { listener.close(); }
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(90_000)]);
    result = await session.reviewInventory({ ...query, signal: deadline });
  } finally {
    if (session) await session.disconnect(AbortSignal.timeout(5000));
  }
  // Withhold any report until the traversal and session shutdown finish.
  signal.throwIfAborted();
  const { current, snapshot, differences } = result;
  const counts = { read: 0, write: 0, destructive: 0, external: 0 };
  for (const tool of current.tools) counts[tool.effect]++;
  const changes = { added: 0, removed: 0, effectChanged: 0 };
  for (const row of differences ?? []) {
    if (row.before === null) changes.added++;
    else if (row.after === null) changes.removed++;
    else changes.effectChanged++;
  }
  const report = {
    format: "admetos.inventory-report/v1", effect: values.effect ?? null,
    windows: current.windows, bytes: current.bytes, tools: current.tools.length, counts,
    ...(differences && { changes }),
  };
  if (values.out !== undefined) {
    await mkdir(values.out, { mode: 0o700 });
    const save = (name, data) => writeFile(join(values.out, name), data, { flag: "wx", mode: 0o600, signal });
    if (differences) {
      const delta = JSON.stringify({ format: "admetos.inventory-changes/v1", before: expected,
        after: snapshot.digest, differences }) + "\n";
      await save("changes.json", delta);
      report.changesDigest = pin(delta);
    }
    await save("inventory.json", snapshot.text);
    report.digest = snapshot.digest;
  }
  signal.throwIfAborted();
  output.write(JSON.stringify(report) + "\n");
  return values.check && differences.length ? 2 : 0;
}

// Trusted injected dependencies for local verification. The executable
// accepts no command-line or environment override for them.
export async function run(argv, {
  input = process.stdin, output = process.stdout, open: launch = systemBrowser,
  fetch: network = fetch, signal = new AbortController().signal,
} = {}) {
  const [command, ...args] = argv;
  signal.throwIfAborted();
  if (command === "--help" && !args.length) return void output.write(help() + "\n");
  if (command === "register") return register(args, network, signal);
  if (!tickets && command === "inventory") return inventory(args, network, launch, output, signal);
  if (command !== "serve") throw new Error("Unknown command");
  const values = options(args, {
    profile: { type: "string" }, browser: { type: "boolean" },
    ...(tickets && { "expect-profile": { type: "string" } }),
  });
  if (!values.browser) throw new Error("Browser sign-in must be enabled");
  const { port, names, ...profile } = await loadProfile(values.profile, values["expect-profile"]);
  signal.throwIfAborted();
  const lifetime = new AbortController();
  const active = AbortSignal.any([signal, lifetime.signal]);
  let session, connecting, failure, closing;
  const end = () => {
    lifetime.abort();
    if (session) closing ??= session.disconnect(AbortSignal.timeout(5000)).then(() => true, () => false);
    return closing;
  };
  const stop = () => { void end(); input.destroy(); };
  const onEnd = () => { if (connecting && !session) lifetime.abort(); };

  async function signIn() {
    const listener = await callback(site.issuer, port, launch);
    try {
      session = await connectGatewayOAuth({
        ...site, ...profile, client, signal: active, fetch: network, authorize: listener.authorize,
        ...(tickets && { requireTickets: true }),
      });
      if (active.aborted) { await end(); active.throwIfAborted(); }
      return session;
    } finally { listener.close(); }
  }
  async function post(init, message) {
    // The official 2.x SDK negotiates versions on a disposable sibling
    // process. That probe needs only the local protocol declaration.
    if (message.method === "server/discover") {
      const mode = protocol(new Headers(init.headers), message);
      if (mode instanceof Response) return mode;
      const declaration = gatewayDiscovery(true);
      if (tickets) declaration.instructions = "Guarded personal ticket menu. This is a local protocol declaration. " +
        "Sign in with one-time OAuth reads before using the connection. Check tools/list first. " +
        "Use the admetos-ticket-reads skill. Keep each ifReadMatches guard with its name. Never retry a lost reply.";
      const reply = mode === "modern" ? { result: modernResult(message.method, declaration, SERVER_INFO) } :
        { error: { code: -32601, message: "Method not found" } };
      return Response.json({ jsonrpc: "2.0", id: message.id, ...reply });
    }
    // No notification or pre-login cancellation may trigger consent.
    if (message.id === undefined && !session) return new Response(null, { status: 202 });
    active.throwIfAborted();
    init.signal.throwIfAborted();
    try {
      session ??= await (connecting ??= signIn());
    } catch (error) {
      failure ??= error;
      stop();
      return new Response(null, { status: 401 });
    }
    const signal = AbortSignal.any([init.signal, active, AbortSignal.timeout(60_000)]);
    signal.throwIfAborted();
    return session.fetch(session.url, { ...init, signal });
  }
  signal.addEventListener("abort", stop, { once: true });
  input.once("end", onEnd);
  try {
    if (signal.aborted) stop();
    else {
      const forward = tickets ? ticketGuard({ ...tickets, selection: names }, post) : post;
      // A disposable SDK protocol probe reads only this local declaration.
      const route = (init, msg) => msg.method === "server/discover" ? post(init, msg) : forward(init, msg);
      await serveTransport(input, output, route, [], 660_000);
    }
  } finally {
    signal.removeEventListener("abort", stop);
    input.removeListener("end", onEnd);
    const closing = end();
    if (closing && !await closing) throw new Error("Refresh revocation could not be confirmed");
    if (failure) throw failure;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
  try {
    if (Number(process.versions.node.split(".")[0]) < 22) throw new Error();
    const status = await run(process.argv.slice(2), { signal: controller.signal });
    if (status === 2) process.exitCode = 2;
    if (process.argv[2] === "register") console.error("Registered. Review profile.json and mcp.json before installing.");
  } catch (error) {
    // Exception details can contain authorization codes or user data.
    if (error instanceof GatewayOAuthError) console.error("OAuth stopped at " + error.stage + ". Check Accounts before reconnecting.");
    else console.error("Admetos stdio stopped. Check Node 22+, --help, private profile, local port, browser and Accounts.");
    process.exitCode = 1;
  } finally {
    process.removeListener("SIGINT", stop);
    process.removeListener("SIGTERM", stop);
  }
}
