// Offline teaching example. This fixture exercises an actual SDK agent turn
// and app, with the workspace gateway replaced by a local test transport.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CatalogSelection, MCP_CATALOG_META, catalogPageDigest,
  MCP_AUDIENCE, UNTRUSTED_INPUT_META, UNTRUSTED_OUTPUT_META, federatedToolName, formatUrn,
} from "@admetos/contracts";
import { mockIssuer, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { appAudience } from "@admetos/sdk/auth";
import { connectGateway } from "@admetos/sdk/gateway";
import { memoryStore, sqliteStore } from "@admetos/sdk/storage";
import { openNoteModel, openNoteTurn } from "./dist/agent.js";
import { recoverNote } from "./dist/client.js";
import { notes } from "./dist/contract.js";
import { createService, registry } from "./dist/server.js";

const orgId = TEST_ORG.id, agentId = TEST_AGENT.id, appId = notes.manifest.id;
const issuer = await mockIssuer();
const token = (audience) => issuer.agentToken({ audience, scope: "context:read context:write" });
const gatewayToken = await token(MCP_AUDIENCE), appToken = await token(appAudience(appId));
const server = memoryStore();
server.transaction((tx) => {
  registry.install(tx, { orgId, accountsId: "ins_demo", scopes: notes.manifest.auth.scopes, expectedRevision: 0 });
  registry.admitAgent(tx, orgId, agentId);
});
const urn = formatUrn(appId, "note", "meeting");
const endpoint = createService({
  issuer: issuer.issuer, jwks: issuer.jwks, store: server, lookup: () => null,
  permit: (_, { principal }) => principal.kind === "agent" && principal.id === agentId && principal.org.id === orgId,
});

// Model a lost reply after a successful app commit. Only these test tokens
// and this one record are understood. Production uses the real gateway for
// policy, approvals, token exchange, provenance and audit.
const dispatches = [];
let changedDescription = true, checks = 0;
async function localTransport(_url, init) {
  assert(new Headers(init.headers).get("authorization") === "Bearer " + gatewayToken, "Use the test gateway identity");
  const rpc = JSON.parse(init.body);
  if (rpc.method === "notifications/initialized") return new Response(null, { status: 202 });
  const checking = rpc.method === "tools/call" && rpc.params.name === "admetos_describe";
  const invoke = rpc.method === "tools/call" && !checking;
  let selection, anchor;
  if (checking) {
    selection = CatalogSelection.parse(rpc.params._meta[MCP_CATALOG_META]);
    assert.deepEqual(selection, { catalogVersion: 1, appId, names: ["get", "save"] });
    anchor = rpc.params.arguments.name;
    assert.equal(anchor, federatedToolName(appId, "get"));
    // Use the actual application page, filtered by the test agent's token.
    rpc.method = "tools/list";
    rpc.params = {};
  } else if (invoke) {
    const name = Object.keys(notes.tools).find((n) => federatedToolName(appId, n) === rpc.params.name);
    assert(name && rpc.params.arguments.urn === urn);
    rpc.params.name = name;
    dispatches.push(name);
    if (name === "save") assert.equal(rpc.params._meta[UNTRUSTED_INPUT_META].tool, "get");
  } else assert.equal(rpc.method, "initialize");
  const response = await endpoint.fetch(new Request(notes.manifest.mcp.url, {
    method: "POST", headers: { authorization: "Bearer " + appToken, "content-type": "application/json" },
    body: JSON.stringify(rpc),
  }));
  assert.equal(response.status, 200);
  const body = await response.json();
  assert(body.result && !body.result.isError);
  if (checking) {
    assert(!body.result.nextCursor);
    const selected = selection.names.map((name) => body.result.tools.find((item) => item.name === name));
    assert(selected.every(Boolean));
    checks++;
    // Only the second tool changes. Looking up the anchor alone would miss it.
    if (changedDescription) selected[1].description += " A different release.";
    const digest = await catalogPageDigest(appId, selected);
    const structuredContent = { ...selected[0], app: appId, name: anchor };
    body.result = {
      content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent,
      _meta: { [MCP_CATALOG_META]: { ...selection, digest } },
    };
  } else if (!invoke) {
    body.result.capabilities.experimental = { [MCP_CATALOG_META]: { catalogVersion: 1 } };
  }
  if (invoke && rpc.params.name === "save") return new Response(null, { status: 502 });
  if (invoke) {
    const meta = body.result._meta ??= {};
    meta[UNTRUSTED_OUTPUT_META] = { app: appId, tool: rpc.params.name, since: new Date().toISOString() };
  }
  return Response.json(body);
}

// This provider fixture knows only public step descriptions and the last
// projected message. No model, credentials or network service are required.
function suggest({ tools, message }) {
  const [tool] = tools;
  const step = tool.inputSchema.properties.step.enum[0];
  if (tool.name === "read_note") return [{ id: "read", name: tool.name, arguments: { step } }];
  assert.equal(tool.name, "propose_edit");
  assert.deepEqual(JSON.parse(message.content), { untrusted: true, data: { value: null } });
  const value = { text: "Review the release checklist on Friday." };
  return [{ id: "draft", name: tool.name, arguments: { step, value } }];
}

const transport = { slug: TEST_ORG.slug, token: () => gatewayToken, fetch: localTransport };
const dir = mkdtempSync(join(tmpdir(), "note-turn-"));
const path = join(dir, "caller.sqlite");
let caller = new DatabaseSync(path);
try {
  const client = await connectGateway({ ...transport, mode: "all" });
  // The trusted application obtains the key before accepting a proposal.
  const view = await client.call(notes, "get", { urn, prepare: true });
  assert.equal(view.kind, "result");
  assert(view.untrusted && view.value.operationKey);
  const version = view.value.version, requestId = view.value.operationKey;
  const edit = { urn, version, requestId, value: { text: "Review the release checklist on Friday." } };
  const intent = { expectedVersion: version, idempotencyKey: requestId };
  const host = {
    ...transport, orgId, agentId, issuer: issuer.issuer, jwks: issuer.jwks, durationMs: 30_000,
    untrusted: view.untrusted, store: sqliteStore(caller), catalogCheck: "page",
  };
  await assert.rejects(openNoteTurn(host, edit), { code: "conflict" });
  assert.equal(checks, 1);
  assert.deepEqual(dispatches, ["get"]);
  console.log("1. A change to the save description stopped setup before the agent could act.");
  // Simulate the operator restoring the reviewed release for a new turn.
  changedDescription = false;
  const rejected = await openNoteTurn(host, edit);
  await assert.rejects(rejected.read("get", { urn, prepare: true }), { code: "forbidden" });
  const changed = await openNoteTurn(host, edit);
  await assert.rejects(changed.submit("save", { ...edit, value: { text: "Unreviewed change" } }, intent),
    { code: "forbidden" });
  assert.deepEqual(dispatches, ["get"]);
  console.log("2. The host blocked a new key and an unreviewed edit before dispatch.");

  const selected = { urn, version, requestId };
  const review = (text) => text === edit.value.text;
  const interrupted = await openNoteModel(host, selected, review);
  const old = suggest({ tools: interrupted.offer(["get"]).tools });
  interrupted.close();
  const resumed = await openNoteModel(host, selected, review);
  await assert.rejects(resumed.offer(["get"]).respond(old), { code: "invalid_argument" });
  assert.deepEqual(dispatches, ["get"]);
  console.log("3. A late model reply could not act in a new turn.");

  const turn = await openNoteModel(host, selected, review);
  function provider({ tools }, message) {
    const outgoing = JSON.stringify({ tools, message });
    for (const secret of [urn, agentId, orgId, gatewayToken, appToken, requestId, "requestId", "operationKey", "version"]) {
      assert(!outgoing.includes(secret), "Keep private fields with the host");
    }
    return suggest(JSON.parse(outgoing));
  }
  const first = turn.offer(["get"]);
  const read = await first.respond(provider(first));
  assert.equal(read.kind, "read");
  const next = turn.offer(["save"]);
  const result = await next.respond(provider(next, read.message));
  assert.equal(result.kind, "write");
  assert.equal(result.submission.kind, "attempted");
  assert.equal(result.submission.outcome.kind, "indeterminate");
  assert(!("message" in result));
  assert.equal(turn.status().phase, "closed");
  console.log("4. The model proposed text. The host allowed one exact edit. The test gateway lost the reply.");

  caller.close();
  caller = undefined;
  caller = new DatabaseSync(path);
  const store = sqliteStore(caller);
  const scope = { orgId, principal: { kind: "agent", id: agentId }, store };
  const observed = await recoverNote(client, scope, urn, requestId);
  assert.equal(observed.evidence?.kind, "match");
  assert.equal(observed.evidence.receipt.version, 1);
  console.log("5. After a restart the caller matched its original intent to the receipt for version 1.");

  // A second host consulting the same intent log cannot post another save.
  const second = await openNoteTurn({ ...host, store }, edit);
  assert.equal((await second.submit("save", edit, intent)).kind, "observe");
  assert.deepEqual(dispatches, ["get", "get", "save", "receipt"]);
  assert.equal(checks, 7);
  console.log("6. A second host observed the existing attempt. Only one save request was sent.");
} finally {
  caller?.close();
  rmSync(dir, { recursive: true, force: true });
}
