// Run against one generated Job Desk after npm ci and npm test. Only the
// gateway is a fixture. Both the caller and product use installed packages.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const require = createRequire(join(root, "package.json"));
function installed(name) {
  const path = require.resolve(name);
  assert(path.startsWith(root + sep), "Run against a self-contained installation");
  return import(pathToFileURL(path));
}
const { CatalogSelection, IDEMPOTENCY_META, MCP_CATALOG_META, MCP_AUDIENCE, UNTRUSTED_OUTPUT_META,
  catalogPageDigest, federatedToolName, formatUrn } = await installed("@admetos/contracts");
const { mockIssuer, TEST_AGENT, TEST_ORG } = await installed("@admetos/conformance");
const { appAudience } = await installed("@admetos/sdk/auth");
const { groupReads } = await installed("@admetos/sdk/reads");
const grouped = process.argv[3] === "--grouped";
const { openAgentTurn, openModelTurn } = await installed("@admetos/sdk/agent");
const { mcp20260728 } = await installed("@admetos/sdk/mcp");
const { memoryStore } = await installed("@admetos/sdk/storage");
const { jobs } = await import(pathToFileURL(join(root, "dist/contract.js")));
const { access, createService } = await import(pathToFileURL(join(root, "dist/server.js")));
const appId = jobs.manifest.id, orgId = TEST_ORG.id, agentId = TEST_AGENT.id;
const tool = federatedToolName(appId, "status");
const urn = formatUrn(appId, "job", "report");
const issuer = await mockIssuer();
const issue = audience => issuer.agentToken({ scope: "context:read", audience });
const gatewayToken = await issue(MCP_AUDIENCE), productToken = await issue(appAudience(appId));
const tests = ["ordinary", "bound", "projected", "stopped", "wrong-record", "switched"];
const observations = [];
for (const mcp of [undefined, mcp20260728]) {
  for (const test of tests) observations.push(await exercise(mcp, test));
}
process.stdout.write(JSON.stringify({ version: 1, observations }, null, 2) + "\n");

