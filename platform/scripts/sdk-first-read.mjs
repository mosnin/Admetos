// Install and build the example first. Every SDK import comes from its private dependencies.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const installed = name => {
  const path = require.resolve(name);
  assert(path.startsWith(project + sep), "Use the self-contained app");
  return import(pathToFileURL(path).href);
};
const { serviceMetrics, measureAdmission } = await installed("@admetos/sdk/metrics");

const { admission, homeOf } = await installed("@admetos/sdk/geometry");
const { memoryStore, sqliteStore } = await installed("@admetos/sdk/storage");
const { appAudience } = await installed("@admetos/sdk/auth");
const { mockIssuer, TEST_AGENT, TEST_ORG, orgClaim } = await installed("@admetos/conformance");
const { jobs, readJob } = await import(pathToFileURL(join(project, "dist/contract.js")));
const { access, createService } = await import(pathToFileURL(join(project, "dist/server.js")));
const { manifest } = jobs;
assert.equal(manifest.id, "job-desk");
assert.deepEqual(manifest.mcp.tools.map(t => [t.name, t.effect]), [["status", "read"]]);
assert.deepEqual(manifest.auth.scopes, ["openid", "context:read", "events:subscribe"]);
assert.deepEqual(manifest.auth.agents.scopes, ["context:read"]);
assert.equal(manifest.events.publishes.length, 0);

const first = TEST_ORG.id, second = "org_example2";
const profile = i => "urn:admetos:" + manifest.id + ":job:" + i;
function collision() {
  const seen = new Map();
  for (let n = 0; n < 100000; n++) {
    const key = homeOf(first, profile(n));
    if (seen.has(key)) return [seen.get(key), n, key];
    seen.set(key, n);
  }
  throw Error("Expected two jobs at one home");
}
const [x, y, home] = collision();
const target = profile(x), other = profile(y);
const authority = await mockIssuer();
const options = { audience: appAudience(manifest.id), scope: "context:read" };
const tokens = {
  person: await authority.accessToken(options),
  agent: await authority.agentToken(options),
  other: await authority.accessToken({ ...options, org: orgClaim(second, "admin") }),
};
const position = row => "app/job/" + JSON.stringify([row.orgId, row.installationId, row.urn]);
const allowed = "app/grant";
const privateLog = "internal text belonging to a product";
const expected = [
  ["current", 200, "ok", 1, 1],
  ["other job", 200, "ok", 1, 2],
  ["other workspace", 200, "ok", 1, 3],
  ["updated before capture", 200, "ok", 1, 4],
  ["update after capture", 200, "ok", 1, 4],
  ["next read", 200, "ok", 1, 5],
  ["early withdrawal", 403, "denied", 0],
  ["withdrawal before capture", 200, "refused", 0],
  ["withdrawal after capture", 200, "ok", 1, 5],
  ["withdrawn", 403, "denied", 0],
  ["absent", 200, "refused", 1],
  ["wrong job", 500, "error", 1],
  ["wrong lifetime", 500, "error", 1],
  ["wrong workspace", 500, "error", 1],
  ["invalid version", 500, "error", 1],
  ["refreshed before capture", 200, "refused", 0],
];

