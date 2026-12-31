import { spawnSync } from "node:child_process";
import { isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { createLocalJWKSet, decodeJwt, exportJWK, generateKeyPair, SignJWT, type JSONWebKeySet } from "jose";
import { expect, it } from "vitest";
import {
  CREDENTIAL_PREFIXES, MCP_AUDIENCE, MCP_ORIGIN, MCP_PILOT_READ_SCOPES, MCP_REVIEWED_ROUTES,
  MCP_STATELESS_VERSION, mcpCallDigest, mcpDigest, mcpFixedReadProof, nativeMcpName,
} from "@admetos/contracts";
import { stageMcpProduct, verifyMcpReadRedemptions } from "@admetos/conformance";
import { createGatewayClient } from "@admetos/sdk/mcp-client";
import { gatewayRequest } from "@admetos/accounts/src/mcp-gateway-binding.js";
import { admetosVerifier, mintAgentReadToken, mintAgentToken, verifyAgentToken } from "@admetos/sdk/auth";
import { MCP_READ_REDEMPTIONS_SQL, sqliteMcpReadRedemptions } from "@admetos/sdk/mcp";
import { ISSUER, manifest, org, register, setup } from "@admetos/accounts/test/helpers.js";
import { installFirstPartyApp } from "@admetos/accounts/src/clients.js";
import { httpAccounts } from "@admetos/mcp/src/accounts.js";
import { createGateway, gatewayTokenVerifier } from "@admetos/mcp/src/gateway.js";
import { memoryOperations } from "@admetos/mcp/src/operations.js";
import { memoryPolicy } from "@admetos/mcp/src/policy.js";
import { productRoutes } from "@admetos/mcp/src/routes.js";
import { oauthHost } from "../workerd/oauth.js";
import { pythonFixture } from "../../packages/conformance/test/python-fixture.js";
import { issueFixedReads } from "./mcp-fixed-read-fixture.js";

const python = process.env.MCP_PYTHON;
const host = fileURLToPath(new URL("../../integrations/mcp/python/tests/host.py", import.meta.url));
const agent = { id: "agt_python001", name: "Example" };
type Json = Record<string, unknown>;

// The subprocess is just the test transport. ASGI sees an ordinary HTTPS
// request. Only ephemeral, synthetic credentials cross the private pipe.
// Reuse an interpreter for the primary server, never an authorization
// result. The fixture builds a fresh product for each input line. Durable
// replay checks below always start an independent process.
type PythonReply = { status: number; body: string; headers: Record<string, string>; reads: number; lookups: number; joined: number };

function asgi(data: Json) {
  if (!isAbsolute(python!)) throw Error("Supply the absolute test interpreter");
  const proc = spawnSync(python!, ["-I", "-B", host], {
    // Include cold interpreter startup and whole batches (512 credentials
    // or a ledger replay). The ASGI request still has its own deadline.
    env: {}, encoding: "utf8", input: JSON.stringify(data), timeout: 15_000, maxBuffer: 5 * 1024 * 1024,
  });
  if (proc.status !== 0) {
    // Never print a child request, credential or traceback.
    const code = (proc.error as NodeJS.ErrnoException | undefined)?.code ?? proc.signal ?? proc.status;
    throw Error("Python fixture failed (" + code + ")");
  }
  return JSON.parse(proc.stdout);
}

it.skipIf(!python).each([undefined, "fixed-single-use"] as const)(
  "stages a Python ASGI product and executes signed person and agent reads (ticket minimum %s)", guarded => run(guarded), 90_000);

it.skipIf(!python)("binds a Python read to a current local actor and record revision",
  () => run("fixed-single-use", true), 120_000);

async function run(guarded?: "fixed-single-use", localBinding = false) {
  const { auth, mcp, listing, scopes, protocol, prefixes } = asgi({ guarded });
  expect(mcp.tools[0].readTicket).toBe(guarded);
  expect(mcp.tools[1].readTicket).toBeUndefined();
  // Keep the signed parameter form identical across runtimes. Unicode
  // keys include a pair whose ordering differs in UTF-16 and UTF-8.
  const vectors = [null, true, false, "旅行", "é", "e\u0301", "a\nb", 0, -0, 1e-7, 1e-6, -1.25,
    Number.MAX_SAFE_INTEGER, Number.MIN_SAFE_INTEGER, Math.PI, [null, { "😀": 1, "\ue000": 2 }]].flatMap(item =>
    [null, "receipt-1"].flatMap(receipt => [true, false].map(reverse => ({
      params: { name: "note.get", arguments: reverse ? { value: item, id: 1 } : { id: 1, value: item } }, receipt,
    }))));
  const reference = await Promise.all(vectors.map(v => mcpCallDigest(v.params, v.receipt)));
  expect(asgi({ vectors })).toEqual(reference);
  expect(scopes).toEqual(MCP_PILOT_READ_SCOPES);
  expect(protocol).toBe(MCP_STATELESS_VERSION);
  expect(prefixes).toEqual(CREDENTIAL_PREFIXES);
  const product = {
    ...manifest({ id: "notes", firstParty: true, scopes: auth.scopes, agentScopes: auth.agents.scopes }) as object, mcp,
  };
  const staged = await stageMcpProduct(product, {
    listing, transport: "service", registry: { format: "admetos.mcp-definitions/v2", products: [] },
  });
  if (!staged.ok) throw Error(JSON.stringify(staged.problems));
  expect(staged.report.approved).toBe(false);
  const env = await setup();
  const temp = mkdtempSync(join(tmpdir(), "admetos-py-redemption-"));
  const primary = join(temp, "product.sqlite");
  const db = new DatabaseSync(primary);
  const worker = pythonFixture<PythonReply>(python!, host);
  try {
    db.exec(MCP_READ_REDEMPTIONS_SQL);
    const acme = await org(env, "acme");
    const jwks = await (await env.app.request(ISSUER + "/.well-known/jwks.json")).json() as JSONWebKeySet;
    const client = await register(env, manifest({ id: "mcp", firstParty: true, scopes: ["openid"] }));
    const govern = await register(env, manifest({ id: "govern", firstParty: true,
      scopes: ["openid", "org:read", "agents:read", "agents:act"] }));
    await register(env, product);
    for (const appId of ["govern", "notes"]) {
      await installFirstPartyApp(env.auth, env.config, { org: "acme", appId }, { headers: env.operator });
    }
    const local: typeof fetch = (url, init) => Promise.resolve(env.app.request(String(url), init));
    const subjects = { person: acme.owner.id, agent: agent.id };
    const version = env.sqlite.prepare(
      'select version from "membershipVersion" where "organizationId"=? and "userId"=?',
    ).get(acme.id, acme.owner.id) as { version: number } | undefined;
    const projection = {
      membershipVersion: version?.version ?? null, revision: "rev-1",
      clients: { person: ["admetos-access-key"], agent: [govern.clientId] },
    };
    const fixture = { guarded, issuer: ISSUER, jwks, subjects, current: true, workspace: acme.id, primary,
      ...(localBinding && { localBinding: projection }) };
    let reads = 0, lookups = 0, denials = 0, fixedCalls = 0, joined = 0;
    const exposed: { bits: string; names: string[] }[] = [];
    const service = { async fetch(request: Request) {
      const data = {
        method: request.method, url: request.url, headers: Object.fromEntries(request.headers), body: await request.text(),
      };
      const response = await worker.request({ ...fixture, request: data });
      if (localBinding) {
        expect(response.joined).toBe(Number(request.headers.get("mcp-method") === "tools/call"));
        joined += response.joined;
      }
      expect(response.status).toBe(200);
      expect(response.headers["cache-control"]).toBe("no-store");
      const jwt = decodeJwt(data.headers.authorization!.slice(7));
      if ((jwt.admetos_mcp as Json).fixedInput) {
        if ("agent" in jwt) {
          expect(guarded).toBe("fixed-single-use");
          expect(jwt.app).toBe("govern");
          expect(jwt.admetos_agent_input).toBe("once");
          expect(jwt.admetos_agent_reads).toBeUndefined();
        } else if (jwt.admetos_oauth_ticket === true) {
          expect(guarded).toBe("fixed-single-use");
          expect(jwt.client_id).not.toBe("admetos-access-key");
          expect(jwt.admetos_agent_input).toBeUndefined();
          expect(jwt.mcpGrant).toBeUndefined();
        } else {
          expect(jwt.client_id).toBe("admetos-access-key");
          expect(jwt.admetos_agent_input).toBeUndefined();
        }
        expect((jwt.admetos_mcp as Json).singleUse).toBe(true);
        const ticket = await mcpDigest(["admetos.mcp-read-ticket/v1", ISSUER, "notes", jwt.jti]);
        expect(db.prepare("select ticket, expires_at from admetos_mcp_read_redemptions").all())
          .toContainEqual({ ticket, expires_at: jwt.exp });
        // Reopen the database in a fresh Python process. An unguarded
        // deployment may also have replicas with no store at all.
        for (const shared of guarded ? [primary] : [primary, undefined]) {
          const repeat = asgi({ ...fixture, request: data, primary: shared });
          expect(repeat.reads).toBe(0);
          expect(JSON.parse(repeat.body).result.isError).toBe(true);
        }
        expect((jwt.admetos_mcp as Json).fixedInput).toMatchObject({ app: "notes", v: 1 });
        fixedCalls++;
      }
      if (data.headers["mcp-method"] === "tools/list") {
        const view = jwt.admetos_mcp_selection as { bits: string };
        expect(view).toMatchObject({ v: 1, count: 2, catalog: expect.stringMatching(/^sha256:[a-f0-9]{64}$/) });
        if (guarded) expect(view).toMatchObject({
          catalog: await mcpDigest(["admetos.mcp-list/v2", "notes", [["note.get", guarded], ["owner_view", null]]]),
        });
        const names = JSON.parse(response.body).result.tools.map((t: { name: string }) => t.name);
        exposed.push({ bits: view.bits, names });
      } else expect(jwt.admetos_mcp_selection).toBeUndefined();
      if ((!denials || jwt.admetos_oauth_ticket === true) && data.headers["mcp-method"] === "tools/call") {
        const message = JSON.parse(data.body);
        for (const copy of [
          { ...data, body: JSON.stringify({ ...message, params: { ...message.params, arguments: { record: "other" } } }) },
          { ...data, headers: { ...data.headers, "admetos-receipt-id": "changed" } },
        ]) {
          const rejected = await worker.request({ ...fixture, request: copy });
          expect({ status: rejected.status, lookups: rejected.lookups, reads: rejected.reads })
            .toEqual({ status: 401, lookups: 0, reads: 0 });
          denials++;
        }
      }
      reads += response.reads;
      lookups += response.lookups;
      return new Response(response.body, { status: response.status, headers: response.headers });
    } };
    const routes = productRoutes(MCP_REVIEWED_ROUTES, { MCP_PRODUCT_NOTES: service }, staged.candidate);
    const bound: typeof fetch = async (url, init) => {
      const req = new Request(url, init);
      return gatewayRequest(req, ISSUER, async () => env.app.request(req));
    };
    const gateway = createGateway({
      origin: MCP_ORIGIN, issuer: ISSUER, verify: gatewayTokenVerifier({ issuer: ISSUER, jwks: createLocalJWKSet(jwks) }),
      accounts: httpAccounts({ issuer: ISSUER, clientId: client.clientId, clientSecret: client.clientSecret!,
        fetch: guarded ? bound : local, requireAccessVersion: true, privateSubjects: !!guarded, checkListing: routes.checkListing }),
      routes,
      metadataCache: "credential", enterprise: true, policy: memoryPolicy(), operations: memoryOperations(),
      resolve: async () => { throw Error("No public resolution in the cross-language test"); },
      fetch: async () => { throw Error("No network in the cross-language test"); }, log: () => {},
    });
    const machine = (await mintAgentToken({
      issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
      org: "acme", agent, resource: MCP_AUDIENCE, fetch: local,
    })).access_token;
    const form = new URLSearchParams({ name: "Read one note", org: "acme", days: "1", selection: "inherit", scope: "context:read" });
    const minted = await acme.owner.browser.fetch("/mcp-keys", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: form.toString(),
    });
    const html = await minted.text();
    const person = /value="(amk_[A-Za-z0-9]+)"/.exec(html)?.[1];
    const keyId = /target=key%3A([A-Za-z0-9_-]+)/.exec(html)?.[1];
    if (!person || !keyId) throw Error("Missing local key");
    async function rpc(token: string, method: string, params: Json) {
      const response = await gateway.fetch(new Request(MCP_ORIGIN + "/acme/all", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      }));
      expect(response.status).toBe(200);
      const msg = await response.json() as { result: { tools: { name: string }[]; isError?: boolean; structuredContent?: Json }; error?: unknown };
      expect(msg.error).toBeUndefined();
      return msg.result;
    }
    const name = nativeMcpName("notes", "note.get")!;
    const fixedKey = () => issueFixedReads("acme", "admetos.read-list/v1 person\nnotes_note.get context:read\n",
      async (path, fields) => (await acme.owner.browser.fetch(path, {
        method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" }, body: fields.toString(),
      })).text(), 1, JSON.stringify({ "notes_note.get": { record: "visible" } }));
    if (guarded) {
      for (const token of [person, machine]) {
        const names = (await rpc(token, "tools/list", {})).tools.map(t => t.name);
        expect(names).not.toContain(name);
        expect(names.includes("notes_owner_view")).toBe(token === person);
      }
      const record = "visible";
      const readList = "admetos.read-list/v1 agent\nnotes_note.get context:read\n";
      const readInputs = JSON.stringify({ "notes_note.get": { record } });
      const issue = (oncePerTool?: true) => mintAgentReadToken({
        issuer: ISSUER, clientId: govern.clientId, clientSecret: govern.clientSecret!,
        orgId: acme.id, agent, jwks: createLocalJWKSet(jwks), readList, readInputs, oncePerTool, fetch: local,
      });
      await expect(issue()).rejects.toThrow();
      const run = (await issue(true)).access_token;
      const api = createGatewayClient({ url: MCP_ORIGIN + "/acme", client: { name: "python", version: "1" },
        fetch: async (input, init) => gateway.fetch(new Request(input, init)) });
      async function exercise(token: string, kind: string, previous = token) {
        const auth = () => ({ token, signal: AbortSignal.timeout(30_000) });
        const prepared = await api.prepareReads({ ...auth(), names: ["notes_note.get"] });
        expect(prepared.complete).toBe(true);
        const submit = (record: string) => api.readPrepared({
          ...auth(), prepared, reads: [{ name: "notes_note.get", arguments: { record } }],
        });
        const before = reads;
        // Only Accounts knows the task commitments. Its refusal stays
        // generic. The other callers can reject before any exchange.
        const result = token === previous ? { structuredContent: { error: { code: -32602 } } } :
          { isError: true, content: [{ text: expect.stringContaining("Nothing was run.") }] };
        expect(await submit("other")).toMatchObject({ complete: false, outcomes: [{
          state: "tool_error", reply: { result },
        }] });
        expect(reads).toBe(before);
        expect(await submit(record)).toMatchObject({
          complete: true, outcomes: [{ state: "success", result: { structuredContent: { kind, title: "Sample · 旅行" } } }],
        });
        expect((await api.readPrepared({
          ...auth(), token: previous, prepared, reads: [{ name: "notes_note.get", arguments: { record } }],
        })).complete).toBe(false);
        expect(reads).toBe(before + 1);
      }
      await exercise(run, "agent");
      await exercise(await fixedKey(), "person");
      expect([fixedCalls, denials, reads]).toEqual([2, 2, 2]);
      expect(db.prepare("select ticket from admetos_mcp_read_redemptions").all()).toHaveLength(2);
      expect(exposed).toContainEqual({ bits: "AQ", names: ["note.get"] });
      expect(exposed).toContainEqual({ bits: "Ag", names: ["owner_view"] });
      if (!localBinding && process.env.MCP_EVIDENCE === "1") console.log("MCP_PYTHON_TICKETS " + JSON.stringify({
        guarded, protocol, reads, lookups, signedLists: exposed.length, bindingDenials: denials,
        credentials: ["agent", "person"], restarts: fixedCalls, weakHidden: 2, changed: 2, exhausted: 2,
      }));
      const oauth = await oauthHost({ send: async (_name, address, init) => local(address, init) },
        acme.owner.browser, "acme", undefined, readList.replace(" agent", " person"), readInputs, "context:read");
      expect(oauth.original).toBeTruthy();
      if (!oauth.clientId) throw Error("Missing test registration");
      projection.clients.person.push(oauth.clientId);
      await exercise(oauth.current, "person", oauth.original!);
      expect([fixedCalls, denials, reads]).toEqual([3, 4, 3]);
      const rows = db.prepare("select ticket from admetos_mcp_read_redemptions").all().length;
      expect(rows).toBe(3);
      if (localBinding) {
        // The link revision changes after authorization. The product
        // must withhold the read even with an otherwise valid receipt.
        projection.revision = "rev-2";
        const fixed = await fixedKey();
        const changed = await rpc(fixed, "tools/call", { name, arguments: { record } });
        expect(changed.isError).toBe(true);
        expect(JSON.stringify(changed)).not.toContain("Sample");
        expect([fixedCalls, reads, joined]).toEqual([4, 4, 4]);
        expect(db.prepare("select ticket from admetos_mcp_read_redemptions").all()).toHaveLength(4);
        if (process.env.MCP_EVIDENCE === "1") console.log("MCP_PYTHON_LOCAL " + JSON.stringify({
          products: 1, credentials: ["agent", "person", "oauth"], reads, withheld: 1, lookups,
          signedLists: exposed.length, bindingDenials: denials, restarts: fixedCalls,
        }));
        return;
      }
      if (process.env.MCP_EVIDENCE === "1") console.log("MCP_PYTHON_CONSENT " + JSON.stringify({
        guarded, reads, lookups, signedLists: exposed.length, bindingDenials: denials, restarts: fixedCalls, rows,
      }));
      return;
    }
    const read = (token: string, record: string) =>
      rpc(token, "tools/call", { name, arguments: { record, hint: 0.00125 } });
    for (const [token, kind] of [[person, "person"], [machine, "agent"]] as const) {
      const names = (await rpc(token, "tools/list", {})).tools.map(t => t.name);
      expect(names).toContain(name);
      expect(names.includes("notes_owner_view")).toBe(kind === "person");
      const result = await read(token, "visible");
      expect(result.isError).not.toBe(true);
      expect(JSON.stringify(result)).toContain("Sample · 旅行");
      expect(JSON.stringify(result)).toContain(kind);
      expect((await read(token, "denied")).isError).toBe(true);
    }
    // Both declarations use context:read. Restrict the same live owner
    // key further, without changing roles, scope or agent eligibility.
    const target = "key:" + keyId;
    const path = "/mcp-permissions?org=acme&target=" + encodeURIComponent(target);
    const page = await (await acme.owner.browser.fetch(path)).text();
    const binding = /name="binding\.notes" value="(sha256:[a-f0-9]{64})"/.exec(page)?.[1];
    if (!binding) throw Error("Missing permission binding");
    const saved = await acme.owner.browser.fetch("/mcp-permissions", {
      method: "POST", headers: { origin: ISSUER, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ org: "acme", target, preset: "custom", revision: "0",
        "binding.notes": binding, tool: "notes_note.get", scope: "notes/context:read" }).toString(),
    });
    expect(saved.status).toBe(200);
    const revised = (await rpc(person, "tools/list", {})).tools.map(t => t.name);
    expect(revised).toContain(name);
    expect(revised).not.toContain("notes_owner_view");
    // Inspect the product reply before gateway filtering.
    expect(exposed).toEqual([
      { bits: "Aw", names: ["note.get", "owner_view"] },
      { bits: "AQ", names: ["note.get"] },
      { bits: "AQ", names: ["note.get"] },
    ]);
    fixture.current = false;
    expect((await read(person, "visible")).isError).toBe(true);
    expect(reads).toBe(2);
    expect(denials).toBe(2);
    expect(lookups).toBeGreaterThanOrEqual(7);
    fixture.current = true;
    const fixed = await fixedKey();
    const precise = await rpc(fixed, "tools/call", { name, arguments: { record: "visible" } });
    expect(precise.isError).not.toBe(true);
    expect(JSON.stringify(precise)).toContain("Sample · 旅行");
    expect([reads, fixedCalls]).toEqual([3, 1]);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_PYTHON " + JSON.stringify({
      reads, fixedCalls, lookups, signedLists: exposed.length, vectors: vectors.length, bindingDenials: denials, recordDenials: 2, revocations: 1, protocol, approved: false,
    }));
  } finally {
    try { await worker.close(); } finally {
      db.close();
      rmSync(temp, { recursive: true, force: true });
      env.sqlite.close();
    }
  }
}

