import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import { describe, expect, it, vi } from "vitest";
import {
  MCP_ACCESS_KEY_GRANT, MCP_ORIGIN, MCP_READ_RESOLUTION_TYPE, McpReadResolutionRequest,
  type McpReadResolutionEnvelope, canonicalJson, mcpReadTargets,
} from "@admetos/contracts";
import { decodeMcpReadResolution, encodeMcpReadResolution } from "@admetos/sdk/mcp-wire";
import { base64url, decodeJwt } from "jose";
import { oauthHost } from "../workerd/oauth.js";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { createGatewayClient, createGatewayProofs } from "@admetos/sdk/mcp-client";
import { ONLY_READS } from "@admetos/mcp/src/catalog.js";
import { world } from "./mcp-products-world.js";

type World = Awaited<ReturnType<typeof world>>;
const six = ["cards_list_cards", "drive_list_files", "candor_evidence_list",
  "connections_linear_list_linear_issues", "messaging_peek", "collab_recent_notifications"];
const auth = (token: string) => ({ token, signal: AbortSignal.timeout(15_000) });
function client(w: World, active = true, send = w.accountsFetch, cache: "off" | "credential" = "off") {
  const server = w.fresh(true, cache, send, active);
  return createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "resolution", version: "1" },
    fetch: async (input, init) => server.fetch(new Request(input, init)) });
}
function reset(w: World) {
  Object.assign(w.counts, { directory: 0, exchanges: 0, product: 0 });
}

describe("private read resolution", () => {
  it("matches ordinary discovery and saves one lookup per fresh check without merging action exchanges", async () => {
    const w = await world(false, true);
    try {
      const requests: McpReadResolutionRequest[] = [];
      const fast = client(w, true, async (input, init) => {
        const body = new URLSearchParams(String(init?.body));
        if (body.get("requested_token_type") === MCP_READ_RESOLUTION_TYPE) {
          requests.push(McpReadResolutionRequest.parse(JSON.parse(body.get("admetos_mcp")!)));
        }
        return w.accountsFetch(input, init);
      });
      const regular = client(w, false);
      const inspect = (api: typeof fast, names = six, token = w.agent) => api.prepareReads({ ...auth(token), names });
      const baseline = await inspect(regular);
      expect(baseline.complete).toBe(true);
      reset(w);
      expect(await inspect(fast)).toEqual(baseline);
      expect(w.counts).toEqual({ directory: 0, exchanges: 1, product: 6 });
      expect(requests[0]!.targets.map(row => row.app)).toEqual(six.map(n => n.split("_")[0]).sort());
      expect(w.policy.requests).toHaveLength(0);
      const names = [six[0]!, six[1]!, six[3]!];
      const prepared = await inspect(regular, names);
      const run = () => fast.readGroup({ ...auth(w.agent), prepared, reads: names.map(name => ({ name })) });
      reset(w);
      expect(await run()).toMatchObject({ status: "returned", complete: true,
        outcomes: names.map(name => ({ name, state: "success", receipt: expect.any(String) })) });
      expect(w.counts).toEqual({ directory: 0, exchanges: 4, product: 6 });
      expect(w.policy.requests).toHaveLength(3);
      expect((await w.grant("DELETE")).status).toBe(200);
      reset(w);
      expect(await run()).toMatchObject({ status: "refused", complete: false, reason: "confirmation" });
      expect(w.counts).toEqual({ directory: 0, exchanges: 1, product: 3 });
      expect(w.policy.requests).toHaveLength(3);
      const single = await inspect(fast, [six[1]!], w.key);
      reset(w);
      expect((await fast.readPrepared({ ...auth(w.key), prepared: single, reads: [{ name: six[1]! }] })).complete).toBe(true);
      expect(w.counts).toEqual({ directory: 0, exchanges: 3, product: 2 });
      expect(w.policy.requests).toHaveLength(4);
      expect(new Set(requests.map(t => t.nonce)).size).toBe(5);
      expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(4);
    } finally { w.sqlite.close(); }
  }, 30_000);
});
it("limits resolution to private service selections and skips speculative signing under a metadata cache", async () => {
  const w = await world(false, true);
  try {
    const fast = client(w);
    const warm = client(w, true, w.accountsFetch, "credential");
    const names = [six[1]!];
    const check = (api: typeof fast, token = w.agent) => api.prepareReads({ ...auth(token), names });
    reset(w);
    const prior = await check(warm);
    expect(prior.complete).toBe(true);
    expect(await check(warm)).toEqual(prior);
    expect(w.counts).toEqual({ directory: 2, exchanges: 1, product: 1 });
    reset(w);
    expect((await warm.readPrepared({ ...auth(w.agent), prepared: prior, reads: names.map(name => ({ name })) })).complete).toBe(true);
    expect(w.counts).toEqual({ directory: 0, exchanges: 2, product: 2 });
    const { renewed, raw } = await w.onboard();
    try {
      reset(w);
      const input = { ...auth(renewed), names: ["notes_get_note", ...names] };
      expect((await fast.checkReads(input)).complete).toBe(true);
      expect(w.counts.directory).toBe(1);
      expect(w.counts.exchanges).toBe(1);
    } finally { raw.close(); }
    const fixed = ["messaging_peek", "drive_create_folder", "drive_search_files", "drive_list_files"];
    reset(w);
    const checked = await fast.checkReads({ ...auth(w.key), names: fixed });
    expect(checked.reads.map(r => r.state)).toEqual(["unavailable", "unavailable", "listed", "listed"]);
    expect(w.listings.at(-1)).toMatchObject({ app: "drive", selected: ["list_files", "search_files"], scopes: ["drive:read"] });
    expect(w.counts).toEqual({ directory: 0, exchanges: 2, product: 1 });
    const disabled = await w.submit("/mcp-permissions", new URLSearchParams({
      org: "acme", revision: "0", target: "me", preset: "off",
    }));
    expect(disabled.status).toBe(200);
    reset(w);
    expect((await check(fast, w.key)).complete).toBe(false);
    expect(w.counts).toEqual({ directory: 0, exchanges: 2, product: 0 });
    expect(w.policy.requests).toHaveLength(1);
  } finally { w.sqlite.close(); }
}, 30_000);

