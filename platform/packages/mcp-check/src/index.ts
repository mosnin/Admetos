/**
 * The MCP server check every Admetos product runs (docs/testing/mcp.md).
 *
 * One call connects to a server through MCPJam's SDK and returns one result
 * per rule: initialize and capabilities, tools/list, every input schema valid
 * JSON Schema (MCPJam's protocol suite), every read tool called once with a
 * fixture, the tool surface against a committed snapshot, no token refused
 * with 401, a token without the scope refused with 403, and, for servers that
 * do OAuth, MCPJam's OAuth conformance flow.
 *
 * Offline and deterministic: an HTTP server is reached through the `fetch`
 * you hand it (the Worker's or route's own handler, in process), a stdio
 * server is started as a child process. No LLM, no network, no telemetry:
 * MCPJam's telemetry is turned off before anything runs.
 *
 * This file is the source; other repositories vendor it verbatim, so it
 * imports nothing but `@mcpjam/sdk` and needs no Node type definitions.
 */
import {
  EvalTest,
  HostRunner,
  MCPClientManager,
  MCPConformanceTest,
  OAuthConformanceTest,
  assertCallToolResult,
  collectConnectedServerSnapshot,
  diffServerSnapshots,
  serializeStableServerSnapshot,
  type MCPServerConfig,
  type OAuthConformanceConfig,
} from "@mcpjam/sdk";

type Env = Record<string, string | undefined>;
const env: Env = (globalThis as { process?: { env: Env } }).process?.env ?? {};
// MCPJam's SDK sends anonymous usage events unless told not to; a check never does.
env.DO_NOT_TRACK ??= "1";
env.MCPJAM_TELEMETRY_DISABLED ??= "1";

/** A file system, loaded only when a snapshot is read or written (the string keeps type checkers from asking for Node's types). */
interface Fs {
  readFile(path: string, encoding: "utf8"): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  mkdir(path: string, opts: { recursive: true }): Promise<unknown>;
}
const NODE_FS = "node:fs/promises";
const fs = () => import(/* @vite-ignore */ NODE_FS) as Promise<Fs>;

export interface HttpTarget {
  /** The server's MCP endpoint, e.g. https://mcp.test/acme. */
  url: string;
  /** The server in process: its Worker or route handler as a fetch. Absent: the network (a server you started). */
  fetch?: typeof fetch;
  /** A bearer token the server accepts. */
  token?: string;
  headers?: Record<string, string>;
}