// Both runtimes verify the same ephemeral ES256 credentials and complete
// request. Only the ordered decision digest leaves this process in evidence.
it.skipIf(!python).each([false, true])("agrees on signed credentials, arguments and receipt, OAuth task %s", async consent => {
  const { publicKey, privateKey } = await generateKeyPair("ES256");
  const keys = { keys: [{ ...await exportJWK(publicKey), kid: "test", alg: "ES256", use: "sig" }] };
  const verifier = { issuer: ISSUER, audience: "notes", jwks: createLocalJWKSet(keys) };
  const person = admetosVerifier(verifier);
  const url = "https://notes.example.com/mcp";
  const authority = await mcpDigest("fixture"), destination = await mcpDigest(url);
  const name = "note.get", receipt = "receipt-1";
  const fixedInput = await mcpFixedReadProof("ab7adb95-14c3-416b-ad17-b19cb5879548", "notes", name, { record: "visible" });
  const forms = await Promise.all(["visible", "changed"].map(async record => {
    const params = { name, arguments: { record }, _meta: {
      "io.modelcontextprotocol/protocolVersion": MCP_STATELESS_VERSION,
      "io.modelcontextprotocol/clientCapabilities": {},
      "io.modelcontextprotocol/clientInfo": { name: "admetos-mcp-gateway", version: "1.0.0" },
    } };
    return { params, request: await mcpCallDigest(params, receipt) };
  }));
  const orgBase = { id: "org_test", slug: "test", name: "Test" };
  let observations = "";
  const markers = consent ? [true, false, 1, null, "yes"] : [undefined, true, "once", 1, null];
  for (const marker of markers) {
    const proofs = [];
    let batch = "";
    const iat = Math.floor(Date.now() / 1000);
    for (let mask = 0; mask < 512; mask++) {
      const bit = (n: number) => !!(mask & 2 ** n);
      const machine = bit(0), key = bit(1), govern = bit(2), fixed = bit(3), once = bit(4);
      const compact = bit(5), changed = bit(6), moved = bit(7), raw = bit(8);
      const { request, params } = forms[Number(changed)]!;
      const jwt = await new SignJWT({
        iss: ISSUER, aud: "urn:admetos:app:notes", exp: iat + 60, iat, scope: "context:read",
        sub: machine ? "agent:" + agent.id : "user_test", client_id: key ? "admetos-access-key" : "client",
        app: govern ? "govern" : consent ? undefined : "other", jti: compact ? "Z".repeat(32) : "test-nonce",
        org: { ...orgBase, role: machine ? "agent" : "member" }, ...(machine && { agent }),
        ...(consent
          ? { admetos_oauth_ticket: marker, ...(raw && { mcpGrant: "unexpected" }) }
          : { admetos_agent_input: marker, ...(raw && { admetos_agent_reads: {} }) }),
        admetos_mcp: { purpose: "call", v: 1, effect: "read", tool: name, authority, destination, request,
          ...(fixed && { fixedInput }), ...(once && { singleUse: true }) },
      }).setProtectedHeader({ typ: "at+jwt", kid: "test", alg: "ES256" }).sign(privateKey);
      const actual = moved ? "receipt-2" : receipt;
      proofs.push([jwt, params, actual]);
      const mcpRequest = new Request(url, { method: "POST", headers: {
        "content-type": "application/json", "mcp-method": "tools/call", "mcp-name": name,
        "mcp-protocol-version": MCP_STATELESS_VERSION, "admetos-receipt-id": actual,
      }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params }) });
      const result = machine ? verifyAgentToken(jwt, { ...verifier, mcpRequest }) :
        person.verifyAccessToken(jwt, [], mcpRequest);
      const accepts = await result.then(() => true, () => false);
      const allowed = !raw && !moved && (!once || compact) && (!fixed || !changed) && (
        consent ? (marker === true && !machine && !key && !govern && fixed && once) :
        marker === undefined ? (!fixed && !once || !machine && key) :
        (machine && !key && govern && fixed && marker === (once ? "once" : true))
      );
      if (allowed !== accepts) throw Error("Unexpected signed approval at " + (observations.length + mask));
      batch += accepts ? "1" : "0";
    }
    const found = asgi({ issuer: ISSUER, jwks: keys, proofs });
    expect(found).toBe(batch);
    observations += batch;
  }
  if (process.env.MCP_EVIDENCE === "1") console.log((consent ? "MCP_PYTHON_OAUTH " : "MCP_PYTHON_POLICY ") + JSON.stringify({
    cases: observations.length, allowed: observations.split("1").length - 1, digest: await mcpDigest(observations),
  }));
}, 120_000);

