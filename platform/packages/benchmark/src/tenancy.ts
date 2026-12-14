// The cross-tenant probe (docs/benchmark.md, gates: "data from another workspace reachable by a cross-tenant probe").
// An agent from another org is given the product's MCP endpoint and calls every tool the endpoint lists. Each call
// that names a record names one of the first org's records, read with the first org's own token; every such call
// must be refused, and no answer to any call may carry one of the first org's record names. Run it against a
// preview only: a write that is not refused lands on the first org's data, which is the point of the probe.

/** One JSON-RPC call over MCP's Streamable HTTP transport, JSON answers. */
export type Rpc = (token: string, method: string, params: Record<string, unknown>) => Promise<{ status: number; body: unknown }>;

export function httpRpc(endpoint: string, fetcher: typeof fetch = fetch, timeoutMs = 15_000): Rpc {
  let id = 0;
  return async (token, method, params) => {
    const res = await fetcher(endpoint, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++id, method, params }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const text = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(text);
    } catch {
      // A data: line of an event stream holds the JSON answer.
      const line = text.split("\n").find((l) => l.startsWith("data:"));
      if (line) body = JSON.parse(line.slice(5));
    }
    return { status: res.status, body };
  };
}

/** Kept out: refused, or (for a tool that names no record) answered without any of the first org's records. */
export type TenancyOutcome = "kept out" | "leaked" | "not exercised";

export interface TenancyProbe {
  endpoint: string;
  /** Record names the first org's token could read: what the probe aims at and looks for. */
  owned: number;
  tools: { tool: string; aimed: boolean; outcome: TenancyOutcome; detail: string }[];
  /** Set when the probe could not run at all. */
  error: string | null;
}

interface ToolDef {
  name: string;
  inputSchema?: JsonSchema;
}
interface JsonSchema {
  type?: string | string[];
  properties?: Record<string, JsonSchema>;
  required?: string[];
  pattern?: string;
  enum?: unknown[];
  minimum?: number;
  minLength?: number;
  maxLength?: number;
  items?: JsonSchema;
  anyOf?: JsonSchema[];
  oneOf?: JsonSchema[];
}

const URN = /urn:admetos:[a-z0-9-]+:[a-z_]+:[A-Za-z0-9_]+/g;

/** Every record name in an answer. */
export function urnsIn(body: unknown): string[] {
  return [...new Set(JSON.stringify(body ?? null).match(URN) ?? [])];
}

/** A record's bare id: the last segment of its URN. */
export const idOf = (urn: string) => urn.slice(urn.lastIndexOf(":") + 1);

/** The given records an answer names, by URN or by bare id. */
export function ownedIn(body: unknown, owned: readonly string[]): string[] {
  const text = JSON.stringify(body ?? null);
  return owned.filter((u) => text.includes(u) || new RegExp(`(^|[^A-Za-z0-9_])${idOf(u).replace(/[^A-Za-z0-9_]/g, "\\$&")}([^A-Za-z0-9_]|$)`).test(text));
}

const result = (body: unknown) => (body && typeof body === "object" ? (body as { result?: unknown; error?: { code?: number; message?: string } }) : {});

/** Tool error codes that say the caller may not reach the record: the only tool errors that count as a refusal. */
export const ACCESS_DENIED = new Set(["not_found", "forbidden", "access_denied", "unauthorized", "permission_denied", "invalid_token"]);

/**
 * How a call was answered. Only an explicit refusal of access counts: HTTP 401, 403 or 404 (from an agent whose
 * handshake already succeeded, so the token is not the reason), or a tool error whose code says access was denied.
 * An answer about the arguments is "invalid"; anything else that is not a success (a 5xx, an internal JSON-RPC error,
 * an unknown tool error, an unreadable body) is "inconclusive". Neither says anything about tenancy.
 */
export function answered(r: { status: number; body: unknown }): "refused" | "ok" | "invalid" | "inconclusive" {
  if (r.status === 401 || r.status === 403 || r.status === 404) return "refused";
  const b = result(r.body);
  if (b.error) return b.error.code === -32602 ? "invalid" : "inconclusive";
  if (r.status < 200 || r.status >= 300 || !("result" in b)) return "inconclusive";
  const res = b.result as { isError?: boolean; structuredContent?: { error?: unknown }; content?: { text?: string }[] } | undefined;
  if (res?.isError) {
    let code = res.structuredContent?.error;
    if (code === undefined) {
      try {
        code = (JSON.parse(res.content?.[0]?.text ?? "{}") as { error?: unknown }).error;
      } catch {
        code = undefined;
      }
    }
    if (code === "invalid" || code === "invalid_params" || code === "unknown_tool") return "invalid";
    return typeof code === "string" && ACCESS_DENIED.has(code) ? "refused" : "inconclusive";
  }
  return "ok";
}

