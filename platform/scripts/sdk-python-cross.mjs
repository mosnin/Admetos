// Partner for sdk-python-cross.py. Exercise only packages in the supplied starter.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as pause } from "node:timers/promises";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const local = createRequire(join(root, "package.json"));
async function load(name) {
  const path = local.resolve(name);
  assert(path.startsWith(root + sep));
  return import(pathToFileURL(path).href);
}
const { captureAppContract, formatAppContract } = await load("@admetos/conformance/review");
const { canonicalJson, argumentsHash, ObjectUrn, parseUrn } = await load("@admetos/contracts");
const { SDK_VERSION } = await load("@admetos/sdk/app");
for (const name of ["contracts", "sdk", "conformance"]) {
  const pkg = resolve(root, "node_modules/@admetos", name, "package.json");
  const identity = JSON.parse(readFileSync(pkg, "utf8"));
  assert.equal(identity.name, "@admetos/" + name);
  assert.equal(identity.version, SDK_VERSION);
}
const { homeOf } = await load("@admetos/sdk/geometry");
const { commitLog, expectCommit, compareReceipt } = await load("@admetos/sdk/records");
const { sqliteStore } = await load("@admetos/sdk/storage");
const { notes } = await import(pathToFileURL(join(root, "dist/contract.js")).href);
const spec = JSON.parse(readFileSync(0, "utf8"));

function intent({ orgId, agentId, title, subject, version, operation }) {
  return {
    principal: { kind: "agent", id: agentId }, orgId, expectedVersion: version, idempotencyKey: operation,
    args: { urn: subject, value: { text: title }, requestId: operation, version },
  };
}
async function binding(row) {
  const { args, ...scope } = intent(row);
  return expectCommit(notes, "save", args, scope);
}
async function vectors() {
  const hash = createHash("sha256");
  for (const hex of spec.binary64) {
    const value = Buffer.from(hex, "hex").readDoubleBE();
    assert(Number.isFinite(value));
    hash.update(canonicalJson(value) + "\n");
  }
  const rows = [];
  for (const item of spec.rows) {
    const expected = await binding(item);
    const receipt = { ...expected, id: "local-id", receiptVersion: 1, committedAt: "2026-12-27T00:00:00Z" };
    const outcomes = [receipt, null, { ...receipt, version: 0 }, { ...receipt, orgId: "other" }]
      .map(r => compareReceipt(expected, r).kind);
    rows.push({ home: homeOf(item.orgId, item.subject), expected, outcomes });
  }
  const release = captureAppContract(notes);
  const catalog = notes.catalog.map((tool) => ({
    ...tool, app: notes.manifest.id, name: notes.manifest.id + "_" + tool.name,
  }));
  const boundaries = spec.boundaries.map(({ subject, valid }) => {
    assert.equal(ObjectUrn.safeParse(subject).success, valid);
    assert.equal(parseUrn(subject) !== null, valid);
    if (valid) return homeOf("org_example1", subject);
    assert.throws(() => homeOf("org_example1", subject), TypeError);
    return null;
  });
  return { version: SDK_VERSION, hash: hash.digest("hex"), boundaries, rows, catalog, contract: formatAppContract(release), digest: await argumentsHash(release) };
}

async function trials() {
  const db = new DatabaseSync(spec.db);
  try {
    db.exec("PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL");
    const store = sqliteStore(db);
    const answers = [];
    if (spec.ready) {
      writeFileSync(spec.ready, "");
      const deadline = Date.now() + 30000;
      while (!existsSync(spec.start)) {
        assert(Date.now() < deadline, "barrier deadline");
        await pause(4);
      }
    }
    for (const task of spec.tasks) {
      const { principal, orgId, args, idempotencyKey, expectedVersion } = intent(task);
      const client = {
        async call(app, tool, input) {
          assert.equal(app.manifest.id, notes.manifest.id);
          assert.equal(tool, "save");
          assert.deepEqual(input, args);
          if (task.stop === "before") process.exit(74);
          appendFileSync(spec.calls, "node " + idempotencyKey + "\n");
          if (task.stop === "after") process.exit(75);
          if (task.hold) return {
            kind: "pending_approval", pending: { approval: task.hold }, untrusted: task.label,
          };
          return { kind: "indeterminate", reason: "gateway" };
        },
      };
      const log = commitLog(notes, { principal, orgId, client, store });
      const result = await log.submit("save", args, { idempotencyKey, expectedVersion, untrusted: task.source });
      const prior = log.lookup(args.urn, idempotencyKey);
      assert(prior);
      answers.push({
        kind: result.kind === "attempted" ? "claimed" : result.kind,
        expected: prior.expected, untrusted: prior.untrusted ?? null,
        approval: prior.approval ?? null, continued: !!prior.continuation,
      });
    }
    return answers;
  } finally {
    db.close();
  }
}
console.log(JSON.stringify(spec.rows ? await vectors() : await trials()));