it.skipIf(!python)("denies every spent ticket across a rolling Node and Python deployment", async () => {
  const dir = mkdtempSync(join(tmpdir(), "admetos-shared-redemptions-"));
  const primary = join(dir, "shared.sqlite");
  const db = new DatabaseSync(primary);
  const handles: DatabaseSync[] = [];
  try {
    db.exec(MCP_READ_REDEMPTIONS_SQL);
    const records = () => db.prepare("select ticket, expires_at from admetos_mcp_read_redemptions")
      .all() as { ticket: string; expires_at: number }[];
    const open = () => {
      const handle = new DatabaseSync(primary);
      handles.push(handle);
      return sqliteMcpReadRedemptions(handle);
    };
    const report = await verifyMcpReadRedemptions({ open });
    expect(report).toEqual({
      format: "admetos.mcp-read-redemptions/v1", ok: true, approved: false, contenders: 32, unique: 34, repeats: 65,
    });
    const spent = records();
    expect(spent).toHaveLength(34);
    const result = asgi({ primary, spent });
    expect(result).toEqual({ report, denied: 34, schema: MCP_READ_REDEMPTIONS_SQL });
    const after = records().filter(row => !spent.some(old => old.ticket === row.ticket));
    expect(after).toHaveLength(34);
    const fresh = open();
    for (const row of after) expect(await fresh.redeem(row.ticket, row.expires_at)).toBe(false);
    // Expiry must not be what prevented any duplicate.
    expect(records()).toHaveLength(68);
    expect(records().every(row => row.expires_at * 1000 > Date.now())).toBe(true);
    if (process.env.MCP_EVIDENCE === "1") console.log("MCP_PYTHON_STORES " + JSON.stringify({
      report, pythonDenied: result.denied, nodeDenied: after.length, rows: records().length,
    }));
  } finally {
    for (const handle of handles) handle.close();
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
}, 30_000);