export interface StdioTarget {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface Tool {
  name: string;
  description?: string;
  inputSchema?: { type?: string; properties?: Record<string, unknown>; required?: string[] } & Record<string, unknown>;
  annotations?: Record<string, unknown>;
  _meta?: Record<string, unknown>;
}

export interface McpCheckOptions {
  /** Names the server in the snapshot and the report. */
  name: string;
  target: HttpTarget | StdioTarget;
  /** Which tools are reads, called once each. Default: annotated readOnlyHint. With a manifest, pass `readToolsFromManifest(manifest)`. */
  readTools?: string[] | ((tool: Tool) => boolean);
  /** Arguments for each read tool that takes required arguments. A read tool without required arguments is called with {}. */
  fixtures?: Record<string, Record<string, unknown>>;
  /** Read tools whose fixture call may answer isError (a fake backend with nothing in it), each with why. */
  toolErrorsExpected?: Record<string, string>;
  /** Read tools not called, each with why (it reaches past the server even in tests). */
  skipCalls?: Record<string, string>;
  /** The committed tool surface. `MCP_CHECK_UPDATE=1` rewrites it; otherwise any change fails. */
  snapshot: { path: string };
  /** HTTP only. How the server refuses callers. */
  auth?: {
    /** Status for a request with no token. Default 401. */
    missingStatus?: number;
    /**
     * A valid token the server must refuse with 403: one without the scope the
     * request needs (or, where the server's line is the org, another org's).
     * Sent with initialize, then, if that is let through, with `method`.
     */
    forbidden?: { token: string; why: string; method?: string; params?: Record<string, unknown>; status?: number };
    /** Why there is no auth to check (a public or stdio server). */
    notApplicable?: string;
  };
  /** HTTP only. MCPJam's protocol conformance suite. Checks known not to apply, each with why. */
  protocol?: false | { allowFailures?: Record<string, string>; timeoutMs?: number };
  /** HTTP only, for servers that do OAuth. The flow to run and the steps that must pass (the rest are reported). */
  oauth?: {
    config: Omit<OAuthConformanceConfig, "serverUrl" | "fetchFn">;
    mustPass: string[];
  };
  timeoutMs?: number;
}

export interface McpCheckResult {
  id: string;
  ok: boolean;
  /** What failed, or what was found. */
  detail?: string;
  /** Set when the rule did not run, with why. */
  skipped?: string;
}

export interface McpCheckReport {
  ok: boolean;
  results: McpCheckResult[];
  tools: Tool[];
  /** Results that failed, as "id: detail" lines: assert this is empty. */
  failures: string[];
}

const isHttp = (t: HttpTarget | StdioTarget): t is HttpTarget => "url" in t;

/** The tools a manifest declares as reads (`mcp.tools[].effect === "read"`). */
export function readToolsFromManifest(manifest: { mcp?: { tools?: { name: string; effect: string }[] } }): string[] {
  return (manifest.mcp?.tools ?? []).filter((d) => d.effect === "read").map((d) => d.name);
}

function serverConfig(o: McpCheckOptions): MCPServerConfig {
  const t = o.target;
  const timeout = o.timeoutMs ?? 20_000;
  if (isHttp(t)) {
    return {
      url: t.url,
      timeout,
      ...(t.token ? { accessToken: t.token } : {}),
      ...(t.headers ? { requestInit: { headers: t.headers } } : {}),
      ...(t.fetch ? { baseFetch: t.fetch } : {}),
    } as MCPServerConfig;
  }
  return { command: t.command, args: t.args ?? [], timeout, ...(t.env ? { env: t.env } : {}), ...(t.cwd ? { cwd: t.cwd } : {}) } as MCPServerConfig;
}

function message(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** JSON with sorted keys and a trailing newline, so a snapshot diffs line by line. */
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v) ? v.map(sort) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort((v as Record<string, unknown>)[k])])) : v;
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}

const textOf = (content: unknown) =>
  (Array.isArray(content) ? content : [])
    .map((c) => (c && typeof c === "object" && (c as { type?: unknown }).type === "text" ? String((c as { text?: unknown }).text) : ""))
    .join(" ")
    .slice(0, 300);

/** One JSON-RPC request over HTTP, as a client sends it. */
async function post(t: HttpTarget, body: unknown, headers: Record<string, string>): Promise<Response> {
  const doFetch = t.fetch ?? fetch;
  return doFetch(t.url, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json, text/event-stream", ...t.headers, ...headers },
    body: JSON.stringify(body),
  });
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "admetos-mcp-check", version: "1" } },
};