it("keeps DPoP at the gateway and resolves only current OAuth consent", async () => {
  const w = await world(false, true);
  try {
    const url = MCP_ORIGIN + "/acme";
    const proofs = await createGatewayProofs({ issuer: ISSUER, url });
    const host = await oauthHost({ async send(name, address, init) {
      expect(name).toBe("accounts");
      return w.publicIssuer(address, init);
    } }, w.acme.owner.browser, "acme", proofs);
    const seen = new Set<string>();
    const store = { reserve({ key }: { key: string }) {
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    } };
    const server = w.fresh(true, "off", async (input, init) => {
      expect(new Headers(init?.headers).has("dpop")).toBe(false);
      return w.accountsFetch(input, init);
    }, true, store);
    const sdk = createGatewayClient({ url, client: { name: "proofs", version: "1" }, proofs,
      fetch: async (input, init) => server.fetch(new Request(input, init)) });
    const names = ["drive_list_files"];
    reset(w);
    const prepared = await sdk.prepareReads({ ...auth(host.current), names });
    expect(prepared.complete).toBe(true);
    expect((await sdk.readPrepared({ ...auth(host.current), prepared, reads: names.map(name => ({ name })) })).complete).toBe(true);
    expect(w.counts).toEqual({ directory: 0, exchanges: 3, product: 3 });
    expect(seen.size).toBe(2);
    const outside = await sdk.checkReads({ ...auth(host.current), names: [six[0]!] });
    expect(outside.complete).toBe(false);
    const ordinary = w.fresh(true, "off", w.accountsFetch, false, store);
    const compare = createGatewayClient({ url, client: { name: "compare", version: "1" }, proofs,
      fetch: async (input, init) => ordinary.fetch(new Request(input, init)) });
    // The sign-in remains valid. None of these consent revisions
    // grants a read after withdrawal and reauthorization.
    for (const token of host.previous) {
      const count = w.counts.product;
      const before = await compare.request({ ...auth(token), id: 1, method: "tools/call",
        params: { name: "admetos_search", arguments: { reads: names } } });
      const response = await sdk.request({ ...auth(token), id: 1, method: "tools/call",
        params: { name: "admetos_search", arguments: { reads: names } } });
      expect(response.status).toBe(200);
      expect(before.status).toBe(200);
      expect(response.result?.structuredContent).toEqual(before.result?.structuredContent);
      expect(response.result?.structuredContent).toMatchObject({
        complete: false, reads: [{ name: "drive_list_files", state: "unavailable" }],
      });
      expect(w.counts.product).toBe(count);
    }
    expect(w.counts.product).toBe(3);
    expect(w.policy.requests).toHaveLength(1);
  } finally { w.sqlite.close(); }
}, 30_000);
function resolve(w: World, send = w.accountsFetch, names = six.slice(0, 2)) {
  return w.directory(true, send, true).resolveReads!(
    w.agent, AbortSignal.timeout(8000), { id: w.acme.id, slug: "acme" }, mcpReadTargets(names),
  );
}

