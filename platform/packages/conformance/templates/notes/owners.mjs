// Disposable, offline storage exercise on Node 22.13+ or 24. No live credentials or network calls.
import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { formatUrn, RecordReceipt, toolErrorDetails } from "@admetos/contracts";
import { mockIssuer, recordingBus, TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { appAudience } from "@admetos/sdk/auth";
import { retireReceipts } from "@admetos/sdk/records";
import { address } from "@admetos/sdk/geometry";
import { initializeOwner, openOwner, ownerDecision, ownerIndex, OwnerUnavailable, splitOwner } from "@admetos/sdk/owners";
import { notes } from "./dist/contract.js";
import { createPublisher, createService, registry } from "./dist/server.js";

const dir = mkdtempSync(join(tmpdir(), "local-notes-"));
const handles = new Set();
const orgId = TEST_ORG.id;
const issuer = await mockIssuer();
const started = Date.now(), retainPreparedForMs = 60_000; // A synthetic test clock only.
const auth = { audience: appAudience(notes.manifest.id), scope: "context:read context:write" };
const human = await issuer.accessToken(auth);
const agent = await issuer.agentToken(auth);
function connect(name) {
  const db = new DatabaseSync(name);
  handles.add(db);
  db.exec("PRAGMA synchronous=FULL");
  return db;
}
function close(db) {
  db.close();
  handles.delete(db);
}
function service(store) {
  // Test-only enrollment. No webhooks or display profiles in the dedicated record store.
  return createService({
    issuer: issuer.issuer, jwks: issuer.jwks, store, lookup: () => null,
    now: () => started, retainPreparedForMs,
    permit: (_, { principal }) => principal.org.id === orgId,
  });
}
async function call(endpoint, bearer, name, args, refusal) {
  const response = await endpoint.fetch(new Request(notes.manifest.mcp.url, {
    method: "POST", headers: { authorization: "Bearer " + bearer, "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }),
  }));
  assert.equal(response.status, 200);
  const { result } = await response.json();
  if (refusal) {
    assert.equal(result.isError, true);
    assert.equal(result.structuredContent, undefined);
    assert.equal(toolErrorDetails(result).error.code, refusal);
    return;
  }
  assert(result && !result.isError);
  return result.structuredContent;
}

try {
  const original = join(dir, "original.db");
  const initial = connect(original);
  const root = initializeOwner(initial, notes.manifest.id);
  const cached = openOwner(initial, root);
  cached.transaction((tx) => {
    registry.install(tx, { orgId, accountsId: "ins_demo", scopes: notes.manifest.auth.scopes, expectedRevision: 0 });
    registry.enroll(tx, { orgId, userId: "usr_test0001", role: "admin" });
    registry.admitAgent(tx, orgId, TEST_AGENT.id);
  });
  const single = service(cached);
  const work = [];
  for (let i = 0; i < 5; i++) {
    const urn = formatUrn(notes.manifest.id, "note", "sample-" + i);
    const bearer = i % 2 ? human : agent;
    const view = await call(single, bearer, "get", { urn, prepare: i !== 0 });
    assert.equal(!!view.operationKey, i !== 0);
    const args = { urn, version: view.version, requestId: view.operationKey ?? "create-0", value: { text: "Note " + i } };
    work.push({ bearer, args, receipt: RecordReceipt.parse(await call(single, bearer, "save", args)) });
  }
  const pathFor = (child) => join(dir, child.ownerId + ".db");
  const review = { reference: "offline-demo", maxRows: 20, maxSharedRows: 3 };
  // In production only an authorized operator runs this after quiescing work and taking a backup.
  const maintenance = connect(original);
  splitOwner(maintenance, root, { review, pathFor });
  close(maintenance);
  assert.throws(() => cached.transaction(() => {}), OwnerUnavailable);
  close(initial);

  // Recover the decision from the authoritative parent. Never infer it from the existence of files.
  const reopened = connect(original);
  const decision = ownerDecision(reopened, root);
  assert(decision);
  const index = ownerIndex(root, [decision]);
  const stores = new Map(index.leaves.map((leaf) => [leaf.ownerId, openOwner(connect(pathFor(leaf)), leaf)]));
  for (const { args, receipt, bearer } of work) {
    const point = address(orgId, args.urn);
    const endpoint = service(stores.get(index.locate(point).ownerId));
    assert.deepEqual(await call(endpoint, bearer, "save", args), receipt);
    assert.equal((await call(endpoint, human, "get", { urn: args.urn })).value.text, args.value.text);
  }
  // Advance the private maintenance clock. Events and ordinary keys must survive.
  let retired = 0;
  for (const store of stores.values()) {
    const cleanup = (offset) => retireReceipts({
      store, appId: notes.manifest.id, now: () => started + retainPreparedForMs + offset, limit: 2,
    });
    assert.equal(cleanup(-1).deleted, 0);
    let page;
    do { page = cleanup(0); retired += page.deleted; } while (page.more);
  }
  assert.equal(retired, 4);
  for (const { args, receipt, bearer } of work) {
    const endpoint = service(stores.get(index.locate(address(orgId, args.urn)).ownerId));
    const { urn, requestId } = args;
    const observed = await call(endpoint, bearer, "receipt", { urn, requestId });
    if (requestId === "create-0") assert.deepEqual(observed.receipt, receipt);
    else {
      // Negative controls only. A missing result in a real client remains unknown.
      assert.equal(observed.receipt, null);
      await call(endpoint, bearer, "save", args, "precondition_failed");
      await call(endpoint, bearer, "save", { ...args, version: 1 }, "conflict");
    }
  }
  const bus = recordingBus({ app: notes.manifest.id });
  for (const store of stores.values()) {
    const publisher = createPublisher({
      store, eventsUrl: bus.eventsUrl, fetch: bus.fetch, clientId: "demo", clientSecret: "fixture", onRequest() {},
    });
    await publisher.drain({ batchSize: 5 });
    assert.equal(publisher.nextAttemptAt(), undefined);
  }
  assert.equal(bus.sent.length, 5);
  assert.deepEqual(bus.stored.map((e) => e.id).sort(), work.map((w) => w.receipt.eventId).sort());
  console.log("Five notes and five original receipts across two owners. Four prepared receipts retired. All five events arrived.");
} finally {
  for (const db of handles) db.close();
  rmSync(dir, { recursive: true, force: true });
}