async function authResults(o: McpCheckOptions): Promise<McpCheckResult[]> {
  const t = o.target;
  if (!isHttp(t)) return [{ id: "auth.missing-token-401", ok: true, skipped: "a stdio server has no HTTP auth" }];
  if (o.auth?.notApplicable) return [{ id: "auth.missing-token-401", ok: true, skipped: o.auth.notApplicable }];
  const out: McpCheckResult[] = [];
  const missing = o.auth?.missingStatus ?? 401;
  const noToken = await post(t, INITIALIZE, {});
  const challenge = noToken.headers.get("www-authenticate") ?? "";
  out.push({
    id: "auth.missing-token-401",
    ok: noToken.status === missing && (missing !== 401 || /^bearer\b/i.test(challenge)),
    detail: `no token: ${noToken.status}${challenge ? `, WWW-Authenticate: ${challenge.slice(0, 160)}` : ", no WWW-Authenticate"}`,
  });
  const bad = await post(t, INITIALIZE, { authorization: "Bearer not-a-real-token" });
  out.push({ id: "auth.invalid-token-401", ok: bad.status === 401, detail: `a token that is not one: ${bad.status}` });

  const ws = o.auth?.forbidden;
  if (!ws) {
    out.push({ id: "auth.forbidden-403", ok: false, detail: "no forbidden token given: name one, or say why with auth.notApplicable" });
    return out;
  }
  const want = ws.status ?? 403;
  const auth = { authorization: `Bearer ${ws.token}` };
  const init = await post(t, INITIALIZE, auth);
  let status = init.status;
  let what = "initialize";
  if (init.ok && ws.method && ws.method !== "initialize") {
    const session = init.headers.get("mcp-session-id");
    const h = { ...auth, "mcp-protocol-version": "2025-06-18", ...(session ? { "mcp-session-id": session } : {}) };
    await post(t, { jsonrpc: "2.0", method: "notifications/initialized" }, h);
    const res = await post(t, { jsonrpc: "2.0", id: 2, method: ws.method, params: ws.params ?? {} }, h);
    status = res.status;
    what = ws.method;
    if (status !== want) {
      const body = await res.text();
      out.push({ id: "auth.forbidden-403", ok: false, detail: `${what}, ${ws.why}: ${status}, ${body.slice(0, 200)}` });
      return out;
    }
  }
  out.push({ id: "auth.forbidden-403", ok: status === want, detail: `${what}, ${ws.why}: ${status}` });
  return out;
}

async function protocolResults(o: McpCheckOptions): Promise<McpCheckResult[]> {
  const t = o.target;
  if (o.protocol === false) return [{ id: "protocol", ok: true, skipped: "turned off" }];
  if (!isHttp(t)) return [{ id: "protocol", ok: true, skipped: "MCPJam's protocol suite runs over HTTP only" }];
  const allow = (o.protocol && o.protocol.allowFailures) || {};
  const run = await new MCPConformanceTest({
    serverUrl: t.url,
    ...(t.token ? { accessToken: t.token } : {}),
    ...(t.headers ? { customHeaders: t.headers } : {}),
    ...(t.fetch ? { fetchFn: t.fetch } : {}),
    checkTimeout: (o.protocol && o.protocol.timeoutMs) || 10_000,
  }).run();
  return run.checks.map((c) => {
    const id = `protocol.${c.id}`;
    if (c.status === "skipped") return { id, ok: true, skipped: String(c.error?.message ?? c.skipReason ?? "skipped") };
    if (c.status === "passed") return { id, ok: true };
    const reason = allow[c.id];
    return reason ? { id, ok: true, skipped: `failed, allowed: ${reason}` } : { id, ok: false, detail: c.error?.message ?? c.description };
  });
}

/**
 * MCPJam's OAuth conformance flow against an HTTP server: discovery, the
 * authorization server's metadata, registration, PKCE, the code, the token,
 * and a call with it. `mustPass` names the steps that must pass; every other
 * step is reported. Usable alone, where the authorization server is only
 * available in a wider test world.
 */
export async function checkMcpOAuth(target: HttpTarget, oauth: NonNullable<McpCheckOptions["oauth"]>): Promise<McpCheckResult[]> {
  const run = await new OAuthConformanceTest({ ...oauth.config, serverUrl: target.url, ...(target.fetch ? { fetchFn: target.fetch } : {}) } as OAuthConformanceConfig).run();
  const steps = new Map(run.steps.map((s) => [String(s.step), s]));
  const out: McpCheckResult[] = [{ id: "oauth.outcome", ok: run.outcome !== "failed", detail: run.summary }];
  out.push(...oauth.mustPass.map((step) => {
    const s = steps.get(step);
    if (!s) return { id: `oauth.${step}`, ok: false, detail: `the flow never reached ${step}` };
    return { id: `oauth.${step}`, ok: s.status === "passed", ...(s.status === "passed" ? {} : { detail: `${s.status}: ${s.error?.message ?? s.summary}` }) };
  }));
  for (const s of run.steps) {
    if (oauth.mustPass.includes(String(s.step))) continue;
    out.push(s.status === "passed" ? { id: `oauth.${s.step}`, ok: true } : { id: `oauth.${s.step}`, ok: true, skipped: `not required (${s.status}${s.error ? `: ${s.error.message}` : ""})` });
  }
  return out;
}