async function exercise(mcp, test) {
  const store = memoryStore(), counters = { catalogs: 0, permits: 0, calls: 0, reads: 0, matches: 0 };
  const direct = test === "ordinary" || test === "bound";
  const dispatch = test !== "stopped" && test !== "switched";
  const operation = "read-" + (mcp ? "per-request-" : "handshake-") + test;
  const key = test === "ordinary" ? undefined : operation;
  const expected = { state: "running", urn, version: 14 };
  const { installationId } = store.transaction(tx => {
    const grant = access.install(tx, { orgId, accountsId: "ins_example1", scopes: jobs.manifest.auth.scopes, expectedRevision: 0 });
    assert(access.admitAgent(tx, orgId, agentId));
    return grant;
  });
  const endpoint = createService({
    ...(grouped ? { grouping: { groupReads, capacity: 8, waitMs: 0 } } : {}),
    mcp, store, issuer: issuer.issuer, jwks: issuer.jwks, lookup: () => null, erase() {},
    permit: (_tx, { principal, action }) => principal.kind === "agent" && principal.id === agentId &&
      principal.org.id === orgId && (!action || action.target === urn),
    read(_tx, row) {
      assert.deepEqual(row, { orgId, urn, installationId });
      counters.reads++;
      return { ...row, ...expected, log: "only on the server" };
    },
  });

  // Translate exactly one catalog description and one product tool in memory.
  // No live tokens, network, authority change, workflow or resident store.
  async function transport(_url, init) {
    assert(new Headers(init.headers).get("authorization") === "Bearer " + gatewayToken);
    const rpc = JSON.parse(init.body);
    if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
    const catalog = rpc.method === "tools/call" && rpc.params.name === "admetos_describe";
    const call = rpc.method === "tools/call" && !catalog;
    let selection;
    if (catalog) {
      counters.catalogs++;
      selection = CatalogSelection.parse(rpc.params._meta[MCP_CATALOG_META]);
      assert.deepEqual(selection, { catalogVersion: 1, appId, names: ["status"] });
      assert.equal(rpc.params.arguments.name, tool);
      rpc.method = "tools/list";
      rpc.params = {};
    } else if (call) {
      counters.calls++;
      assert.equal(rpc.params.name, tool);
      assert.equal(rpc.params._meta?.[IDEMPOTENCY_META], key);
      assert.deepEqual(rpc.params.arguments, { urn });
      rpc.params.name = "status";
    } else assert.equal(rpc.method, mcp ? "server/discover" : "initialize");
    const downstream = mcp?.outbound(rpc.method, { name: "offline", version: "1" }, rpc.params);
    if (downstream) rpc.params = downstream.params;
    const response = await endpoint.fetch(new Request(jobs.manifest.mcp.url, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + productToken, ...downstream?.headers },
      body: JSON.stringify(rpc),
    }));
    assert.equal(response.status, 200);
    const reply = await response.json();
    assert(reply.result && !reply.result.isError);
    if (catalog) {
      const entries = reply.result.tools;
      assert.deepEqual(entries.map(item => item.name), ["status"]);
      const digest = await catalogPageDigest(appId, entries);
      const structuredContent = { ...entries[0], name: tool, app: appId };
      const page = {
        content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent,
        _meta: { [MCP_CATALOG_META]: { ...selection, digest } },
      };
      reply.result = mcp ? mcp.complete("tools/call", { name: "offline", version: "1" }, page) : page;
    } else if (call) {
      assert.deepEqual(reply.result.structuredContent, expected);
      if (test === "wrong-record") reply.result.structuredContent.urn = formatUrn(appId, "job", "different");
      const meta = reply.result._meta ??= {};
      meta[UNTRUSTED_OUTPUT_META] = { app: appId, tool: "status", since: new Date().toISOString() };
    } else {
      const extension = mcp ? "extensions" : "experimental";
      reply.result.capabilities[extension] = { [MCP_CATALOG_META]: { catalogVersion: 1 } };
    }
    return Response.json(reply);
  }

  const options = {
    mcp, orgId, agentId, slug: TEST_ORG.slug, issuer: issuer.issuer, jwks: issuer.jwks, token: () => gatewayToken,
    catalogCheck: "page", maxCalls: 1, durationMs: 15_000, store: memoryStore(), fetch: transport,
    permit(review) {
      counters.permits++;
      return review.operation === key && review.action.target === urn && review.action.effect === "read" &&
        review.orgId === orgId && review.agentId === agentId;
    },
  };
  const binding = {
    idempotencyKey: operation,
    accept(review, value) {
      counters.matches++;
      return Object.isFrozen(value) && Object.isFrozen(review) &&
        review.operation === operation && value.urn === review.action.target;
    },
  };
  let shown = [];
  if (direct) {
    const turn = await openAgentTurn(jobs, { ...options, allow: ["status"] });
    const outcome = await turn.read("status", { urn }, key ? binding : undefined);
    assert.equal(outcome.kind, "result");
    assert.deepEqual(outcome.value, expected);
    assert.equal(outcome.untrusted.app, appId);
    assert.equal(turn.status().phase, "closed");
  } else {
    const turn = await openModelTurn(jobs, {
      ...options, tools: { status: { name: "progress", description: "Check progress", fixed: { urn }, accept: [], expose: ["state"] } },
    });
    try {
      const offer = turn.offer(["status"]);
      assert(!JSON.stringify(offer.tools).includes(urn));
      const { step } = offer.tools[0].inputSchema.properties;
      const args = { step: step.enum[0] };
      if (test === "switched") args.urn = formatUrn(appId, "job", "other");
      const calls = test === "stopped" ? [] : [{ id: "one", name: "progress", arguments: args }];
      const outcome = offer.respond(calls, binding);
      if (test === "wrong-record" || test === "switched") {
        await assert.rejects(outcome, { code: test === "switched" ? "invalid_argument" : "invalid_response", sent: dispatch });
      } else if (!dispatch) {
        assert.deepEqual(await outcome, { kind: "stopped" });
      } else {
        const result = await outcome;
        assert.equal(result.kind, "read");
        const message = JSON.parse(result.message.content);
        assert.deepEqual(message, { untrusted: true, data: { state: "running" } });
        shown = Object.keys(message.data);
      }
      await assert.rejects(offer.respond(calls, binding));
      assert.equal(turn.status().phase, "closed");
    } finally {
      turn.close();
    }
  }
  const tried = Number(dispatch);
  assert.deepEqual(counters, { catalogs: 1, permits: tried, calls: tried, reads: tried, matches: key ? tried : 0 });
  return { revision: mcp ? "per-request" : "handshake", test, ...counters, providerFields: shown };
}
