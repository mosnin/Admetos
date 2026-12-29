import { expect, it, vi } from "vitest";
import { base64url, decodeJwt } from "jose";
import {
  MCP_ACCESS_KEY_GRANT, MCP_GROUP_GRANTS_TYPE, MCP_ORIGIN, type McpGroupGrantsEnvelope, McpGroupGrantsRequest,
  MCP_CALL_TTL_SECONDS, mcpDigest, canonicalJson,
} from "@admetos/contracts";
import { createGatewayClient, createGatewayProofs, selectPreparedReads } from "@admetos/sdk/mcp-client";
import { decodeMcpGroupGrants as decode } from "@admetos/sdk/mcp-wire";
import { runWithTrace, startTrace } from "@admetos/sdk/trace";
import { ISSUER } from "@admetos/accounts/test/helpers.js";
import { world } from "./mcp-products-world.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";
import { oauthHost } from "../workerd/oauth.js";

type World = Awaited<ReturnType<typeof world>>;
const three = ["drive_list_files", "cards_list_cards", "connections_linear_list_linear_issues"];
const drive = ["drive_list_files", "drive_search_files"];
const reads = (names: string[]) => names.map(name => name === drive[1] ? { name, arguments: { query: "fixture" } } : { name });
const auth = (token: string) => ({ token, signal: AbortSignal.timeout(12_000) });
const url = MCP_ORIGIN + "/acme";
function client(w: World, send = w.accountsFetch, grouped = true, resolution = true) {
  const server = w.fresh(true, "off", send, resolution, undefined, grouped);
  return createGatewayClient({ url, client: { name: "group", version: "1" },
    fetch: async (input, init) => server.fetch(new Request(input, init)) });
}
function reset(w: World) {
  Object.assign(w.counts, { directory: 0, exchanges: 0, product: 0 });
  w.seen.length = 0;
}
function exchange(init: RequestInit | undefined) {
  const body = new URLSearchParams(String(init?.body));
  if (body.get("requested_token_type") !== MCP_GROUP_GRANTS_TYPE) return;
  return McpGroupGrantsRequest.parse(JSON.parse(body.get("admetos_mcp")!));
}

it("keeps three approvals, receipts and product tickets, with one private exchange after policy", async () => {
  const w = await world(false, true);
  try {
    const groups: McpGroupGrantsRequest[] = [];
    const fast = client(w, async (input, init) => {
      const req = exchange(init);
      const reply = await w.accountsFetch(input, init);
      if (req) {
        groups.push(req);
        expect(w.policy.requests.length).toBe(3 * groups.length);
        expect(reply.status).toBe(200);
        const { access_token } = await reply.clone().json() as { access_token: string };
        const envelope = decode(access_token);
        expect(envelope.request).toBe(await mcpDigest(req));
        expect(envelope.entries).toHaveLength(3);
        for (const [i, row] of envelope.entries.entries()) {
          expect(row?.access_token).toBeTruthy();
          const claims = decodeJwt(row!.access_token);
          expect(claims.admetos_mcp).toEqual(req.calls[i]!.permit);
          expect(claims.scope).toBe(row!.scope);
          expect(claims.exp! - claims.iat!).toBeLessThanOrEqual(MCP_CALL_TTL_SECONDS);
        }
      }
      return reply;
    });
    const separate = client(w, w.accountsFetch, false);
    const prepared = await separate.prepareReads({ ...auth(w.agent), names: three });
    expect(prepared.complete).toBe(true);
    for (const api of [fast, fast, separate]) {
      reset(w);
      const answer = await api.readGroup({ ...auth(w.agent), reads: reads(three), prepared });
      expect(answer).toMatchObject({ status: "returned", complete: true,
        outcomes: three.map(name => ({ name, receipt: expect.any(String), state: "success" })) });
      expect(w.counts).toEqual({ directory: 0, exchanges: api === fast ? 2 : 4, product: 6 });
      const calls = w.seen.filter(r => r.method === "tools/call");
      expect(calls).toHaveLength(3);
      expect(new Set(calls.map(row => row.audience)).size).toBe(3);
      expect(calls.every(row => row.permit.purpose === "call" && row.permit.effect === "read")).toBe(true);
    }
    expect(groups).toHaveLength(2);
    expect(groups[0]!.nonce).not.toBe(groups[1]!.nonce);
    expect(w.policy.requests).toHaveLength(9);
  } finally { w.sqlite.close(); }
}, 30_000);