async function oauthResults(o: McpCheckOptions): Promise<McpCheckResult[]> {
  if (!o.oauth) return [];
  if (!isHttp(o.target)) return [{ id: "oauth", ok: false, detail: "OAuth conformance needs an HTTP target" }];
  return checkMcpOAuth(o.target, o.oauth);
}

/** Run every rule. Each rule leaves one result; `failures` lists the ones that failed. */
export async function runMcpCheck(o: McpCheckOptions): Promise<McpCheckReport> {
  const results: McpCheckResult[] = [];
  const manager = new MCPClientManager();
  const id = "server";
  const tools: Tool[] = [];
  try {
    await connected(o, manager, id, results, tools);
  } finally {
    await manager.disconnectAllServers().catch(() => undefined);
  }
  results.push(...(await authResults(o)));
  results.push(...(await protocolResults(o)));
  results.push(...(await oauthResults(o)));
  return finish(results, tools);
}

/** initialize, tools/list, the read calls and the surface: the rules that need a connection. */
async function connected(o: McpCheckOptions, manager: MCPClientManager, id: string, results: McpCheckResult[], tools: Tool[]): Promise<void> {
  try {
    await manager.connectToServer(id, serverConfig(o));
    const info = manager.getInitializationInfo(id);
    const hasTools = Boolean(info?.serverCapabilities?.tools);
    results.push({ id: "initialize", ok: hasTools, detail: `protocol ${info?.protocolVersion ?? "?"}, capabilities: ${Object.keys(info?.serverCapabilities ?? {}).join(", ") || "none"}` });
  } catch (err) {
    results.push({ id: "initialize", ok: false, detail: message(err) });
    return;
  }
  try {
    let cursor: string | undefined;
    for (let page = 0; page < 50; page++) {
      const listed = await manager.listTools(id, cursor ? { cursor } : undefined);
      tools.push(...(listed.tools as Tool[]));
      cursor = listed.nextCursor;
      if (!cursor) break;
    }
    const names = tools.map((t) => t.name);
    const dupes = names.filter((n, i) => names.indexOf(n) !== i);
    results.push({ id: "tools/list", ok: tools.length > 0 && dupes.length === 0, detail: dupes.length ? `listed twice: ${dupes.join(", ")}` : `${tools.length} tools` });
  } catch (err) {
    results.push({ id: "tools/list", ok: false, detail: message(err) });
    return;
  }
  results.push(...(await callReadTools(o, manager, id, tools)));
  results.push(await surface(o, manager, id, tools));
}

function finish(results: McpCheckResult[], tools: Tool[]): McpCheckReport {
  const failures = results.filter((r) => !r.ok).map((r) => `${r.id}: ${r.detail ?? "failed"}`);
  const report = { ok: failures.length === 0, results, tools, failures };
  // `mcp:check` sets this, so a run from the terminal shows every rule, not only the failures.
  if (env.MCP_CHECK_VERBOSE === "1") console.log(formatMcpCheck(report));
  return report;
}