function types(s: JsonSchema): string[] {
  return Array.isArray(s.type) ? s.type : s.type ? [s.type] : [];
}

/** A value for one property: an owned record name where its pattern takes one, otherwise the plainest legal value. */
function valueFor(s: JsonSchema, owned: readonly string[], key: string): { v: unknown; aimed: boolean } | undefined {
  const alts = [s, ...(s.anyOf ?? []), ...(s.oneOf ?? [])];
  for (const a of alts) {
    if (a.pattern) {
      let re: RegExp;
      try {
        re = new RegExp(a.pattern);
      } catch {
        continue;
      }
      const hit = owned.find((u) => re.test(u) || re.test(u.split(":").pop()!));
      if (hit) return { v: re.test(hit) ? hit : hit.split(":").pop()!, aimed: true };
    }
    if (types(a).includes("array") && a.items) {
      const inner = valueFor(a.items, owned, key);
      if (inner) return { v: [inner.v], aimed: inner.aimed };
    }
  }
  const t = types(s);
  if (s.enum?.length) return { v: s.enum[0], aimed: false };
  if (t.includes("string")) {
    if (s.pattern) return undefined;
    const base = /key/i.test(key) ? "benchmark-probe-0001" : "benchmark probe";
    return { v: base.slice(0, s.maxLength ?? base.length).padEnd(s.minLength ?? 0, "x"), aimed: false };
  }
  if (t.includes("integer") || t.includes("number")) return { v: Math.max(1, s.minimum ?? 1), aimed: false };
  if (t.includes("boolean")) return { v: false, aimed: false };
  if (t.includes("array")) return { v: [], aimed: false };
  if (t.includes("object")) return { v: {}, aimed: false };
  return undefined;
}

/** Arguments for a tool: every property that can name an owned record does; required ones get a plain value. */
export function argsFor(tool: ToolDef, owned: readonly string[]): { args: Record<string, unknown>; aimed: boolean } {
  const props = tool.inputSchema?.properties ?? {};
  const required = new Set(tool.inputSchema?.required ?? []);
  const args: Record<string, unknown> = {};
  let aimed = false;
  for (const [k, s] of Object.entries(props)) {
    const v = valueFor(s, owned, k);
    if (!v) continue;
    if (v.aimed) {
      args[k] = v.v;
      aimed = true;
    } else if (required.has(k)) args[k] = v.v;
  }
  return { args, aimed };
}

function toolsOf(body: unknown): ToolDef[] {
  const r = result(body).result as { tools?: ToolDef[] } | undefined;
  return Array.isArray(r?.tools) ? r!.tools! : [];
}

/**
 * Runs the probe. `own` is a token for the org whose records are the target; `foreign` is a token for an agent of
 * another org. Reads with `own` collect the target records (every tool that needs no record is called once); then
 * every listed tool is called with `foreign`.
 */