it("refuses a decision carrying its sibling's trace even when the receipts differ", async () => {
  const w = await world(false, true);
  try {
    const api = client(w);
    const prepared = await api.prepareReads({ ...auth(w.agent), names: drive });
    const parent = startTrace();
    const decide = w.policy.decide;
    let first = "";
    w.policy.decide = async (...args) => {
      const d = await decide(...args);
      first ||= d.traceId;
      return { ...d, traceId: first };
    };
    reset(w);
    const result = await runWithTrace("mcp", parent, () => api.readGroup({
      ...auth(w.agent), reads: reads(drive), prepared,
    }));
    expect(result).toMatchObject({ status: "refused", reason: "policy" });
    expect(w.policy.requests).toHaveLength(2);
    expect(new Set([parent.traceId, ...w.policy.requests.map(r => r.context.traceId)]).size).toBe(3);
    expect(w.counts).toEqual({ directory: 0, exchanges: 1, product: 1 });
    expect(w.seen.map(r => r.method)).toEqual(["tools/list"]);
  } finally { w.sqlite.close(); }
}, 30_000);

const list = ["admetos.read-list/v1 person", "drive_list_files drive:read", "drive_search_files drive:read", ""].join("\n");
const exact = JSON.stringify({ drive_list_files: {}, drive_search_files: { query: "fixture" } });
const key = (w: World, limit?: number, inputs?: string) => issueFixedReads("acme", list,
  async (path, fields) => (await w.submit(path, fields)).text(), limit, inputs);