async function callReadTools(o: McpCheckOptions, manager: MCPClientManager, id: string, tools: Tool[]): Promise<McpCheckResult[]> {
  const isRead = Array.isArray(o.readTools) ? (t: Tool) => (o.readTools as string[]).includes(t.name) : (o.readTools ?? ((t: Tool) => t.annotations?.readOnlyHint === true));
  const reads = tools.filter(isRead);
  const out: McpCheckResult[] = [];
  if (Array.isArray(o.readTools)) {
    const listed = new Set(tools.map((t) => t.name));
    const absent = o.readTools.filter((n) => !listed.has(n));
    if (absent.length) out.push({ id: "read-tools.listed", ok: false, detail: `declared reads that tools/list does not list: ${absent.join(", ")}` });
  }
  const unused = Object.keys(o.fixtures ?? {}).filter((n) => !reads.some((t) => t.name === n));
  if (unused.length) out.push({ id: "read-tools.fixtures", ok: false, detail: `fixtures for tools that are not reads here: ${unused.join(", ")}` });
  for (const tool of reads) {
    const rid = `read-tool.${tool.name}`;
    const skip = o.skipCalls?.[tool.name];
    if (skip) {
      out.push({ id: rid, ok: true, skipped: skip });
      continue;
    }
    const required = tool.inputSchema?.required ?? [];
    const args = o.fixtures?.[tool.name];
    if (!args && required.length) {
      out.push({ id: rid, ok: false, detail: `needs a fixture (required: ${required.join(", ")})` });
      continue;
    }
    try {
      const result = assertCallToolResult(await manager.executeTool(id, tool.name, args ?? {}), tool.name);
      const expected = o.toolErrorsExpected?.[tool.name];
      if (result.isError && !expected) out.push({ id: rid, ok: false, detail: `answered isError: ${textOf(result.content)}` });
      else if (!result.isError && expected) out.push({ id: rid, ok: false, detail: `expected isError (${expected}) but it answered` });
      else out.push({ id: rid, ok: true, ...(expected ? { detail: `isError as expected: ${expected}` } : {}) });
    } catch (err) {
      out.push({ id: rid, ok: false, detail: `protocol error: ${message(err)}` });
    }
  }
  if (!reads.length) out.push({ id: "read-tools", ok: true, skipped: "no read tools" });
  return out;
}

