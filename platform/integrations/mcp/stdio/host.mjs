#!/usr/bin/env node
import { constants } from "node:fs";
import { open, mkdir, writeFile } from "node:fs/promises";
import { isAbsolute, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { MCP_CLIENT_SCOPES, Slug } from "../../../packages/contracts/src/index.ts";
import { connectGatewayOAuth, registerGatewayOAuth, GatewayOAuthError } from "../../../packages/sdk/src/mcp-oauth.ts";
import { gatewayDiscovery, SERVER_INFO } from "../../../apps/mcp/src/handshake.ts";
import { modernResult, protocol } from "../../../packages/sdk/src/mcp-wire.ts";
import { serveTransport } from "../runtime/frames.mjs";
import { callback, systemBrowser } from "./callback.mjs";

// Set at build time. Neither a profile, environment variable nor
// an MCP request can change either trust anchor.
const site = Object.freeze(__ADMETOS_SITE__);
const client = { name: "Workspace stdio connector", version: "1.0.0" };
const format = "admetos.stdio/v1";
const host = fileURLToPath(import.meta.url);
const encode = value => JSON.stringify(value, null, 2) + "\n";

export function help() {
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
  ].join("\n");
}

function validate(workspace, surface, scopes) {
  if (!Slug.safeParse(workspace).success || !["all", "core"].includes(surface) || !Array.isArray(scopes) ||
      scopes.length > MCP_CLIENT_SCOPES.length || new Set(scopes).size !== scopes.length ||
      !scopes.every(s => s !== "openid" && MCP_CLIENT_SCOPES.includes(s))) throw new Error("Invalid profile");
  return { workspace, surface, scopes };
}

async function loadProfile(file) {
  if (!file || !isAbsolute(file)) throw new Error("An absolute profile path is required");
  const flags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0);
  const handle = await open(file, flags);
  let profile;
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 16 * 1024 || (process.platform !== "win32" &&
        (stat.uid !== process.getuid() || (stat.mode & 0o077)))) throw new Error("Private file required");
    const data = Buffer.alloc(stat.size + 1);
    const { bytesRead } = await handle.read(data);
    if (bytesRead !== stat.size) throw new Error("Profile changed during read");
    profile = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(data.subarray(0, bytesRead)));
  } finally { await handle.close(); }
  const { workspace, surface, scopes, clientId, redirectUri } = profile;
  const selection = validate(workspace, surface, scopes);
  const port = Number(new URL(redirectUri).port);
  if (profile.format !== format || profile.issuer !== site.issuer || profile.gatewayBase !== site.gatewayBase ||
      Object.keys(profile).sort().join(",") !== "clientId,format,gatewayBase,issuer,redirectUri,scopes,surface,workspace" ||
      !Number.isInteger(port) || port < 1024 || redirectUri !== `http://127.0.0.1:${port}/oauth/callback` ||
      typeof clientId !== "string" || !clientId || clientId.length > 2048 || /[\x00-\x20\x7f]/.test(clientId)) {
    throw new Error("Invalid profile");
  }
  return { ...selection, clientId, redirectUri, port };
}

async function register(args, network, signal) {
  const { values } = parseArgs({ args, options: {
    out: { type: "string" }, workspace: { type: "string" },
    surface: { type: "string", default: "core" }, scope: { type: "string", multiple: true, default: [] },
  } });
  if (!values.out) throw new Error("A new directory is required");
  const selected = validate(values.workspace, values.surface, values.scope);
  const out = resolve(values.out);
  // Refuse an occupied output directory before registering anything.
  await mkdir(out, { mode: 0o700 });
  const listener = await callback(site.issuer, 0);
  try {
    const { redirectUri, clientId } = await registerGatewayOAuth({
      ...site, ...selected, client, redirectUri: listener.redirectUri, signal, fetch: network,
    });
    const profile = { format, ...site, ...selected, clientId, redirectUri };
    const file = join(out, "profile.json");
    const command = { command: process.execPath, args: [host, "serve", "--profile", file, "--browser"] };
    await writeFile(file, encode(profile), { flag: "wx", mode: 0o600 });
    await writeFile(join(out, "mcp.json"), encode({ mcpServers: { admetos: command } }), { flag: "wx", mode: 0o600 });
  } finally { listener.close(); }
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
  if (command !== "serve") throw new Error("Unknown command");
  const { values } = parseArgs({ args, options: { profile: { type: "string" }, browser: { type: "boolean" } } });
  if (!values.browser) throw new Error("Browser sign-in must be enabled");
  const { port, ...profile } = await loadProfile(values.profile);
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
      const reply = mode === "modern" ? { result: modernResult(message.method, gatewayDiscovery(true), SERVER_INFO) } :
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
    else await serveTransport(input, output, post, [], 660_000);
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
    await run(process.argv.slice(2), { signal: controller.signal });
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