it("keeps exact inputs and single-use tickets across two contenders for the same limited key", async () => {
  const w = await world(false, true);
  try {
    const token = await key(w, 3, exact);
    const requests: McpGroupGrantsRequest[] = [];
    const send: typeof fetch = (input, init) => {
      const group = exchange(init);
      if (group) requests.push(group);
      return w.accountsFetch(input, init);
    };
    const a = client(w, send), b = client(w, send, true, false);
    const prepared = await a.prepareReads({ ...auth(token), names: drive });
    expect(prepared.complete).toBe(true);
    const attempt = (sdk: typeof a, items = reads(drive)) => sdk.readGroup({ ...auth(token), prepared, reads: items });
    const wrong = reads(drive);
    wrong[1]!.arguments = { query: "other" };
    expect(await attempt(a, wrong)).toMatchObject({ status: "refused", reason: "confirmation" });
    expect(requests).toHaveLength(0);
    expect(w.policy.requests).toHaveLength(0);
    reset(w);
    const replies = await Promise.all([attempt(a), attempt(b)]);
    const states = replies.map(r => r.status === "returned" ? r.outcomes.map(o => o.state) : []);
    expect(states).toContainEqual(["success", "success"]);
    expect(states).toContainEqual(["success", "unconfirmed"]);
    // Once exhausted, even redemption of the original key is refused.
    await expect(attempt(a)).rejects.toThrow(/HTTP 401/);
    expect(requests).toHaveLength(2);
    expect(JSON.stringify(requests)).not.toMatch(/fixture|query|amk_|access_token|arguments/);
    expect(requests.every(group => group.calls.every(row => !!row.permit.fixedInput))).toBe(true);
    const calls = w.seen.filter(r => r.method === "tools/call");
    expect(calls).toHaveLength(3);
    expect(calls.every(r => r.permit.purpose === "call" && r.permit.fixedInput?.app === "drive" &&
      r.permit.singleUse && r.scope === "drive:read")).toBe(true);
    const ledger = w.sqlite.prepare(`select json_extract(detail,'$.readGrantNumber') as n, json_extract(detail,'$.tool') tool
      from auditLog where action='token.exchanged' and json_extract(detail,'$.readGrantLimit')=3 order by seq`).all();
    expect(ledger).toEqual([{ n: 1, tool: "list_files" }, { n: 2, tool: "search_files" }, { n: 3, tool: "list_files" }]);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each([false, true])("keeps both reservations after a lost grouped response with no retry, per-tool %s", async perTool => {
  const w = await world(false, true);
  try {
    const token = perTool ? await issueFixedReads("acme", list,
      async (path, fields) => (await w.submit(path, fields)).text(), undefined, exact, true) : await key(w, 2, exact);
    let attempts = 0;
    const captured: boolean[][] = [];
    const api = client(w, async (input, init) => {
      const response = await w.accountsFetch(input, init);
      if (!exchange(init)) return response;
      attempts++;
      const packet = decode((await response.json() as Body).access_token);
      captured.push(packet.entries.map(Boolean));
      throw Error("connection lost");
    });
    const prepared = await api.prepareReads({ ...auth(token), names: drive });
    expect(prepared.complete).toBe(true);
    reset(w);
    const read = () => api.readGroup({ ...auth(token), prepared, reads: reads(drive) });
    expect(await read()).toMatchObject({ status: "returned", complete: false,
      outcomes: drive.map(name => ({ name, state: "unconfirmed" })) });
    expect(w.sqlite.prepare(`select json_extract(detail,'$.readGrantNumber') as n
      from auditLog where action='token.exchanged' and json_extract(detail,'$.readGrantLimit')=2 order by seq`)
      .all()).toEqual([{ n: 1 }, { n: 2 }]);
    await expect(read()).rejects.toThrow(/HTTP 401/);
    expect(attempts).toBe(1);
    expect(captured).toEqual([[true, true]]);
    expect(w.seen.map(row => row.method)).toEqual(["tools/list"]);
    expect(w.policy.requests).toHaveLength(2);
  } finally { w.sqlite.close(); }
}, 30_000);

it("selects separate issuance before any group exchange for mixed transport", async () => {
  const w = await world(false, true);
  try {
    const { renewed, raw, state } = await w.onboard();
    try {
      const names = ["notes_get_note", "drive_list_files"];
      let groups = 0;
      const api = client(w, (input, init) => {
        if (exchange(init)) groups++;
        return w.accountsFetch(input, init);
      });
      const prepared = await api.prepareReads({ ...auth(renewed), names });
      expect(prepared.complete).toBe(true);
      reset(w);
      const result = await api.readGroup({ ...auth(renewed), prepared,
        reads: [{ name: names[0]!, arguments: { id: "one" } }, { name: names[1]! }] });
      expect(result).toMatchObject({ status: "returned", complete: true,
        outcomes: names.map(name => ({ name, state: "success" })) });
      // This counter covers private service fetches only. Check the
      // independent public fixture through its actual action and reply.
      expect(w.counts).toEqual({ directory: 1, exchanges: 3, product: 2 });
      expect(state.reads).toBe(1);
      expect(result).toMatchObject({ outcomes: [
        { structuredContent: { id: "one", title: state.title } }, { state: "success" },
      ] });
      expect(groups).toBe(0);
    } finally { raw.close(); }
  } finally { w.sqlite.close(); }
}, 30_000);

it("binds sender proofs on the gateway, separates same-product calls and rechecks current OAuth consent", async () => {
  const w = await world(false, true);
  try {
    const proofs = await createGatewayProofs({ issuer: ISSUER, url });
    const host = await oauthHost({ async send(_, address, init) { return w.publicIssuer(address, init); } },
      w.acme.owner.browser, "acme", proofs);
    const seen = new Set<string>();
    let groups = 0;
    const server = w.fresh(true, "off", async (input, init) => {
      expect(new Headers(init?.headers).has("dpop")).toBe(false);
      if (exchange(init)) groups++;
      return w.accountsFetch(input, init);
    }, true, { reserve({ key }) {
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    } }, true);
    const api = createGatewayClient({ url, client: { name: "proofs", version: "1" }, proofs,
      fetch: async (input, init) => server.fetch(new Request(input, init)) });
    const prepared = await api.prepareReads({ ...auth(host.current), names: drive });
    expect(prepared.complete).toBe(true);
    reset(w);
    const attempt = (token: string) => api.readGroup({ ...auth(token), reads: reads(drive), prepared });
    expect(await attempt(host.current)).toMatchObject({ status: "returned", complete: true });
    expect(w.counts).toEqual({ directory: 0, exchanges: 2, product: 3 });
    expect(w.seen.filter(r => r.method === "tools/call").map(r => r.permit)).toEqual(expect.arrayContaining([
      expect.objectContaining({ tool: "list_files", effect: "read" }),
      expect.objectContaining({ tool: "search_files", effect: "read" }),
    ]));
    for (const token of host.previous) expect((await attempt(token)).complete).toBe(false);
    expect(w.counts.product).toBe(3);
    expect(groups).toBe(1);
    expect(seen.size).toBe(2 + host.previous.length);
  } finally { w.sqlite.close(); }
}, 30_000);

it("consumes no action grant if any policy stops and withdraws just the revoked installation after admission", async () => {
  const w = await world(false, true);
  try {
    let grants = 0;
    const sdk = client(w, async (input, init) => {
      const request = exchange(init);
      if (!request) return w.accountsFetch(input, init);
      grants++;
      w.sqlite.prepare("update appInstallation set status='removed' where organizationId=? and appId='cards'").run(w.acme.id);
      const reply = await w.accountsFetch(input, init);
      const envelope = decode((await reply.clone().json() as { access_token: string }).access_token);
      expect(envelope.entries.map(e => !!e)).toEqual([true, false, true]);
      return reply;
    });
    const prepared = await sdk.prepareReads({ ...auth(w.agent), names: three });
    const attempt = () => sdk.readGroup({ ...auth(w.agent), reads: reads(three), prepared });
    const decide = w.policy.decide;
    w.policy.decide = async (...args) => {
      if (args[0].action.app === "cards") throw Error("Policy unavailable");
      return decide(...args);
    };
    reset(w);
    expect(await attempt()).toMatchObject({ status: "refused", reason: "policy" });
    expect(grants).toBe(0);
    expect(w.counts).toEqual({ directory: 0, exchanges: 1, product: 3 });
    w.policy.decide = decide;
    reset(w);
    expect(await attempt()).toMatchObject({ status: "returned", complete: false,
      outcomes: [{ state: "success" }, { state: "unconfirmed" }, { state: "success" }] });
    expect(grants).toBe(1);
    expect(w.counts).toEqual({ directory: 0, exchanges: 2, product: 5 });
    expect(w.seen.filter(c => c.method === "tools/call").map(c => c.app).sort()).toEqual(["connections", "drive"]);
    const entries = w.sqlite.prepare(`select target, outcome from auditLog
      where action in ('token.exchanged','token.exchange_refused') and json_extract(detail,'$.purpose')='call' order by seq`).all();
    expect(entries).toEqual([{ target: "drive", outcome: "success" }, { target: "cards", outcome: "failure" },
      { target: "connections", outcome: "success" }]);
  } finally { w.sqlite.close(); }
}, 30_000);

it("requires a private authenticated canonical read group and no route to another effect", async () => {
  const w = await world(false, true);
  try {
    let captured: RequestInit | undefined;
    const api = client(w, (input, init) => {
      if (exchange(init)) captured = init;
      return w.accountsFetch(input, init);
    });
    const prepared = await api.prepareReads({ ...auth(w.agent), names: drive });
    expect((await api.readGroup({ ...auth(w.agent), prepared, reads: reads(drive) })).complete).toBe(true);
    if (!captured) throw Error("Missing request");
    const init = captured;
    const address = ISSUER + "/oauth2/token";
    const request = exchange(init)!;
    const run = async (fields: Record<string, string> = {}, send = w.accountsFetch, headers = init.headers) => {
      const body = new URLSearchParams(String(init.body));
      for (const [k, v] of Object.entries(fields)) body.set(k, v);
      return send(address, { ...init, headers, body: body.toString() });
    };
    const refused = async (...args: Parameters<typeof run>) => {
      const response = await run(...args);
      expect(response.status).toBeGreaterThanOrEqual(400);
      const error = await response.json() as Record<string, unknown>;
      expect(error.access_token).toBeUndefined();
      expect(error.error).toBeTruthy();
    };
    await refused({}, w.publicIssuer);
    const headers = new Headers(init.headers);
    headers.delete("authorization");
    await refused({}, w.accountsFetch, headers);
    for (const field of ["resource", "scope", "audience", "actor_token", "subject_token_type", "requested_token_type"]) {
      await refused({ [field]: "unexpected" });
    }
    const { calls: [a, b] } = request;
    if (!a || !b) throw Error();
    for (const change of [
      { org: { ...request.org, id: "other" } }, { org: { ...request.org, slug: "other" } },
      { accessVersion: 2 }, { v: 2 }, { nonce: "missing" }, { extra: true }, { calls: [a] },
      { calls: [a, b, a, b] }, { calls: [a, a] },
      { calls: [a, { ...b, permit: { ...b.permit, request: a.permit.request } }] },
      { calls: [a, { ...b, permit: { ...b.permit, tool: a.permit.tool } }] },
      ...[{ purpose: "status" }, { purpose: "list" }, { effect: "write" }, { effect: "external" },
        { effect: "destructive" }, { singleUse: true }, { onlyReads: ["get"] }, { definition: b.permit.request },
        { approval: {} }, { arguments: {} }].map(extra => ({
        calls: [a, { ...b, permit: { ...b.permit, ...extra } }],
      })),
    ]) await refused({ admetos_mcp: canonicalJson({ ...request, ...change }) });
    await refused({ admetos_mcp: canonicalJson(request).replace("{", '{"v":1,') });
    await refused({ admetos_mcp: " ".repeat(4096) + canonicalJson(request) });
    for (const patch of [{ destination: a.permit.request }, { authority: b.permit.request },
      { tool: "create_folder" }, { tool: "unknown" }]) {
      const reply = await run({ admetos_mcp: canonicalJson({
        ...request, nonce: crypto.randomUUID(), calls: [a, { ...b, permit: { ...b.permit, ...patch } }],
      }) });
      expect(reply.status).toBe(200);
      const envelope = decode((await reply.json() as { access_token: string }).access_token);
      expect(envelope.entries.map(Boolean)).toEqual([true, false]);
    }
    expect(w.seen.filter(c => c.method === "tools/call")).toHaveLength(2);
  } finally { w.sqlite.close(); }
}, 30_000);

type Body = { access_token: string; issued_token_type: string; token_type: string; expires_in: number; expires_at: number };
it("rejects mixed or malformed replies before the first action without another issuance path", async () => {
  const w = await world(false, true);
  try {
    let last: Body | undefined;
    const verify = client(w, async (input, init) => {
      const res = await w.accountsFetch(input, init);
      if (exchange(init)) last = await res.clone().json() as Body;
      return res;
    });
    const prepared = await verify.prepareReads({ ...auth(w.agent), names: drive });
    const run = (api: typeof verify) => api.readGroup({ ...auth(w.agent), reads: reads(drive), prepared });
    expect((await run(verify)).complete).toBe(true);
    const old = decode(last!.access_token);
    const changes: Record<string, (envelope: McpGroupGrantsEnvelope) => void> = {
      correlation: e => { e.request = old.request; },
      subject: e => { e.org.id = "other"; },
      workspace: e => { e.org.slug = "other"; },
      fewer: e => { e.entries.pop(); },
      more: e => { e.entries.push(null); },
      duplicate: e => { e.entries[1] = e.entries[0]!; },
      order: e => { e.entries.reverse(); },
      stale: e => { e.entries[1] = old.entries[1]!; },
      invalid: e => { e.entries[1]!.access_token = "invalid"; },
      scope: e => { e.entries[1]!.scope += " drive:write"; },
      accessVersion: e => { Object.assign(e, { accessVersion: 2 }); },
      extension: e => { Object.assign(e, { untrusted: true }); },
    };
    const faults: Record<string, (body: Body) => Response> = {
      ...Object.fromEntries(Object.entries(changes).map(([key, change]) => [key, (body: Body) => {
        const row = decode(body.access_token);
        change(row);
        const header = { ...row, entries: row.entries.map(e => e?.scope ?? null) };
        const wire = [base64url.encode(canonicalJson(header)), ...row.entries.map(e => e?.access_token ?? "")].join("~");
        return Response.json({ ...body, access_token: wire });
      }])),
      version: body => Response.json({ ...body, issued_token_type: "unexpected" }),
      bearer: body => Response.json({ ...body, token_type: "Bearer" }),
      scopeOverride: body => Response.json({ ...body, scope: "openid" }),
      extraCredential: body => Response.json({ ...body, refresh_token: "unrequested" }),
      extraField: body => Response.json({ ...body, unknown: true }),
      ambiguous: body => Response.json({ ...body, access_token: body.access_token + "=" }),
      expiry: body => Response.json({ ...body, expires_in: body.expires_in - 1 }),
      timestamp: body => Response.json({ ...body, expires_at: body.expires_at - 1 }),
      empty: () => Response.json({}),
      oversized: () => new Response(" ".repeat(90_000), { headers: { "content-type": "application/json" } }),
      redirect: () => new Response(null, { status: 307, headers: { location: ISSUER + "/mcp/apps" } }),
      outage: () => Response.json({ error: "temporarily_unavailable" }, { status: 503 }),
      loss: () => { throw Error("incomplete reply"); },
    };
    for (const [fault, apply] of Object.entries(faults)) {
      let groups = 0;
      let delivered = 0;
      reset(w);
      const api = client(w, async (input, init) => {
        const response = await w.accountsFetch(input, init);
        if (!exchange(init)) return response;
        groups++;
        const altered = apply(await response.json() as Body);
        delivered++;
        return altered;
      });
      const result = await run(api);
      expect(result, fault).toMatchObject({ status: "returned", complete: false,
        outcomes: drive.map(name => ({ name, state: "unconfirmed" })) });
      expect(groups, fault).toBe(1);
      expect(delivered, fault).toBe(fault === "loss" ? 0 : 1);
      expect(w.counts, fault).toEqual({ exchanges: 2, directory: 0, product: 1 });
      expect(w.seen.map(row => row.method), fault).toEqual(["tools/list"]);
      expect(JSON.stringify(result)).not.toMatch(/access_token|fixture|eyJ/);
    }
  } finally { w.sqlite.close(); }
}, 60_000);

if (process.env.MCP_GROUP_GRANT_COST === "1") it("counts issuer statements and bytes per approved group", async () => {
  const w = await world(false, true);
  const sql = vi.spyOn(w.sqlite, "prepare");
  try {
    const fixedList = ["admetos.read-list/v1 person", "candor_evidence_list drive:app", "collab_recent_notifications collab:inbox",
      "drive_list_files drive:read", "drive_search_files drive:read", ""].join("\n");
    const mint = (limit?: number) => issueFixedReads("acme", fixedList, async (p, f) => (await w.submit(p, f)).text(), limit);
    const pair = [drive[0]!, "candor_evidence_list"];
    const actors = { fixed: await mint(), agent: w.agent, capped: await mint(150) };
    for (const [kind, token] of Object.entries(actors)) {
      for (const [task, names] of Object.entries({ local: drive, pair, triple: [...pair, "collab_recent_notifications"] })) {
        const prepared = await client(w).prepareReads({ ...auth(token), names });
        expect(prepared.complete).toBe(true);
        async function sample(fast: boolean) {
          let requests = 0, sent = 0, received = 0, encodingSaved = 0;
          const api = client(w, async (input, init) => {
            const payload = String(init?.body ?? "");
            const params = new URLSearchParams(payload);
            const effect = params.get("grant_type") !== MCP_ACCESS_KEY_GRANT &&
              (params.get("requested_token_type") === MCP_GROUP_GRANTS_TYPE ||
                JSON.parse(params.get("admetos_mcp") ?? "{}").purpose === "call");
            const response = await w.accountsFetch(input, init);
            if (!effect) return response;
            requests++;
            sent += new TextEncoder().encode(payload).length;
            const bytes = await response.arrayBuffer();
            received += bytes.byteLength;
            if (fast) {
              const { access_token } = JSON.parse(new TextDecoder().decode(bytes)) as Body;
              encodingSaved += base64url.encode(canonicalJson(decode(access_token))).length - access_token.length;
            }
            return new Response(bytes, response);
          }, fast);
          const run = () => api.readGroup({ ...auth(token), prepared, reads: reads(names) });
          expect((await run()).complete).toBe(true);
          sql.mockClear();
          requests = sent = received = encodingSaved = 0;
          const result = await run();
          const statements = sql.mock.calls.length;
          expect(result.complete).toBe(true);
          return { requests, sent, received, statements, encodingSaved };
        }
        const separate = await sample(false);
        const combined = await sample(true);
        expect([separate.requests, combined.requests]).toEqual([names.length, 1]);
        expect(combined.statements).toBeLessThan(separate.statements);
        expect(combined.encodingSaved).toBeGreaterThan(0);
        expect(combined.sent + combined.received).toBeLessThan(separate.sent + separate.received);
        console.log("MCP_GROUP_GRANT_COST " + JSON.stringify({ kind, task, separate, combined }));
      }
    }
  } finally {
    sql.mockRestore();
    w.sqlite.close();
  }
}, 45_000);

it.each([true, false])("issues only the remaining per-tool key tickets, grouped exchange %s", async grouped => {
  const w = await world(false, true);
  try {
    const token = await issueFixedReads("acme", list, async (path, fields) => (await w.submit(path, fields)).text(),
      undefined, exact, true);
    const a = client(w, w.accountsFetch, false), b = client(w, w.accountsFetch, grouped);
    const discovery = await a.request({ ...auth(token), id: 1, method: "server/discover" });
    expect(discovery.result).toMatchObject({ instructions: expect.stringContaining("One ticket per selected tool on this key") });
    const checked = await a.prepareReadList({ ...auth(token), list, principal: "person" });
    expect(checked.complete).toBe(true);
    const prepared = selectPreparedReads(checked, drive);
    const first = [drive[0]!];
    const start = await b.checkReadBudget({ ...auth(token), names: drive });
    expect(start).toMatchObject({ fits: true, prepared, budget: { mode: "per_tool", spent: [] } });
    const earlier = await a.readPrepared({ ...auth(token), prepared: selectPreparedReads(checked, first), reads: reads(first) });
    expect(earlier.complete).toBe(true);
    const later = await b.checkReadBudget({ ...auth(token), names: [...drive].reverse() });
    expect(later).toMatchObject({ complete: true, fits: false, budget: { mode: "per_tool", spent: first } });
    expect(later.prepared).toBeUndefined();
    expect(await a.checkReadBudget({ ...auth(token), names: [drive[1]!] })).toMatchObject({
      fits: true, budget: { mode: "per_tool", spent: [] },
    });
    const remaining = await b.readGroup({ ...auth(token), prepared, reads: reads(drive) });
    expect(remaining).toMatchObject({
      complete: false, status: "returned",
      outcomes: [{ name: drive[0], state: "unconfirmed" }, { name: drive[1], state: "success" }],
    });
    expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(2);
    const debits = w.sqlite.prepare(`select json_extract(detail,'$.readGrantNumber') as n,
      json_extract(detail,'$.readGrantSlot') as ticket, json_extract(detail,'$.tool') as tool
      from auditLog where action='token.exchanged' and json_extract(detail,'$.oncePerTool')=1 order by seq`).all();
    expect(debits).toEqual([{ n: 1, ticket: 1, tool: "list_files" }, { n: 2, ticket: 2, tool: "search_files" }]);
    await expect(a.prepareReads({ ...auth(token), names: drive })).rejects.toThrow(/HTTP 401/);
    await expect(b.checkReadBudget({ ...auth(token), names: drive })).rejects.toThrow(/HTTP 401/);
  } finally { w.sqlite.close(); }
}, 30_000);

it("rolls back the entire per-tool group if the second counter or its audit cannot commit", async () => {
  const w = await world(false, true);
  try {
    const token = await issueFixedReads("acme", list, async (path, fields) => (await w.submit(path, fields)).text(),
      undefined, exact, true);
    const statuses: number[] = [];
    const api = client(w, async (input, init) => {
      const response = await w.accountsFetch(input, init);
      if (exchange(init)) statuses.push(response.status);
      return response;
    });
    const prepared = await api.prepareReads({ ...auth(token), names: drive });
    expect(prepared.complete).toBe(true);
    reset(w);
    const attempt = () => api.readGroup({ ...auth(token), prepared, reads: reads(drive) });
    for (const trigger of [
      "before update of readGrantMask on mcpAccessKey when new.readGrantsUsed=2",
      "before insert on auditLog when new.action='token.exchanged' and json_extract(new.detail,'$.readGrantSlot')=2",
    ]) {
      w.sqlite.exec("create temp trigger suppress " + trigger + " begin select raise(ignore); end");
      const result = await attempt();
      expect(result).toMatchObject({ complete: false, outcomes: drive.map(name => ({ name, state: "unconfirmed" })) });
      // The request digest is public to the submitting caller. The
      // private per-input commitments must stay inside the authority.
      const text = JSON.stringify(result);
      const stored = w.sqlite.prepare(`select boundary from mcpBoundary where json_extract(boundary,'$.oncePerTool')=1`)
        .get() as { boundary: string };
      const proof = JSON.parse(stored.boundary).fixedReadInputs;
      for (const value of [proof.nonce, ...proof.hashes]) expect(text).not.toContain(value);
      expect(text).not.toMatch(/amk_|sqlite|mcpAccessKey|fixture/);
      w.sqlite.exec("drop trigger suppress");
      expect(w.sqlite.prepare("select readGrantMask as mask, readGrantsUsed as n from mcpAccessKey where readGrantMask is not null").all())
        .toEqual([{ mask: 0, n: 0 }]);
      expect(w.sqlite.prepare(`select id from auditLog where json_extract(detail,'$.readGrantSlot') is not null`).all()).toEqual([]);
      expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(0);
    }
    expect((await attempt()).complete).toBe(true);
    expect(statuses).toEqual([503, 503, 200]);
    expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(2);
  } finally { w.sqlite.close(); }
}, 30_000);

it.each([[true, true], [true, false], [false, true], [false, false]] as const)(
  "shares approved tickets across OAuth tokens, grouped exchange %s, DPoP %s", async (grouped, bound) => {
  const w = await world(false, true);
  try {
    const proofs = bound ? await createGatewayProofs({ issuer: ISSUER, url }) : undefined;
    const host = await oauthHost({ async send(_, address, init) { return w.publicIssuer(address, init); } },
      w.acme.owner.browser, "acme", proofs, list, exact);
    const reservations = new Set<string>();
    const counts = { groups: 0 };
    const replica = () => {
      const server = w.fresh(true, "off", async (input, init) => {
        expect(new Headers(init?.headers).has("dpop")).toBe(false);
        if (exchange(init)) counts.groups++;
        return w.accountsFetch(input, init);
      }, true, { reserve({ key }) {
        if (reservations.has(key)) return false;
        reservations.add(key);
        return true;
      } }, grouped);
      return createGatewayClient({ url, proofs, client: { name: "consent", version: "1" },
        fetch: async (input, init) => server.fetch(new Request(input, init)) });
    };
    const a = replica(), b = replica();
    const intro = await a.request({ ...auth(host.current), id: 1, method: "server/discover" });
    expect(intro.result).toMatchObject({ instructions: expect.stringContaining("One ticket per selected tool for this OAuth consent") });
    const checked = await a.prepareReadList({ ...auth(host.current), list, principal: "person" });
    expect(checked.complete).toBe(true);
    const initial = [drive[0]!];
    const available = await b.prepareReads({ ...auth(host.original!), names: initial });
    expect(await a.checkReadBudget({ ...auth(host.current), names: initial })).toMatchObject({
      fits: true, prepared: available, budget: { mode: "per_tool", spent: [] },
    });
    const debit = () => w.sqlite.prepare("select slot from mcpOAuthTicketUse order by slot").pluck().all();
    expect(debit()).toEqual([]);
    reset(w);
    const attempts = await Promise.all([
      a.readPrepared({ ...auth(host.current), reads: reads(initial), prepared: selectPreparedReads(checked, initial) }),
      b.readPrepared({ ...auth(host.original!), reads: reads(initial), prepared: available }),
    ]);
    expect(attempts.filter(v => v.complete)).toHaveLength(1);
    expect(debit()).toEqual([0]);
    const partial = await b.checkReadBudget({ ...auth(host.current), names: [...drive].reverse() });
    expect(partial).toMatchObject({ complete: true, fits: false, budget: { mode: "per_tool", spent: initial } });
    expect(partial.prepared).toBeUndefined();
    expect(await a.checkReadBudget({ ...auth(host.original!), names: [drive[1]!] })).toMatchObject({
      fits: true, budget: { mode: "per_tool", spent: [] },
    });
    const request = (query: string) => b.readGroup({ ...auth(host.current), prepared: selectPreparedReads(checked, drive),
      reads: [{ name: drive[0]! }, { name: drive[1]!, arguments: { query } }] });
    expect((await request("unapproved")).complete).toBe(false);
    expect(debit()).toEqual([0]);
    expect(await request("fixture")).toMatchObject({
      complete: false, status: "returned",
      outcomes: [{ name: drive[0], state: "unconfirmed" }, { name: drive[1], state: "success" }],
    });
    expect(debit()).toEqual([0, 1]);
    expect(counts.groups).toBe(grouped ? 2 : 0);
    const actions = w.seen.filter(r => r.method === "tools/call");
    expect(actions).toHaveLength(2);
    for (const action of actions) expect(action.permit).toMatchObject({ singleUse: true, fixedInput: { app: "drive" } });
    expect((await request("fixture")).complete).toBe(false);
    expect(w.seen.filter(r => r.method === "tools/call")).toHaveLength(2);
  } finally { w.sqlite.close(); }
}, 30_000);

it("preserves OAuth ticket debits after losing the exchange response and never retries a group", async () => {
  const w = await world(false, true);
  try {
    const host = await oauthHost({ async send(_, address, init) { return w.publicIssuer(address, init); } },
      w.acme.owner.browser, "acme", undefined, list, exact);
    let attempts = 0;
    const api = client(w, async (input, init) => {
      const response = await w.accountsFetch(input, init);
      if (!exchange(init)) return response;
      attempts++;
      if (attempts !== 1) return response;
      await response.body?.cancel();
      throw Error("exchange response lost");
    });
    const prepared = await api.prepareReads({ ...auth(host.current), names: drive });
    expect(prepared.complete).toBe(true);
    reset(w);
    const read = (token: string) => api.readGroup({ ...auth(token), prepared, reads: reads(drive) });
    const still = () => w.sqlite.prepare(`select json_extract(detail,'$.readGrantSlot') as slot
      from auditLog where action='token.exchanged' and json_type(detail,'$.oauthReadReceipt')='text' order by slot`).all();
    expect(await read(host.current)).toMatchObject({ status: "returned", complete: false,
      outcomes: drive.map(name => ({ name, state: "unconfirmed" })) });
    expect(attempts).toBe(1);
    expect(still()).toEqual([{ slot: 1 }, { slot: 2 }]);
    const status = await api.checkReadBudget({ ...auth(host.original!), names: [...drive].reverse() });
    expect(status).toMatchObject({ fits: false, complete: true, budget: { mode: "per_tool", spent: [...drive].reverse() } });
    expect(status.prepared).toBeUndefined();
    expect(attempts).toBe(1);
    // A separate forced replay under the old token cannot recover either ticket.
    expect((await read(host.original!)).complete).toBe(false);
    expect(attempts).toBe(2);
    expect(still()).toEqual([{ slot: 1 }, { slot: 2 }]);
    expect(w.seen.filter(c => c.method === "tools/call")).toEqual([]);
  } finally { w.sqlite.close(); }
}, 30_000);