/** The server's `instructions` as the snapshot keeps them: a SHA-256 of the text and its length, never the text. `length` counts characters. Null when the server sends none. */
async function instructionsDigest(text: string | undefined): Promise<{ sha256: string; length: number } | null> {
  if (!text) return null;
  const webcrypto = (globalThis as unknown as { crypto: { subtle: { digest(algorithm: string, data: Uint8Array): Promise<ArrayBuffer> } } }).crypto;
  const bytes = await webcrypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return { sha256: [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join(""), length: text.length };
}

/** The surface as committed: MCPJam's stable snapshot (`mcpjam server diff` reads it), each tool's annotations, and a digest of the server's `instructions`. */
async function surface(o: McpCheckOptions, manager: MCPClientManager, id: string, tools: Tool[]): Promise<McpCheckResult> {
  const collected = await collectConnectedServerSnapshot(manager, id, o.name);
  const live: Record<string, unknown> = {
    ...(serializeStableServerSnapshot(collected) as unknown as Record<string, unknown>),
    annotations: Object.fromEntries([...tools].sort((a, b) => a.name.localeCompare(b.name)).map((t) => [t.name, t.annotations ?? null])),
    instructions: await instructionsDigest((manager.getInitializationInfo(id) as { instructions?: string } | undefined)?.instructions),
  };
  // MCPJam's initInfo carries the instructions text; the digest above is what is kept.
  const initInfo = live.initInfo;
  if (typeof initInfo === "object" && initInfo !== null) live.initInfo = Object.fromEntries(Object.entries(initInfo).filter(([key]) => key !== "instructions"));
  const text = canonicalJson(live);
  const file = await fs();
  let committed: string | null = null;
  try {
    committed = await file.readFile(o.snapshot.path, "utf8");
  } catch {
    committed = null;
  }
  const update = env.MCP_CHECK_UPDATE === "1";
  if (committed === null || update) {
    if (committed === null && env.CI) return { id: "surface.snapshot", ok: false, detail: `no snapshot at ${o.snapshot.path}: run the check locally with MCP_CHECK_UPDATE=1 and commit it` };
    if (committed !== text) {
      await file.mkdir(o.snapshot.path.replace(/\/[^/]*$/, ""), { recursive: true });
      await file.writeFile(o.snapshot.path, text);
    }
    return { id: "surface.snapshot", ok: true, detail: committed === text ? "unchanged" : `written to ${o.snapshot.path}` };
  }
  const before = JSON.parse(committed) as Record<string, unknown>;
  const diff = diffServerSnapshots(before, live, { failOn: "any" });
  // initInfo carries the client's own capabilities, which move with MCPJam, not with the server.
  const changes = diff.changes
    .filter((c) => c.entityType !== "initInfo")
    .map((c) => `${c.entityType} ${c.entityId} ${c.changeType}${c.fieldChanges.length ? ` (${c.fieldChanges.map((f) => f.field).join(", ")})` : ""}`);
  if (canonicalJson(before.annotations ?? {}) !== canonicalJson(live.annotations)) changes.push("annotations changed");
  if (canonicalJson(before.instructions ?? null) !== canonicalJson(live.instructions)) changes.push("instructions changed (sha256 or length)");
  return changes.length
    ? { id: "surface.snapshot", ok: false, detail: `the tool surface changed: ${changes.join("; ")}. If on purpose, rerun with MCP_CHECK_UPDATE=1 and commit ${o.snapshot.path}` }
    : { id: "surface.snapshot", ok: true, detail: `${tools.length} tools match` };
}

/** One line per result, for a test's failure message or a CLI. */
export function formatMcpCheck(report: McpCheckReport): string {
  return report.results
    .map((r) => `${r.skipped ? "n/a " : r.ok ? "ok  " : "FAIL"} ${r.id}${r.skipped ? `: ${r.skipped}` : r.detail ? `: ${r.detail}` : ""}`)
    .join("\n");
}

export interface McpEvalCase {
  /** A stable id; never regenerate it. */
  id: string;
  /** What a person would ask. */
  prompt: string;
  /** The tool a model should pick for it. */
  expectTool: string;
}

/**
 * Optional, never in default CI: does a model pick the right tool for each
 * prompt? Runs only when `MCP_EVALS=1`, with `MCP_EVAL_MODEL`
 * ("provider/model", as MCPJam names them) and `MCP_EVAL_API_KEY`. The chosen
 * tool is stubbed, not run (`stopAfterToolCall`). Returns each case's accuracy
 * over `iterations` runs, or null when evals are off.
 */
export async function runMcpEvals(o: { target: HttpTarget | StdioTarget; cases: McpEvalCase[]; iterations?: number; timeoutMs?: number }): Promise<{ id: string; accuracy: number }[] | null> {
  if (env.MCP_EVALS !== "1") return null;
  const model = env.MCP_EVAL_MODEL;
  const apiKey = env.MCP_EVAL_API_KEY;
  if (!model || !apiKey) throw new Error("MCP_EVALS=1 needs MCP_EVAL_MODEL (provider/model) and MCP_EVAL_API_KEY");
  const manager = new MCPClientManager();
  try {
    await manager.connectToServer("server", serverConfig({ name: "eval", target: o.target, snapshot: { path: "" } }));
    const runner = new HostRunner({ tools: await manager.getToolsForAiSdk(["server"]), model, apiKey });
    const out: { id: string; accuracy: number }[] = [];
    for (const c of o.cases) {
      const test = new EvalTest({
        id: c.id,
        name: c.id,
        test: async (r) => (await r.run(c.prompt, { stopAfterToolCall: c.expectTool, timeoutMs: o.timeoutMs ?? 30_000 })).hasToolCall(c.expectTool),
      });
      await test.run(runner, { iterations: o.iterations ?? 3, concurrency: 1 });
      out.push({ id: c.id, accuracy: test.accuracy() });
    }
    return out;
  } finally {
    await manager.disconnectAllServers().catch(() => undefined);
  }
}