it("requires the named binding, gateway authentication, exact target and caller workspace", async () => {
  const w = await world(false, true);
  try {
    let captured: RequestInit | undefined;
    const group = await resolve(w, async (input, init) => {
      captured = init;
      return w.accountsFetch(input, init);
    });
    expect(group?.apps.map(a => a.id)).toEqual(["cards", "drive"]);
    const address = ISSUER + "/oauth2/token";
    if (!captured) throw Error("No resolution request");
    const init = captured;
    const body = new URLSearchParams(String(init.body));
    expect(body.get("requested_token_type")).toBe(MCP_READ_RESOLUTION_TYPE);
    const request = McpReadResolutionRequest.parse(JSON.parse(body.get("admetos_mcp")!));
    expect(request.org).toEqual({ id: w.acme.id, slug: "acme" });
    expect(request.targets.map(t => t.reads)).toEqual([["list_cards"], ["list_files"]]);
    const check = async (fields: Record<string, string> = {}, send = w.accountsFetch, headers = init.headers) => {
      const form = new URLSearchParams(body);
      for (const [key, value] of Object.entries(fields)) form.set(key, value);
      const response = await send(address, { ...init, headers, body: form.toString() });
      const json = await response.json() as Record<string, unknown>;
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(json.access_token).toBeUndefined();
      expect(json.error).toBeTruthy();
    };
    await check({}, w.publicIssuer);
    const missing = new Headers(init.headers);
    missing.delete("authorization");
    await check({}, w.accountsFetch, missing);
    for (const field of ["resource", "scope", "audience", "actor_token", "subject_token_type"]) await check({ [field]: "other" });
    for (const change of [
      { org: { ...request.org, id: "different" } }, { org: { ...request.org, slug: "other" } },
      { v: 2 }, { accessVersion: 0 }, { nonce: "none" }, { surplus: 1 },
      { checkBudget: false }, { checkBudget: 1 }, { checkBudget: {} },
      { targets: [...request.targets].reverse() }, { targets: [...request.targets, ...request.targets] },
      { targets: [{ ...request.targets[0], reads: ["list_cards", "list_cards"] }] },
      { targets: [{ ...request.targets[0], reads: ["z", "x"] }] },
      { targets: [{ ...request.targets[0], reads: ["a", "b", "c", "d", "e", "f"] }, request.targets[1]] },
    ]) await check({ admetos_mcp: canonicalJson({ ...request, ...change }) });
    await check({ admetos_mcp: canonicalJson(request).replace("{", '{"v":1,') });
    await check({ admetos_mcp: " ".repeat(4096) + canonicalJson(request) });
    // Unknown reads, effects and destination drift yield no credential.
    const selection = { ...request, targets: request.targets.map((row, i) => i
      ? { ...row, reads: ["create_folder", "missing"] }
      : { ...row, destination: request.targets[1]!.destination }) };
    body.set("admetos_mcp", canonicalJson(selection));
    const result = await w.accountsFetch(address, { ...init, body: body.toString() });
    expect(result.status).toBe(200);
    const payload = await result.json() as { access_token: string };
    expect(decodeMcpReadResolution(payload.access_token).entries).toEqual([]);
    expect(w.seen).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);
type ResponseBody = { access_token: string; token_type: string; issued_token_type: string; expires_in: number; scope: string };
function unpack(body: ResponseBody): McpReadResolutionEnvelope {
  return decodeMcpReadResolution(body.access_token);
}

it("checks every entry before the first listing and never retries a failed resolution through another path", async () => {
  const w = await world(false, true);
  try {
    let previous: ResponseBody | undefined;
    await resolve(w, async (input, init) => {
      const response = await w.accountsFetch(input, init);
      previous = await response.clone().json() as ResponseBody;
      return response;
    });
    const changes: Record<string, (envelope: McpReadResolutionEnvelope) => void> = {
      unexpectedBudget: e => { e.budget = { mode: "no_ticket_limit" }; },
      page: e => { e.request = unpack(previous!).request; },
      org: e => { e.org.id = "wrong"; },
      slug: e => { e.org.slug = "different"; },
      empty: e => { e.entries.length = 0; e.org.slug = "other"; },
      order: e => { e.entries.reverse(); },
      duplicate: e => { e.entries.push(e.entries[1]!); },
      route: e => { e.entries[1]!.product.mcp = e.entries[0]!.product.mcp; },
      unsolicited: e => { e.entries[1]!.product.id = "other"; },
      audience: e => { e.entries[1]!.access_token = e.entries[0]!.access_token; },
      scopes: e => { e.entries[1]!.scope = "openid"; },
      substitution: e => { e.entries[1]!.product.tools = e.entries[0]!.product.tools; },
      change: e => { e.entries[1]!.product.tools = e.entries[1]!.product.tools.filter(t => t.name === "list_files"); },
      token: e => { e.entries[1]!.access_token = "invalid"; },
    };
    const faults: Record<string, (body: ResponseBody) => Response> = {
      ...Object.fromEntries(Object.entries(changes).map(([name, change]) => [name, (body: ResponseBody) => {
        const envelope = unpack(body);
        change(envelope);
        // Deliberately skip validation on the test sender. Only the
        // receiving gateway can reject this malformed body.
        const entries = envelope.entries.map(({ product, scope }) => ({
          scope, product: { ...product, tools: product.tools.map(({ name, ...shape }) => [name, shape]) },
        }));
        const frame = base64url.encode(JSON.stringify({ ...envelope, entries }));
        return Response.json({ ...body, access_token: [frame, ...envelope.entries.map(e => e.access_token)].join("~") });
      }])),
      encoding: body => Response.json({ ...body, access_token: "!" }),
      version: body => Response.json({ ...body, issued_token_type: "other" }),
      type: body => Response.json({ ...body, token_type: "Bearer" }),
      scope: body => Response.json({ ...body, scope: "openid" }),
      expiry: body => Response.json({ ...body, expires_in: body.expires_in - 1 }),
      oversize: () => Response.json({}, { headers: { "content-length": "5000000" } }),
      redirect: () => new Response(null, { status: 307, headers: { location: ISSUER + "/mcp/apps" } }),
      outage: () => Response.json({ error: "temporarily_unavailable" }, { status: 503 }),
      response: () => { throw new Error("binding unavailable"); },
    };
    reset(w);
    for (const [name, fault] of Object.entries(faults)) {
      let sends = 0;
      const sdk = client(w, true, async (input, init) => {
        sends++;
        const response = await w.accountsFetch(input, init);
        return fault(await response.json() as ResponseBody);
      });
      const result = await sdk.request({ ...auth(w.agent), method: "tools/call", id: 1,
        params: { name: "admetos_search", arguments: { reads: six.slice(0, 2) } } });
      expect(result.status, name).toBe(503);
      expect(sends, name).toBe(1);
    }
    expect(w.counts).toEqual({ directory: 0, exchanges: Object.keys(faults).length, product: 0 });
    expect(w.policy.requests).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it("releases only the matching listing credential once and retains no token in serialized metadata", async () => {
  const w = await world(false, true);
  try {
    const resolved = (await resolve(w))!;
    const [cards, drive] = resolved.apps;
    const selection = { ...cards!, [ONLY_READS]: ["list_cards"] };
    const issued = await resolved.listing(selection);
    expect(decodeJwt(issued.access_token)).toMatchObject({ admetos_mcp: { purpose: "list" } });
    expect(JSON.stringify(resolved)).not.toContain(issued.access_token);
    await expect(resolved.listing(selection)).rejects.toThrow();
    await expect(resolved.listing({ ...drive!, [ONLY_READS]: ["search_files"] })).rejects.toThrow();
    await expect(resolved.listing({ ...drive!, [ONLY_READS]: ["list_files"] })).rejects.toThrow();
    expect(w.counts.product).toBe(0);
  } finally { w.sqlite.close(); }
}, 30_000);
if (process.env.MCP_RESOLUTION_COST === "1") it("counts issuer requests, SQLite statements and payloads without recording credentials", async () => {
  const w = await world(true, true);
  const sql = vi.spyOn(w.sqlite, "prepare");
  const bytes = (value: string) => new TextEncoder().encode(value).length;
  try {
    const fixed = await issueFixedReads("acme", [
      "admetos.read-list/v1 person", "billing_wallet_summary billing:summary", "candor_evidence_list drive:app",
      "drive_list_files drive:read", "",
    ].join("\n"), async (path, form) => (await w.submit(path, form)).text());
    for (const kind of ["agent", "fixed"] as const) {
      const token = kind === "agent" ? w.agent : fixed;
      for (const names of kind === "agent" ? [[six[1]!], six.slice(0, 3), six] :
        [[six[1]!], ["billing_wallet_summary", "candor_evidence_list", six[1]!]]) {
        async function profile(active: boolean) {
          let requests = 0, statements = 0, queryAndBody = 0, responseBytes = 0;
          const api = client(w, active, async (input, init) => {
            const payload = String(init?.body ?? "");
            // Measure only the directory and listing issuer work. Key
            // redemption and individual action checks remain unchanged.
            if (new URLSearchParams(payload).get("grant_type") === MCP_ACCESS_KEY_GRANT) return w.accountsFetch(input, init);
            const before = sql.mock.calls.length;
            const result = await w.accountsFetch(input, init);
            const body = await result.arrayBuffer();
            requests++;
            statements += sql.mock.calls.length - before;
            queryAndBody += bytes(new URL(String(input)).search) + bytes(payload);
            responseBytes += body.byteLength;
            return new Response(body, result);
          });
          async function sample() {
            sql.mockClear();
            requests = statements = queryAndBody = responseBytes = 0;
            const result = await api.prepareReads({ ...auth(token), names });
            expect(result.complete).toBe(true);
            return { result, cost: { requests, statements, queryAndBody, responseBytes } };
          }
          await sample();
          return sample();
        }
        const separate = await profile(false);
        const combined = await profile(true);
        expect(combined.result).toEqual(separate.result);
        expect([separate.cost.requests, combined.cost.requests]).toEqual([2, 1]);
        expect(combined.cost.statements).toBeLessThan(separate.cost.statements);
        console.log("MCP_RESOLUTION_COST " + JSON.stringify({ kind, products: names.length,
          separate: separate.cost, combined: combined.cost }));
      }
    }
    expect(w.policy.requests).toHaveLength(0);
  } finally {
    sql.mockRestore();
    w.sqlite.close();
  }
}, 30_000);

it("uses one authority read for cold ticket discovery, honors mixed caches and keeps dynamic listings fresh", async () => {
  const w = await world(false, true);
  try {
    const sdk = client(w, true, w.accountsFetch, "credential");
    const observe = async (names: string[], expected: number[], token = w.agent) => {
      reset(w);
      const shown = await sdk.checkReadBudget({ ...auth(token), names });
      expect(shown.fits).toBe(true);
      expect(shown.reads.map(r => r.name)).toEqual(names);
      expect([w.counts.directory, w.counts.exchanges, w.counts.product]).toEqual(expected);
      return shown;
    };
    const drive = [six[1]!], dynamic = [six[3]!];
    const first = await observe(drive, [0, 1, 1]);
    expect(await observe(drive, [1, 0, 0])).toEqual(first);
    await observe([...drive, six[0]!], [1, 1, 1]);
    await observe([six[0]!, ...drive], [1, 0, 0]);
    await observe(dynamic, [0, 1, 1]);
    await observe(dynamic, [0, 1, 1]);
    await observe([...dynamic, ...drive], [1, 1, 1]);
    const personal = await observe(drive, [0, 2, 1], w.key);
    expect(personal.prepared).not.toEqual(first.prepared);
    expect(await observe(drive, [1, 1, 0], w.key)).toEqual(personal);
    expect(w.policy.requests).toHaveLength(0);
  } finally { w.sqlite.close(); }
}, 30_000);

it("rejects missing, stale, misordered or unlisted ticket information before using any signed listing", async () => {
  const w = await world(false, true);
  try {
    const names = ["drive_search_files", "drive_list_files"];
    const token = await w.mintRead(
      "admetos.read-list/v1 agent\ndrive_list_files drive:read\ndrive_search_files drive:read\n",
      JSON.stringify({ drive_list_files: {}, drive_search_files: { query: "fixture" } }), 120, true);
    const sdk = client(w);
    const fresh = await sdk.checkReadBudget({ ...auth(token), names });
    expect(fresh.fits).toBe(true);
    const used = await sdk.readGroup({ ...auth(token), prepared: fresh.prepared!, reads: [
      { name: names[0]!, arguments: { query: "fixture" } }, { name: names[1]! },
    ] });
    expect(used.complete).toBe(true);
    const ok = await sdk.checkReadBudget({ ...auth(token), names });
    expect(ok.budget).toEqual({ mode: "per_tool", spent: names });
    expect(ok.prepared).toBeUndefined();
    const changes: Record<string, (e: McpReadResolutionEnvelope) => void> = {
      missing: e => { delete e.budget; },
      stale: e => { e.request = "sha256:" + "0".repeat(64); },
      order: e => { e.budget = { mode: "per_tool", spent: names }; },
      unknown: e => { e.budget = { mode: "per_tool", spent: ["drive_unknown"] }; },
      product: e => { e.entries = []; },
      mode: e => { e.budget = { mode: "shared", available: 2 }; },
      unlimited: e => { e.budget = { mode: "no_ticket_limit" }; },
    };
    reset(w);
    for (const [label, mutate] of Object.entries(changes)) {
      let attempts = 0, changed = 0;
      const host = client(w, true, async (input, init) => {
        attempts++;
        const form = new URLSearchParams(String(init?.body));
        expect(form.get("requested_token_type")).toBe(MCP_READ_RESOLUTION_TYPE);
        expect(McpReadResolutionRequest.parse(JSON.parse(form.get("admetos_mcp")!)).checkBudget).toBe(true);
        const response = await w.accountsFetch(input, init);
        const body = await response.json() as ResponseBody;
        const envelope = unpack(body);
        expect(envelope.budget).toEqual({ mode: "per_tool", spent: [...names].sort() });
        mutate(envelope);
        const reply = Response.json({ ...body, access_token: encodeMcpReadResolution(envelope) });
        changed++;
        return reply;
      });
      await expect(host.checkReadBudget({ ...auth(token), names }), label).rejects.toThrow(/HTTP 503/);
      expect({ attempts, changed }, label).toEqual({ attempts: 1, changed: 1 });
    }
    expect(w.counts).toEqual({ directory: 0, exchanges: Object.keys(changes).length, product: 0 });
  } finally { w.sqlite.close(); }
}, 30_000);