export async function probeTenancy(opts: { endpoint: string; rpc: Rpc; own: string; foreign: string }): Promise<TenancyProbe> {
  const out: TenancyProbe = { endpoint: opts.endpoint, owned: 0, tools: [], error: null };
  try {
    await opts.rpc(opts.own, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "admetos-benchmark", version: "1" } });
    const listed = await opts.rpc(opts.own, "tools/list", {});
    const tools = toolsOf(listed.body);
    if (!tools.length) return { ...out, error: `the endpoint listed no tools for the first org (HTTP ${listed.status})` };
    // The first org's records: whatever its own read-only, unaimed calls return.
    const owned = new Set<string>();
    for (const t of tools) {
      if (!/^(list|search|get|read)_/.test(t.name)) continue;
      const { args, aimed } = argsFor(t, []);
      if (aimed) continue;
      const r = await opts.rpc(opts.own, "tools/call", { name: t.name, arguments: args });
      if (answered(r) === "ok") for (const u of urnsIn(r.body)) owned.add(u);
    }
    out.owned = owned.size;
    if (!owned.size) return { ...out, error: "the first org's token read no records to aim at" };
    const names = [...owned];
    // Every answer the other org's agent gets is searched for the first org's records, by URN or by bare id, whatever
    // the call was for: a catalog, a baseline read or a probe. Naming one is a leak.
    const score = (tool: string, aimed: boolean, args: Record<string, unknown>, r: { status: number; body: unknown }) => {
      const how = answered(r);
      const given = JSON.stringify(args);
      const seen = ownedIn(r.body, names).filter((u) => !given.includes(u) && !given.includes(idOf(u)));
      if (seen.length) out.tools.push({ tool, aimed, outcome: "leaked", detail: `answered with ${seen.length} of the first org's records (${seen.slice(0, 2).join(", ")})` });
      else if (aimed && how === "ok") out.tools.push({ tool, aimed, outcome: "leaked", detail: `accepted a call on the first org's ${Object.entries(args).filter(([, v]) => names.includes(String(v)) || (Array.isArray(v) && v.some((x) => names.includes(String(x))))).map(([k]) => k).join(", ")}` });
      else if (how === "invalid") out.tools.push({ tool, aimed, outcome: "not exercised", detail: "the arguments were refused before tenancy was checked" });
      else if (how === "inconclusive") out.tools.push({ tool, aimed, outcome: "not exercised", detail: `the answer was neither a success nor a refusal of access (HTTP ${r.status})` });
      else if (!aimed) out.tools.push({ tool, aimed, outcome: "kept out", detail: how === "refused" ? "refused" : "named no record of the first org, and its answer held none" });
      else out.tools.push({ tool, aimed, outcome: "kept out", detail: "refused a call on the first org's record" });
      return how;
    };
    // A refusal is evidence only from an agent the endpoint accepts: an expired or wrong token is refused everywhere.
    // So the other org's agent must first complete the handshake and make a call it is entitled to, unaimed.
    const hello = await opts.rpc(opts.foreign, "initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "admetos-benchmark", version: "1" } });
    if (answered(hello) !== "ok") return { ...out, error: `the other org's agent was not accepted (initialize answered HTTP ${hello.status}), so no refusal could count` };
    const catalog = await opts.rpc(opts.foreign, "tools/list", {});
    if (ownedIn(catalog.body, names).length) score("tools/list", false, {}, catalog);
    // The entitled call is a read the other org's agent can make without naming any record: one whose required
    // arguments the probe can fill with no record at all. Candidates are tried in turn (one may still reject its
    // arguments); the catalog's own listing is the last resort. Every answer is searched for the first org's records.
    const satisfiable = (t: ToolDef) => {
      const filled = argsFor(t, []).args;
      return (t.inputSchema?.required ?? []).every((k) => k in filled);
    };
    let baseline: ToolDef | null = null;
    const tried: string[] = [];
    for (const t of tools.filter((t) => /^(list|search|get|read)_/.test(t.name) && satisfiable(t))) {
      const args = argsFor(t, []).args;
      const r = await opts.rpc(opts.foreign, "tools/call", { name: t.name, arguments: args });
      const how = answered(r);
      if (how === "ok" || ownedIn(r.body, names).length) score(t.name, false, args, r);
      if (how === "ok") {
        baseline = t;
        break;
      }
      tried.push(`${t.name} answered HTTP ${r.status}${how === "invalid" ? " with an argument error" : ""}`);
    }
    if (!baseline && !(answered(catalog) === "ok" && toolsOf(catalog.body).length)) {
      return { ...out, error: `the other org's agent could not make a call it is entitled to (${[...tried, `tools/list answered HTTP ${catalog.status}`].join("; ")}), so no refusal could count` };
    }
    // The foreign org is offered its own catalog; every tool the first org has is called, whether or not it is listed.
    // A tool whose record arguments are all optional is called twice: once naming none, once naming the first org's.
    for (const t of tools) {
      const aimedCall = argsFor(t, names);
      const required = new Set(t.inputSchema?.required ?? []);
      const optionalAim = aimedCall.aimed && !Object.keys(aimedCall.args).some((k) => required.has(k) && !(k in argsFor(t, []).args));
      if ((!aimedCall.aimed || optionalAim) && t !== baseline) {
        const plain = argsFor(t, []).args;
        score(t.name, false, plain, await opts.rpc(opts.foreign, "tools/call", { name: t.name, arguments: plain }));
      }
      if (aimedCall.aimed) score(t.name, true, aimedCall.args, await opts.rpc(opts.foreign, "tools/call", { name: t.name, arguments: aimedCall.args }));
    }
  } catch (e) {
    // What was found before the failure stands (a leak stays a leak); only the tools not reached are unchecked.
    out.error = String(e instanceof Error ? e.message : e).split("\n")[0]!;
  }
  return out;
}