async function trial(base, actor) {
  const { installationId } = base.transaction(tx => {
    const grants = [first, second].map((orgId, k) => {
      const grant = access.install(tx, { orgId, scopes: manifest.auth.scopes, accountsId: "ins_example" + k, expectedRevision: 0 });
      access.enroll(tx, { orgId, role: "admin", userId: "usr_test0001" });
      access.admitAgent(tx, orgId, TEST_AGENT.id);
      for (const [i, urn] of [target, other].entries()) {
        const row = { orgId, urn, installationId: grant.installationId, version: 1 + k * 2 + i, state: "running", privateLog };
        tx.put(position(row), JSON.stringify(row));
      }
      return grant;
    });
    tx.put(allowed, "yes");
    return grants[0];
  });
  const p = position({ orgId: first, installationId, urn: target });
  function update(version) {
    base.transaction(tx => tx.put(p, JSON.stringify({ ...JSON.parse(tx.get(p)), version })));
  }
  const allow = yes => base.transaction(tx => tx.put(allowed, yes ? "yes" : "no"));
  let step, held, sourceCalls = 0, transactions = 0;
  const meter = serviceMetrics("job-desk");
  const gate = measureAdmission(admission({ total: 1, perCell: 1, perWorkspace: 1 }), 12);
  let last;
  const endpoint = createService({
    issuer: authority.issuer, jwks: authority.jwks, lookup: () => null, erase() {},
    admission: gate,
    onService(event) {
      meter.onService(event);
      if (event.phase === "response") last = event;
    },
    // Change the source only between complete, serializable transactions.
    store: {
      transaction(work) {
        const result = base.transaction(work);
        if (++transactions === 1) {
          if (step === "withdrawal before capture") allow(false);
          if (step === "updated before capture") update(4);
          if (step === "refreshed before capture") base.transaction(tx => access.install(tx, {
            orgId: first, accountsId: "ins_example0", scopes: manifest.auth.scopes, expectedRevision: 1,
          }));
        } else if (transactions === 2) {
          if (step === "update after capture") { held.version = 5; update(5); }
          if (step === "withdrawal after capture") allow(false);
        }
        return result;
      },
    },
    permit(tx) { return tx.get(allowed) === "yes"; },
    read(tx, key) {
      sourceCalls++;
      const row = JSON.parse(tx.get(position(key)));
      assert(Object.isFrozen(key));
      held = row;
      switch (step) {
        case "wrong job": return JSON.parse(tx.get(position({ ...key, urn: other })));
        case "wrong workspace": return { ...row, orgId: second };
        case "wrong lifetime": return { ...row, installationId: "ins_preceding" };
        case "absent": return null;
        case "invalid version": return { ...row, version: 0 };
        default: return row;
      }
    },
  });
  const results = [];
  for (const [name, status, outcome, reads, version] of expected) {
    step = name;
    transactions = 0;
    last = undefined;
    held = undefined;
    if (name === "early withdrawal") allow(false);
    if (["withdrawal before capture", "withdrawal after capture", "absent"].includes(name)) allow(true);
    const urn = name === "other job" ? other : target;
    const token = name === "other workspace" ? tokens.other : tokens[actor];
    const at = sourceCalls;
    const reply = await endpoint.fetch(new Request(manifest.mcp.url, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token },
      body: JSON.stringify({ jsonrpc: "2.0", id: name, method: "tools/call", params: { name: "status", arguments: { urn } } }),
    }));
    const text = await reply.text();
    for (const value of [privateLog, first, second, installationId, "ins_preceding"]) assert(!text.includes(value), name);
    assert.equal(reply.status, status, name);
    assert.equal(last.outcome, outcome, name);
    assert.equal(last.actor, name === "other workspace" ? "person" : actor);
    assert.equal(sourceCalls - at, reads, name);
    if (status === 200) {
      const { result } = JSON.parse(text);
      if (outcome === "refused") {
        assert.equal(result.isError, true);
        assert.equal(result.content[0].text, name === "absent" ? "not_found" : "forbidden");
      } else {
        assert.deepEqual(result.structuredContent, { urn, state: "running", version });
      }
    } else assert.equal(text.length, 0);
    assert.equal(gate.snapshot(0).active, 0);
    results.push([name, status, outcome, reads, version ?? null]);
  }
  const goal = gate.snapshot();
  assert.equal(goal.cells[home >>> 12].accepted, expected.length - 1);
  assert.equal(goal.cells.reduce((s, c) => s + c.accepted, 0), expected.length);
  assert.equal(meter.stats().dropped, 0);
  return results;
}

const dir = mkdtempSync(join(tmpdir(), "admetos-read-"));
let baseline;
const trials = [];
try {
  for (const actor of ["person", "agent"]) for (const storage of ["memory", "sqlite"]) {
    const db = storage === "sqlite" ? new DatabaseSync(join(dir, actor + ".db")) : null;
    try {
      const rows = await trial(db ? sqliteStore(db) : memoryStore(), actor);
      baseline ??= rows;
      assert.deepEqual(rows, baseline);
      trials.push({ actor, storage, calls: rows.length });
    } finally { db?.close(); }
  }
} finally {
  rmSync(dir, { recursive: true, force: true });
}

const badReply = { kind: "result", value: { urn: other, state: "running", version: 2 }, content: [] };
await assert.rejects(readJob({ call: async () => badReply }, target), /Wrong job/);
console.log(JSON.stringify({ experiment: 1, app: manifest.id, home, jobs: [x,y], trials,
  fields: ["step", "http", "outcome", "productReads", "version"], cases: baseline }, null, 2));
