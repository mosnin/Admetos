// Portable examples and counterexamples derived from the shipped contract implementation.
// Use --write only after reviewing an intentional change to the protocol.
import { readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import * as contracts from "../packages/contracts/dist/index.js";
import * as meters from "../packages/contracts/dist/meter.js";
import * as transfers from "../packages/contracts/dist/writer-transfer.js";

const root = new URL("../", import.meta.url);
const read = (path) => JSON.parse(readFileSync(new URL(path, root), "utf8"));
const tests = [];
function add(schema, validator, name, value, structural = true, runtime = structural) {
  const parsed = validator.safeParse(value);
  assert.equal(parsed.success, runtime, name);
  tests.push({ name, schema: schema + ".schema.json", structural, runtime, value });
}
const { AppManifest, CellLayout, EventEnvelope, InstallationSnapshot, LayoutEntry, PrincipalQuery, PrincipalDecision,
  OwnerBinding, OwnerSplit, WorkloadWindow, WorkloadReport, RecordReceipt, canonicalJson, argumentsHash } = contracts;
const app = read("packages/conformance/test/fixtures/admetos-app.json");
const time = "2026-12-26T00:00:00.000Z";
const now = Date.parse(time);
const orgId = "org_example1", appId = "demo";
const grant = { installationId: "00000000-1111-4222-8333-444444444444", revision: 7 };
const owner = read("docs/sdk/v1/evidence/owners-linux-x64.json").interrupted.witness;
const receipt = owner.receipt;
const event = {
  specversion: "1.0", id: receipt.eventId, source: "adm://demo", orgid: orgId, type: "com.admetos.demo.profile.changed",
  time: receipt.committedAt, subject: receipt.subject, datacontenttype: "application/json", data: { version: receipt.version },
  actortype: "system", actorid: "demo", idempotencykey: "sdk." + receipt.eventId,
};
const layout = { geometryVersion: 1, revision: 8, depth: 1, splits: ["0", "01"] };
const entry = { entryVersion: 1, appId, domain: "production", reference: "review-08", recordedAt: time, layout };
const treeId = "11111111-2222-4333-8444-555555555555";
const parent = { ownerVersion: 1, geometryVersion: 1, appId, treeId, ownerId: treeId, prefix: "" };
const left = { ...parent, prefix: "0", ownerId: "22222222-2222-4222-8222-222222222222" };
const right = { ...parent, prefix: "1", ownerId: "33333333-3333-4333-8333-333333333333" };
const review = { reference: "maintenance-5", maxRows: 50, maxSharedRows: 4 };
const split = { splitVersion: 1, parent, left, right, review, recordedAt: time,
  counts: { parent: 48, shared: 3, left: 23, right: 28 } };
const snapshot = {
  snapshotVersion: 1, appId, orgId, observedAt: now, expiresAt: now + 60_000,
  installation: { accountsId: "ins_example", grant, scopes: ["context:read"], status: "active", validFrom: now / 1000 },
};
const query = {
  queryVersion: 1, nonce: "067f8422-0f45-4414-a973-d215996c110e", appId, orgId,
  issuedAt: now / 1000, expiresAt: now / 1000 + 300, keyId: "test-issuer-key",
  actor: { kind: "person", id: "usr_00000001", membershipVersion: 5, role: "member", teams: [] },
};
const answer = { decisionVersion: 1, queryHash: await argumentsHash(query), grant, checkedAt: now, validUntil: now + 5000 };

add("admetos.app", AppManifest, "public manifest", app);
add("admetos.app", AppManifest, "browser normalization drops an object slot", {
  ...app, objects: [{ kind: "note", is: "document", url: "https://demo.example/items/{id}/../home" }],
}, true, false);
add("admetos.app", AppManifest, "unsupported manifest version", { ...app, manifestVersion: 99 }, false);
const local = {
  name: "lookup", description: "Read one record", agents: false, acceptsIfMatch: false,
  scopes: ["context:read"],
  inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"], additionalProperties: false },
  outputSchema: { type: "object", properties: { found: { type: "boolean" } }, required: ["found"], additionalProperties: false },
};
const contract = {
  contractVersion: 1, tools: [local],
  manifest: AppManifest.parse({
    ...app, auth: { ...app.auth, scopes: [...app.auth.scopes, "context:read"] },
    mcp: { url: "https://demo.example/mcp", tools: [{ name: local.name, effect: "read" }] },
  }),
};
add("app-contract.v1", contracts.AppContract, "private build contract", contract);
add("app-contract.v1", contracts.AppContract, "unknown app contract version", { ...contract, contractVersion: 2 }, false);
add("app-contract.v1", contracts.AppContract, "undeclared agent scope", { ...contract, tools: [{ ...local, agents: true }] }, true, false);
add("app-contract.v1", contracts.AppContract, "missing tool coverage", { ...contract, tools: [{ ...local, name: "other" }] }, true, false);
add("app-contract.v1", contracts.AppContract, "duplicate local tool", { ...contract, tools: [local, local] }, true, false);
add("app-contract.v1", contracts.AppContract, "change key on a read", { ...contract, tools: [{ ...local, keyArgument: "id" }] }, true, false);
add("event", EventEnvelope, "saved record notification", event);
add("event", EventEnvelope, "unsupported event version", { ...event, specversion: "9.0" }, false);

{
  const request = { webhookVersion: 1, appId, orgId, filter: "com.admetos.demo.*", endpoint: "https://demo.example.org/events" };
  const binding = { ...request, id: "sub_" + "2".repeat(32), installation: { id: "inst_sample", generation: 3 }, createdAt: now };
  const prepared = { state: "prepared", binding, expiresAt: now + 900_000 };
  // All zeroes, never a key from a registration. Only this response has the secret field.
  const offer = { ...prepared, secret: "whsec_" + "0".repeat(64) };
  const setup = (...row) => add("webhook-request.v1", contracts.WebhookRequest, ...row);
  setup("an exact webhook destination", request);
  setup("a one minute quiet watch", { ...request, quiet: { after_seconds: 60, match: {} } });
  setup("no query in a webhook registration", { ...request, endpoint: request.endpoint + "?extra" }, false);
  setup("no private properties on a target", { ...request, extra: 1 }, false);
  setup("no noncanonical webhook port", { ...request, endpoint: "https://demo.example.org:443/events" }, true, false);
  const bind = (...row) => add("webhook-binding.v1", contracts.WebhookBinding, ...row);
  bind("a staged webhook binding", binding);
  bind("a subscription id cannot contain a path", { ...binding, id: binding.id + "/another" }, false);
  bind("a webhook needs the installation generation", { ...binding, installation: { id: "inst_sample" } }, false);
  const prepare = (...row) => add("webhook-preparation.v1", contracts.WebhookPreparation, ...row);
  prepare("private preparation response with a zero placeholder", offer);
  prepare("no private answer without the key", prepared, false);
  prepare("the preparation has a fixed lifetime", { ...offer, expiresAt: now + 1 }, true, false);
  const status = (...row) => add("webhook-status.v1", contracts.WebhookStatus, ...row);
  status("pending webhook without its key", prepared);
  status("active webhook", { binding, state: "active" });
  status("paused webhook", { binding, state: "paused", pausedUntil: now + 60_000 });
  status("a turned off webhook", { binding, state: "disabled", disabledAt: now, reason: "uninstalled" });
  status("a webhook status cannot contain a key", offer, false);
  status("a paused webhook needs a date", { binding, state: "paused" }, false);
  status("a prepared webhook expired at creation", { ...prepared, expiresAt: now }, true, false);
}

{
  const policy = { consumerVersion: 1, orgId, appId, maxAttempts: 3, leaseSeconds: 60, filter: "com.admetos.demo.*" };
  const binding = { ...policy, name: "profile", id: "con_" + "b".repeat(32), createdAt: now };
  const createConsumer = (...row) => add("consumer-request.v1", contracts.ConsumerRequest, ...row);
  createConsumer("pin the caller when creating a position", { ...policy, start: "now" });
  createConsumer("no implicit replay origin", policy, false);
  createConsumer("no indefinite lease", { ...policy, start: "beginning", leaseSeconds: 0 }, false);
  add("consumer-binding.v1", contracts.ConsumerBinding, "one consumer lifetime", binding);
  add("consumer-binding.v1", contracts.ConsumerBinding, "missing lifetime", { ...binding, id: undefined }, false);
  add("consumer-binding.v1", contracts.ConsumerBinding, "consumer with a slash", { ...binding, name: "a/b" }, false);
  const lag = { pending: 10, capped: false, inFlight: 2, delayed: 1, oldestPendingAgeMs: 1000, deadLettered: 0 };
  const lease = { id: "31.fedcba9876543210", attempt: 1, event };
  const later = { id: "32.0123456789abcdef", attempt: 3, event: { ...event, id: "test-event-32", subject: "second" } };
  const batch = { binding, lag, full: false, contended: false, events: [lease, later] };
  const delivery = (...row) => add("consumer-batch.v1", contracts.ConsumerBatch, ...row);
  delivery("leases on two records", batch);
  delivery("empty after contention", { ...batch, contended: true, events: [] });
  delivery("malformed delivery handle", { ...batch, events: [{ ...lease, id: event.id }] }, false);
  delivery("batch over capacity", { ...batch, lag: { ...lag, delayed: 999 } }, true, false);
  delivery("full position with a new lease", { ...batch, full: true }, true, false);
  delivery("lease after losing position", { ...batch, contended: true }, true, false);
  delivery("reversed events", { ...batch, events: [later, lease] }, true, false);
  delivery("attempt after exhaustion", { ...batch, events: [{ ...later, attempt: 4 }] }, true, false);
  delivery("other event workspace", { ...batch, binding: { ...binding, orgId: "org_someone2" } }, true, false);
  delivery("event outside subscription", { ...batch, binding: { ...binding, filter: "com.admetos.sales.*" } }, true, false);
  delivery("other publisher source", { ...batch, events: [{ ...lease, event: { ...event, source: "adm://sales" } }] }, true, false);
  delivery("same delivery twice", { ...batch, events: [lease, { ...later, event: { ...later.event, id: event.id } }] }, true, false);
  delivery("two leases on one subject", { ...batch, events: [lease, { ...later, event: { ...later.event, subject: event.subject } }] }, true, false);
  delivery("restricted event in public grant", { ...batch, binding: { ...binding, filter: "com.admetos.*" }, events: [
    { ...lease, event: { ...event, source: "adm://drive", type: "com.admetos.drive.memory.file_added" } },
  ] }, true, false);
}

const pointer = { rel: "about", urn: "urn:admetos:sales:lead:17", is: "person" };
const published = { viewVersion: 1, version: 1, revision: 9, visibility: "workspace",
  object: { is: "document", title: "Intro" }, links: [pointer] };
const restricted = { ...published, visibility: "restricted", audience: {
  principals: ["agt_helper0001", "usr_member01"], teams: ["tem_00000000000000000000000001"] } };
const removed = { viewVersion: 1, version: 2, revision: 10, visibility: "deleted", links: [],
  audience: { teams: [], principals: [] } };
const recordView = (...row) => add("record-view.v1", contracts.RecordView, ...row);
recordView("complete visible record", published);
for (const length of [1, 2, 40, 41]) {
  const link = { ...pointer, urn: `urn:admetos:${"a".repeat(length)}:lead:17` };
  recordView(`link to an app of length ${length}`, { ...published, links: [link] }, length >= 2 && length <= 40);
}
recordView("complete restricted record", restricted);
recordView("complete deletion", removed);
recordView("unpublished nested field", { ...published, object: {
  is: "work", title: "Send report", state: "open", assignee: { urn: pointer.urn, secret: "omit" } } }, false);
recordView("missing visibility", { ...published, visibility: undefined }, false);
recordView("omitted outgoing set", { ...restricted, links: undefined }, false);
recordView("missing audience", { ...published, visibility: "restricted" }, false);
recordView("workspace with ignored restriction", { ...restricted, visibility: "workspace" }, false);
recordView("deletion with a title", { ...removed, object: published.object }, false);
recordView("deletion with an outgoing link", { ...removed, links: [pointer] }, false);
recordView("repeated outgoing relation", { ...published, links: [pointer, { ...pointer, title: "Hint" }] }, true, false);
recordView("unordered audience", { ...restricted, audience: { teams: [], principals: ["usr_b", "usr_a"] } }, true, false);
recordView("graded claim missing outcome", { ...published, object: { is: "claim", state: "graded", title: "Help" } }, true, false);
recordView("zero publication revision", { ...restricted, revision: 0 }, false);
assert.deepEqual(contracts.recordViewOf({ ...event, dataschema: contracts.RECORD_VIEW_SCHEMA,
  data: published }, appId, orgId), published);
add("cell-layout.v1", CellLayout, "nonuniform layout", layout);
add("cell-layout.v1", CellLayout, "past the last cell bit", { ...layout, depth: 25, splits: [] }, false);
add("cell-layout.v1", CellLayout, "orphaned prefix", { ...layout, splits: ["01"] }, true, false);
add("cell-layout.v1", CellLayout, "duplicate prefix", { ...layout, splits: ["0", "0"] }, true, false);
const gate = { layout, limits: { total: 8, perWorkspace: 3, perCell: 2 } };
const replacement = { ...gate, layout: { ...layout, revision: 9, splits: [] } };
const group = { name: "west", copies: 2, handoff: "exclusive", before: gate, after: replacement };
const fleet = {
  fleetVersion: 1, appId, domain: "production", reference: "roll-09",
  budget: { layout: replacement.layout, limits: { total: 16, perWorkspace: 6, perCell: 12 } },
  expected: { before: 2, after: 2 }, groups: [group],
};
add("fleet-window.v1", contracts.FleetWindow, "rolling budget", fleet);
add("fleet-window.v1", contracts.FleetWindow, "future fleet version", { ...fleet, fleetVersion: 2 }, false);
add("fleet-window.v1", contracts.FleetWindow, "undeclared handoff", { ...fleet, groups: [{ ...group, handoff: "other" }] }, false);
add("fleet-window.v1", contracts.FleetWindow, "incomplete replica inventory", { ...fleet, expected: { before: 2, after: 4 } }, true, false);
add("fleet-window.v1", contracts.FleetWindow, "duplicated group", {
  ...fleet, expected: { before: 4, after: 4 }, groups: [group, group],
}, true, false);
add("fleet-window.v1", contracts.FleetWindow, "old cut restored without a fresh revision", {
  ...fleet, groups: [{ ...group, before: replacement, after: gate }],
}, true, false);
add("layout-entry.v1", LayoutEntry, "reviewed grouping", entry);
add("layout-entry.v1", LayoutEntry, "invalid review reference", { ...entry, reference: "free text" }, false);
add("layout-entry.v1", LayoutEntry, "entry with a missing ancestor", { ...entry, layout: { ...layout, splits: ["01"] } }, true, false);
add("installation-snapshot.v1", InstallationSnapshot, "sixty second installation observation", snapshot);
add("installation-snapshot.v1", InstallationSnapshot, "installation generation", {
  ...snapshot, installation: { ...snapshot.installation, accountsGeneration: 2 },
});
add("installation-snapshot.v1", InstallationSnapshot, "invalid installation generation", {
  ...snapshot, installation: { ...snapshot.installation, accountsGeneration: 0 },
}, false);
add("installation-snapshot.v1", InstallationSnapshot, "unknown installation version", { ...snapshot, snapshotVersion: 2 }, false);
add("installation-snapshot.v1", InstallationSnapshot, "expired at issue", { ...snapshot, expiresAt: now }, true, false);
add("installation-snapshot.v1", InstallationSnapshot, "sixty seconds plus one millisecond", { ...snapshot, expiresAt: now + 60_001 }, true, false);
add("principal-query.v1", PrincipalQuery, "person question", query);
add("principal-query.v1", PrincipalQuery, "agent question", { ...query, actor: { kind: "agent", id: "agt_test0001" } });
add("principal-query.v1", PrincipalQuery, "wrong agent identity type", { ...query, actor: { kind: "agent", id: "usr_00000001" } }, false);
add("principal-query.v1", PrincipalQuery, "reversed token interval", { ...query, expiresAt: query.issuedAt - 1 }, true, false);
add("principal-decision.v1", PrincipalDecision, "bound directory observation", answer);
add("principal-decision.v1", PrincipalDecision, "invalid query reference", { ...answer, queryHash: "missing" }, false);
add("principal-decision.v1", PrincipalDecision, "five seconds plus one millisecond", { ...answer, validUntil: now + 5001 }, true, false);
const agentQuery = { ...query, nonce: "467f8422-0f45-4414-a973-d215996c110e", actor: { kind: "agent", id: "agt_test0001" } };
const requestGroup = { batchVersion: 1, appId, orgId, layoutRevision: 8, cell: "", questions: [query, agentQuery] };
const grouped = (...args) => add("principal-batch.v1", contracts.PrincipalBatch, ...args);
grouped("private questions with independent lifetimes", requestGroup);
grouped("empty directory request", { ...requestGroup, questions: [] }, false);
grouped("nonbinary directory cell", { ...requestGroup, cell: "01o" }, false);
grouped("unexpected directory field", { ...requestGroup, action: "read" }, false);
grouped("shared question nonce", { ...requestGroup, questions: [query, { ...agentQuery, nonce: query.nonce }] }, true, false);
grouped("misbound workspace", { ...requestGroup, orgId: "org_example2" }, true, false);
grouped("another application", { ...requestGroup, appId: "other" }, true, false);
grouped("entry with a reversed interval", { ...requestGroup, questions: [{ ...query, issuedAt: query.expiresAt }] }, true, false);

const returned = (...args) => add("principal-batch-result.v1", contracts.PrincipalBatchResult, ...args);
const groupResult = { batchVersion: 1, answers: [answer, null] };
returned("one affirmative and one negative answer", groupResult);
returned("all principals denied", { ...groupResult, answers: [null, null] });
returned("too many answers", { ...groupResult, answers: Array(33).fill(null) }, false);
returned("unsupported directory result", { ...groupResult, batchVersion: 2 }, false);
returned("repeated directory decision", { ...groupResult, answers: [answer, answer] }, true, false);
returned("decision too old at issue", { ...groupResult, answers: [{ ...answer, validUntil: now }] }, true, false);
add("owner-binding.v1", OwnerBinding, "root writer", parent);
add("owner-binding.v1", OwnerBinding, "nonbinary owner prefix", { ...left, prefix: "2" }, false);
add("owner-binding.v1", OwnerBinding, "a child claims the root identity", { ...parent, prefix: "0" }, true, false);
add("owner-split.v1", OwnerSplit, "committed physical subdivision", split);
add("owner-split.v1", OwnerSplit, "unsupported physical subdivision", { ...split, splitVersion: 2 }, false);
add("owner-split.v1", OwnerSplit, "overlapping child writers", { ...split, right: { ...right, prefix: "0" } }, true, false);
add("owner-split.v1", OwnerSplit, "missing copied row", { ...split, counts: { ...split.counts, right: 27 } }, true, false);
add("owner-split.v1", OwnerSplit, "outside shared row review", { ...split, review: { ...review, maxSharedRows: 2 } }, true, false);

// Geometry identifiers have a wider grammar than Accounts principals. This
// exact collision orders the supplementary character before the BMP code point.
const { RangePartition, RangeBinding, RangeSplit } = contracts;
const pivot = { home: 16282799 };
const early = { ...pivot, orgId: "org_💡", subject: "urn:admetos:demo:profile:37400" };
const late = { ...pivot, orgId: "org_\ue000", subject: "urn:admetos:demo:profile:35" };
const directory = { rangeVersion: 1, appId, prefix: "1", boundaries: [pivot, early, late] };
const partition = (name, boundaries, ...rest) =>
  add("range-partition.v1", RangePartition, name, { ...directory, boundaries }, ...rest);
partition("UTF-16 collision order", directory.boundaries);
partition("one writer without internal boundaries", []);
partition("incomplete range boundary", [{ ...pivot, orgId }], false);
partition("home out of bounds", [{ home: 2 ** 24 }], false);
partition("duplicate boundary", [early, early], true, false);
partition("Unicode scalar order", [late, early], true, false);
partition("boundary outside prefix", [{ home: 14 }], true, false);
partition("redundant prefix start", [{ home: 2 ** 23 }], true, false);
partition("incorrect range home", [{ ...early, home: early.home + 1 }], true, false);
partition("different product subject", [{ ...early, subject: "urn:admetos:other:profile:37400" }], true, false);

const child = (ownerId, lower, upper) => ({ ...right, ownerVersion: 2, anchorId: right.ownerId, ownerId, lower, upper });
const lower = child("44444444-4444-4444-8444-444444444444", null, pivot);
const upper = child("55555555-5555-4555-8555-555555555555", pivot, null);
const tight = child("66666666-6666-4666-8666-666666666666", pivot, late);
const rest = child("77777777-7777-4777-8777-777777777777", late, null);
const interval = (name, value, ...flags) => add("owner-binding.v2", RangeBinding, name, value, ...flags);
interval("bounded interval writer", tight);
interval("unknown writer version", { ...upper, ownerVersion: 3 }, false);
interval("writer without a bound", { ...upper, lower: null }, true, false);
interval("reversed interval", { ...tight, lower: late, upper: early }, true, false);
interval("writer repeats its anchor", { ...lower, ownerId: right.ownerId }, true, false);
interval("different anchor prefix", { ...upper, prefix: "0" }, true, false);
const intoIntervals = { splitVersion: 2, parent: right, left: lower, right: upper, review, recordedAt: time,
  cut: { at: pivot, leftRecords: 5, rightRecords: 6 }, counts: { parent: 28, shared: 3, left: 14, right: 17 } };
const again = { ...intoIntervals, parent: upper, left: tight, right: rest,
  cut: { at: late, leftRecords: 2, rightRecords: 4 }, counts: { parent: 17, shared: 3, left: 9, right: 11 } };
const transition = (name, value, ...flags) => add("owner-split.v2", RangeSplit, name, value, ...flags);
transition("prefix to home interval", intoIntervals);
transition("subdivide inside a shared home", again);
transition("unsupported interval decision", { ...again, splitVersion: 1 }, false);
transition("empty interval child", { ...again, cut: { ...again.cut, rightRecords: 0 } }, false);
transition("interval overlap", { ...again, right: { ...rest, lower: early } }, true, false);
transition("interval gap", { ...again, left: { ...tight, upper: early } }, true, false);
transition("lost inherited lower bound", { ...again, left: { ...tight, lower: null } }, true, false);
transition("interval changes tree", { ...again, left: { ...tight, treeId: left.ownerId } }, true, false);
transition("writer id used twice", { ...again, right: { ...rest, ownerId: tight.ownerId } }, true, false);
transition("pivot disagrees with both children", { ...again, cut: { ...again.cut, at: early } }, true, false);
transition("more records than child rows", { ...again, cut: { ...again.cut, leftRecords: 7 } }, true, false);
transition("interval row missing", { ...again, counts: { ...again.counts, right: 10 } }, true, false);
transition("shared interval rows over review", { ...again, review: { ...review, maxSharedRows: 2 } }, true, false);
const joinCase = (name, value, ...flags) => add("owner-join.v1", contracts.WriterJoin, name, value, ...flags);
const fresh = "88888888-8888-4888-8888-888888888888";
const nextRight = { ...right, ownerId: "99999999-9999-4999-8999-999999999999" };
const nextUpper = { ...upper, ownerId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa" };
const reunion = { joinVersion: 1, pair: { parent, left, right: nextRight }, recordedAt: time,
  target: { ...parent, ownerId: fresh, treeId: fresh },
  review: { reference: "quiet", maxRows: 21, maxSharedRows: 3, maxBytes: 4100 },
  counts: { left: 10, right: 11, shared: 3, target: 18, sourceBytes: 4100, sharedBytes: 450, targetBytes: 3650 } };
const prefixJoin = { ...reunion, pair: { parent: right, left: lower, right: nextUpper }, target: nextRight };
const innerJoin = { ...reunion, pair: { parent: upper, left: tight, right: rest }, target: nextUpper };
joinCase("two sides of a shared home", innerJoin);
joinCase("two intervals back to a prefix", prefixJoin);
joinCase("two prefix siblings to a fresh tree", reunion);
joinCase("unsupported writer join", { ...reunion, joinVersion: 2 }, false);
joinCase("join without byte approval", { ...reunion, review }, false);
joinCase("revived root", { ...reunion, target: parent }, true, false);
joinCase("reused source", { ...prefixJoin, target: { ...nextRight, ownerId: lower.ownerId } }, true, false);
joinCase("unrelated tree", { ...prefixJoin, target: { ...nextRight, treeId: left.ownerId } }, true, false);
joinCase("a different former interval", { ...innerJoin, target: { ...nextUpper, lower: early } }, true, false);
joinCase("wrong anchor", { ...innerJoin, target: { ...nextUpper, anchorId: left.ownerId } }, true, false);
joinCase("writer joins in reverse order", { ...reunion, pair: { parent, left: right, right: left } }, true, false);
joinCase("only the edge children of a wider region", { ...prefixJoin, pair: { ...prefixJoin.pair, right: rest } }, true, false);
joinCase("join exceeds input rows", { ...reunion, review: { ...reunion.review, maxRows: 20 } }, true, false);
joinCase("join exceeds shared rows", { ...reunion, review: { ...reunion.review, maxSharedRows: 2 } }, true, false);
joinCase("join exceeds byte allowance", { ...reunion, review: { ...reunion.review, maxBytes: 4099 } }, true, false);
joinCase("join omits a row", { ...reunion, counts: { ...reunion.counts, target: 17 } }, true, false);
joinCase("join omits a byte", { ...reunion, counts: { ...reunion.counts, targetBytes: 3649 } }, true, false);

add("record-receipt.v1", RecordReceipt, "committed record after restart", receipt);
add("record-receipt.v1", RecordReceipt, "version zero is not a commit", { ...receipt, version: 0 }, false);
const window = {
  windowVersion: 1, appId, domain: "production", snapshot: "immutable-sample-24",
  start: now, end: now + 60_000, layout: { geometryVersion: 1, revision: 8, depth: 0, splits: [] },
  expectedHomes: 2, maxNewSplits: 4,
  metrics: [{ name: "records", capacity: 4, expectedUnits: 8 }, { name: "calls", capacity: 3, expectedUnits: 3 }],
};
const report = {
  reportVersion: 1, windowHash: await argumentsHash({ protocol: "admetos.workload.window.v1", window }),
  prefix: "", homes: 2, units: [8, 3], peakBefore: [8, 3], peakAfter: [4, 2],
  overloadedHomes: 0, examples: [], requiredSplits: 1, splits: [""],
};
add("workload-window.v1", WorkloadWindow, "joint demand interval", window);
add("workload-window.v1", WorkloadWindow, "unknown window version", { ...window, windowVersion: 2 }, false);
add("workload-window.v1", WorkloadWindow, "two columns with the same name", { ...window, metrics: [window.metrics[0], window.metrics[0]] }, true, false);
add("workload-window.v1", WorkloadWindow, "reversed time", { ...window, end: now - 1 }, true, false);
add("workload-window.v1", WorkloadWindow, "insufficient units for claimed homes", { ...window, expectedHomes: 12 }, true, false);
add("workload-report.v1", WorkloadReport, "two complete demand columns", report);
add("workload-report.v1", WorkloadReport, "nonbinary range", { ...report, prefix: "x" }, false);
add("workload-report.v1", WorkloadReport, "a missing peak", { ...report, peakAfter: [4] }, true, false);
add("workload-report.v1", WorkloadReport, "increased peak after refinement", { ...report, peakAfter: [9, 2] }, true, false);
add("workload-report.v1", WorkloadReport, "refinement outside the covered range", { ...report, prefix: "0", splits: ["1"] }, true, false);
const { requestHash, ...incomplete } = receipt;
add("record-receipt.v1", RecordReceipt, "legacy evidence without request binding", incomplete, false);
const request = {
  protocol: "admetos.record.request.v1", orgId, subject: receipt.subject, principal: receipt.principal,
  tool: "save", argumentsHash: await argumentsHash(owner.requested), idempotencyKey: owner.operation,
  version: owner.expectedVersion + 1, ifMatch: null,
};
assert.equal(await argumentsHash(request), requestHash);
const hold = { id: "apr_" + "a".repeat(26), expiresAt: "2026-12-27T21:00:00.000Z" };
const heldRequest = {
  ...hold, orgId, subject: receipt.subject, principal: receipt.principal, tool: receipt.tool,
  argumentsHash: receipt.argumentsHash, idempotencyKey: owner.operation,
};
const binding = await contracts.recordHoldBinding(heldRequest);
assert.equal(binding, await argumentsHash({ protocol: "admetos.record.hold.v1", ...heldRequest }));
const approved = { holdVersion: 1, ...hold, binding, status: "approved" };
add("record-hold.v1", contracts.RecordHold, "status of an exact pending operation", approved);
add("record-hold.v1", contracts.RecordHold, "app result in a gateway observation", { ...approved, result: receipt }, false);
add("record-hold.v1", contracts.RecordHold, "status cannot prove a commit", { ...approved, status: "committed" }, false);
add("record-hold.v1", contracts.RecordHold, "unbound hold", { ...approved, binding: "unknown" }, false);
const position = {
  orgId, subject: receipt.subject, principal: receipt.principal, grant,
  expectedVersion: 42, nonce: "d8e90c9da01c429ebacfadd5910ab528",
};
const prepared = await contracts.preparedOperationKey(position);
add("prepared-operation-key.v1", contracts.PreparedOperationKey, "prepared record position", prepared);
add("prepared-operation-key.v1", contracts.PreparedOperationKey, "missing position digest", prepared.slice(0,40), false);
add("prepared-operation-key.v1", contracts.PreparedOperationKey, "ordinary operation key", "one", false);
add("prepared-operation-key.v1", contracts.PreparedOperationKey, "different key version", prepared.replace(".r1.", ".r2."), false);
assert.notEqual(prepared, await contracts.preparedOperationKey({ ...position, expectedVersion: 43 }));
const selection = { catalogVersion: 1, appId, names: ["read", "save"] };
const descriptors = [
  { name: "read", description: "Read • 東京", inputSchema: { type: "object" }, _meta: { "com.admetos/scopes": ["context:read"] } },
  { name: "save", inputSchema: { type: "object" }, annotations: { readOnlyHint: false } },
];
const page = { protocol: "admetos.mcp.catalog.v1", appId, tools: descriptors };
const observation = { ...selection, digest: await contracts.catalogPageDigest(appId, [...descriptors].reverse()) };
assert.equal(observation.digest, await argumentsHash(page));
add("catalog-selection.v1", contracts.CatalogSelection, "two tool names", selection);
add("catalog-selection.v1", contracts.CatalogSelection, "empty selection", { ...selection, names: [] }, false);
add("catalog-selection.v1", contracts.CatalogSelection, "duplicated tool", { ...selection, names: ["save", "save"] }, true, false);
add("catalog-selection.v1", contracts.CatalogSelection, "unsorted tool selection", { ...selection, names: ["save", "read"] }, true, false);
add("catalog-selection.v1", contracts.CatalogSelection, "platform core prefix", { ...selection, appId: "admetos" }, true, false);
add("catalog-observation.v1", contracts.CatalogObservation, "same page of two descriptions", observation);
add("catalog-observation.v1", contracts.CatalogObservation, "missing page digest", selection, false);
add("catalog-observation.v1", contracts.CatalogObservation, "unknown observation version", { ...observation, catalogVersion: 2 }, false);

{
  const idempotencyKey = "lookup-17";
  const input = { shipment: "example", checks: ["Ångström", "雪"] };
  const untrusted = { since: time, app: "demo", tool: "mail.read" };
  const name = "v1/warehouse_shipments.inspect";
  const item = { name, arguments: { input, idempotencyKey } };
  const example = (title, body, ok) => add("qualified-call.v1", contracts.QualifiedCallV1, title, body, ok);
  example("qualified key", item, true);
  example("qualified source", { name, arguments: { input, untrusted } }, true);
  example("qualified claim and both controls", { name, arguments: { input, untrusted, idempotencyKey }, mandate: "mnd_" + "a".repeat(26) }, true);
  example("qualified longest name", { ...item, name: "v1/" + "a".repeat(40) + "_" + "a".repeat(128) }, true);
  example("qualified shortest name", { ...item, name: "v1/ab_x" }, true);
  for (const [title, target] of Object.entries({
    plain: name.slice(3), unknown: "v2/warehouse_shipments.inspect", empty: "v1/ab_", platform: "v1/admetos_approval",
    nested: "v1/" + name, path: "v1/ab_tool/op", trailing: "v1/a-_x", short: "v1/a_x",
    long: "v1/" + "a".repeat(41) + "_x", overflow: "v1/ab_" + "a".repeat(129),
  })) example("qualified target " + title, { ...item, name: target }, false);
  for (const [title, args] of Object.entries({
    absent: { input }, incomplete: { idempotencyKey }, list: { input: [], idempotencyKey }, null: { input: null, idempotencyKey },
    key: { input, idempotencyKey: "not a key" }, extra: { input, idempotencyKey, other: 1 },
    incompleteLabel: { input, untrusted: { app: "demo" } }, extraLabel: { input, untrusted: { ...untrusted, other: true } },
  })) example("qualified arguments " + title, { name, arguments: args }, false);
  example("qualified unknown field", { ...item, args: {} }, false);
  example("qualified malformed mandate", { ...item, mandate: "not a mandate" }, false);
}
const inventory = {
  archiveVersion: 1, appId, orgId, snapshotId: "dec-27",
  kinds: [
    { kind: "note", is: "document", schemaVersion: 1, live: 1, deleted: 1 },
    { kind: "task", is: "work", schemaVersion: 2, live: 0, deleted: 0 },
  ],
};
const archived = [
  { subject: "urn:admetos:demo:note:alpha", version: 9, value: { text: "e\u0301\n東京" } },
  { subject: "urn:admetos:demo:note:beta", version: 2, value: null },
];
const fileBody = archived.map(row => canonicalJson(row) + "\n").join("");
const fileText = canonicalJson(inventory) + "\n" + fileBody;
const archiveHash = (data) => "sha256:" + createHash("sha256").update(data).digest("hex");
const archive = { inventory, bytes: Buffer.byteLength(fileText), digest: archiveHash(fileText), recordsDigest: archiveHash(fileBody) };
const inventoryCase = (...args) => add("record-inventory.v1", contracts.RecordInventory, ...args);
inventoryCase("closed workspace snapshot", inventory);
inventoryCase("missing snapshot identity", { ...inventory, snapshotId: "" }, false);
inventoryCase("unsupported inventory", { ...inventory, archiveVersion: 2 }, false);
inventoryCase("inventory includes access", { ...inventory, grant }, false);
inventoryCase("inventory repeated noun", { ...inventory, kinds: [inventory.kinds[0],inventory.kinds[0]] }, true, false);
inventoryCase("inventory wrong order", { ...inventory, kinds: [...inventory.kinds].reverse() }, true, false);
inventoryCase("inventory total overflow", { ...inventory, kinds: [{ ...inventory.kinds[0], deleted: Number.MAX_SAFE_INTEGER }] }, true, false);
inventoryCase("invalid archive workspace", { ...inventory, orgId: "work\nspace" }, true, false);
const archiveRow = (...args) => add("archived-record.v1", contracts.ArchivedRecord, ...args);
archiveRow("current note", archived[0]);
archiveRow("deleted note", archived[1]);
archiveRow("unwritten subject", { ...archived[1], version: 0 }, false);
archiveRow("personal state beside a record", { ...archived[0], member: "another person" }, false);
archiveRow("deletion without predecessor", { ...archived[1], version: 1 }, true, false);
archiveRow("record belonging to an overlong app name", { ...archived[0], subject: "urn:admetos:"+"a".repeat(41)+":note:a" }, false);
const archiveCase = (...args) => add("record-archive.v1", contracts.RecordArchive, ...args);
archiveCase("reviewed record file", archive);
archiveCase("missing record comparison", { ...archive, recordsDigest: "none" }, false);
archiveCase("fewer bytes than header and records", { ...archive, bytes: 2 }, true, false);
archiveCase("extra bytes in empty archive", { ...archive, inventory: { ...inventory, kinds: inventory.kinds.slice(1) } }, true, false);

{
  // Private writer transfer. Even successful shape validation cannot grant a destination permission to serve.
  const { TransferPlan, StoppedTransfer, TransferRequest, TransferReply, TransferState } = transfers;
  const part = (schema, check) => (...args) => add("writer-transfer-" + schema + ".v1", check, ...args);
  const proposal = part("plan", TransferPlan), pause = part("stop", StoppedTransfer);
  const message = part("request", TransferRequest), reply = part("reply", TransferReply), status = part("state", TransferState);
  const plan = { transferVersion: 1, parent, review, left: left.ownerId, right: right.ownerId, maxBytes: 4096 };
  const key = (...names) => JSON.stringify(["admetos", 1, ...names]);
  const record = [key("agent", appId, orgId, "agt_00000001"), "withdrawn · 東京", null, null];
  const erased = [key("member", appId, orgId, "usr_00000001"),
    JSON.stringify({ installationId: "i", role: null, teams: [], erased: true, validFrom: 1 }),
    key("person-erasure", appId), 0];
  const rows = [record,erased];
  const image = {
    rows: 2, bytes: rows.reduce((n, [k,v,q]) => n+Buffer.byteLength(k+v+(q??"")),0),
    sha256: createHash("sha256").update("admetos.writer-transfer/1\n"+rows.map(r=>JSON.stringify(r)+"\n").join("")).digest("hex"),
  };
  const counts = { parent: 2, left: 2, right: 2, shared: 2 };
  const stop = { plan, attempt: "77777777-1234-4333-8444-555555555555", stoppedAt: time, counts,
    bytes: image.bytes, sharedBytes: image.bytes, left: image, right: image };
  const decision = { ...split, counts };
  const session = createHash("sha256").update("admetos.writer-session/1\n"+canonicalJson(stop)).digest("hex");
  const to = { transferVersion: 1, slot: plan.left, session };
  const window = { after: "", through: null, limit: 512, scanned: 2, sourceBytes: image.bytes, shared: 2, image };
  const replacement = { ...to, kind: "replace", window, rows };
  const packet = { ...to, kind: "patch", window, rows: [record,1] };
  const previous = [[record[0], "old", null, null], erased];
  const references = previous.map(r => createHash("sha256").update("admetos.writer-row/1\n"+JSON.stringify(r)).digest("base64url"));
  const cursor = { after: null, scanned: 2, shared: 2, rows: 2, bytes: image.bytes, sourceBytes: image.bytes };
  const progress = { ...to, kind: "position", seeded: true, cursor };

  proposal("two independent transfer slots", plan);
  proposal("unknown transfer version", { ...plan, transferVersion: 2 }, false);
  proposal("same slot on both sides", { ...plan, right: plan.left }, true, false);
  proposal("source reused as destination", { ...plan, right: parent.ownerId }, true, false);
  pause("exact stopped transfer", stop);
  pause("stop without attempt", { ...stop, attempt: "" }, false);
  pause("stopped byte imbalance", { ...stop, sharedBytes: 1 }, true, false);
  pause("stopped image over byte cap", { ...stop, plan: { ...plan, maxBytes: 10 } }, true, false);

  pause("shared images with different content", { ...stop, right: { ...image, sha256: "1".repeat(64) } }, true, false);
  message("start transfer pass", { ...to, kind: "start" });
  message("compare entire window", { ...to, kind: "compare", window });
  message("request local fingerprints", { ...to, kind: "match", window });
  message("replace complete writer window", replacement);
  message("reuse one erasure schedule", packet);
  message("request durable transfer promise", { ...to, kind: "seal" });
  message("unknown transfer command", { ...to, kind: "serve" }, false);
  message("transfer frame too wide", { ...packet, window: { ...window, limit: 1025 } }, false);
  message("unordered local references", { ...packet, rows: [1,0] }, true, false);
  message("omitted tuple", { ...packet, rows: [record] }, true, false);
  message("schedule without time", { ...replacement, rows: [record,[...erased.slice(0,3),null]] }, true, false);
  message("reverse source window", { ...packet, window: { ...window, after: "zz", through: "a" } }, true, false);
  message("overfull source window", { ...packet, window: { ...window, scanned: 1 } }, true, false);

  message("one omitted source row without bytes", { ...packet, window: { ...window, scanned: 3 } }, true, false);
  message("extra byte in full replacement", { ...replacement, rows: [[record[0],record[1]+"!",null,null],erased] }, true, false);
  reply("writer transfer progress", progress);
  reply("prior writer fingerprints", { ...to, kind: "basis", references });
  reply("destination promise", { ...to, kind: "sealed" });
  reply("unknown promise status", { ...to, kind: "ready" }, false);
  reply("inconsistent copy position", { ...progress, cursor: { ...cursor, scanned: 0 } }, true, false);
  reply("all rows without all bytes", { ...progress, cursor: { ...cursor, bytes: image.bytes-1 } }, true, false);
  reply("repeated previous tuple", { ...to, kind: "basis", references: [references[0],references[0]] }, true, false);
  status("writer still active", { state: "active", binding: parent });
  status("writer temporarily stopped", { state: "stopped", transfer: stop });
  status("writer transfer committed", { state: "committed", transfer: stop, decision });
  status("different well-formed transfer attempt", { state: "committed", decision, transfer: {
    ...stop, attempt: "88888888-1234-4333-8444-555555555555" } });
  status("separate local writer retirement", { state: "retired", decision });
  status("commit without retained transfer", { state: "committed", decision }, false);
  status("committed under different review", { state: "committed", transfer: stop,
    decision: { ...decision, review: { ...review, reference: "other" } } }, true, false);
  status("committed to a different file", { state: "committed", transfer: stop,
    decision: { ...decision, right: { ...right, ownerId: "88888888-1234-4333-8444-555555555555" } } }, true, false);
}

const meter = [];
const normalized = [];
{
  const agentId = "agt_example01", holdId = "hld_" + "a".repeat(24), price = "report.rows";
  const envelope = { meterVersion: 1, appId, orgId, agentId };
  const usage = { kind: "usage", meter: price, micros: 1000, quantity: "1.00", idempotencyKey: "report.1" };
  const hold = { kind: "hold", meter: price, credits: 4, idempotencyKey: "report.2" };
  const capture = { kind: "capture", holdId, micros: 1000, idempotencyKey: "report.3" };
  const release = { kind: "release", holdId };
  const inCredits = ({micros, ...action}) => ({...action, credits: micros / 1000});
  const entry = { id: "led_" + "d".repeat(24), micros: 1000, meter: price, at: time, quantity: "1.00", agentId, holdId: null };
  const view = { id: holdId, amountMicros: 4000, capturedMicros: 2000, remainingMicros: 2000, state: "open",
    expiresAt: new Date(now + 900_000).toISOString(), meter: price, agentId };
  const charge = { state: "recorded", kind: "usage", entry };
  const reserved = { state: "recorded", kind: "hold", hold: view };
  const part = { state: "recorded", kind: "capture", entry: { ...entry, holdId, quantity: null }, hold: view };
  const released = { ...view, state: "released", remainingMicros: 0 };
  const req = (...args) => add("meter-request.v1", meters.MeterRequest, ...args);
  const ans = (...args) => add("meter-reply.v1", meters.MeterReply, ...args);
  const deny = (...args) => add("meter-refusal.v1", meters.MeterRefusal, ...args);
  const raw = (action) => ({ ...envelope, action });
  for (const op of [usage, hold, capture, release]) req("meter " + op.kind, raw(op));
  req("direct product billing", { ...raw(usage), agentId: null });
  req("explicit shorter reservation", raw({ ...hold, ttlSeconds: 30 }));
  req("final capture in credits", raw({ ...inCredits(capture), final: true }));
  req("one amount unit per operation", raw({ ...usage, credits: 1 }), false);
  req("explicit actor or null", { ...raw(usage), agentId: undefined }, false);
  req("only exact decimal quantities", raw({ ...usage, quantity: 1 }), false);
  req("positive integral micros", raw({ ...capture, micros: 0.5 }), false);
  req("unknown meter version", { ...raw(usage), meterVersion: 2 }, false);
  req("no key on a release", raw({ ...release, idempotencyKey: usage.idempotencyKey }), false);
  req("one actor on the envelope", raw({ ...usage, agentId }), false);
  req("hold id has a fixed alphabet", raw({ ...release, holdId: "other" }), false);
  for (const op of [hold, capture]) normalized.push(["normalized meter " + op.kind, ["admetos.meter.v1", meters.MeterRequest.parse(raw(op))]]);
  const reply = async (op, observation) => ({ meterVersion: 1,
    binding: await meters.meterBinding(meters.MeterRequest.parse(raw(op))), observation });
  ans("charge receipt", await reply(usage, charge));
  ans("reservation receipt", await reply(hold, reserved));
  ans("partial charge receipt", await reply(capture, part));
  ans("charge outlives reservation", await reply(capture, { ...part, hold: released }));
  ans("current released amount", await reply(release, { state: "current", hold: released }));
  ans("unseen at read", await reply(usage, { state: "unseen" }));
  ans("occupied meter key", await reply(usage, { state: "conflict" }));
  ans("receipts omit balances", await reply(usage, { ...charge, balance: 1 }), false);
  ans("capture needs the entry id", await reply(capture, { ...part, entry: undefined }), false);
  ans("reply needs binding", { meterVersion: 1, observation: charge }, false);
  for (const [label, edit] of [
    ["open hold does not balance", { remainingMicros: 1999 }],
    ["closed hold with funds", { state: "released" }],
    ["hold with no capture marked captured", { state: "captured", capturedMicros: 0, remainingMicros: 0 }],
    ["fully captured amount marked expired", { state: "expired", capturedMicros: 4000, remainingMicros: 0 }],
    ["overdrawn reservation", { state: "captured", capturedMicros: 4001, remainingMicros: 0 }],
  ]) ans(label, await reply(hold, { ...reserved, hold: { ...view, ...edit } }), true, false);
  const binding = await meters.meterBinding(meters.MeterRequest.parse(raw(usage)));
  const refusal = { meterVersion: 1, binding, error: "insufficient_funds" };
  deny("bound refusal", refusal);
  deny("not a business refusal", { ...refusal, error: "forbidden" }, false);
  deny("no payment instructions", { ...refusal, payment: {} }, false);
  // These are individually well-formed. Check the response against the request too.
  const check = async (name, action, response, matches, status = 200) => {
    const request = raw(action), parsed = meters.MeterRequest.parse(request);
    const r = "error" in response ? meters.MeterRefusal.parse(response) : meters.MeterReply.parse(response);
    const valid = r.binding === await meters.meterBinding(parsed) &&
      ("error" in r ? meters.meterRefusalMatches(parsed.action, r.error, status) : meters.meterMatches(parsed, r.observation));
    assert.equal(valid, matches, name);
    meter.push({ name, request, response, status, matches });
  };
  for (const [op, observation] of [[usage, charge], [hold, reserved], [capture, part], [release, {state:"current", hold:released}]]) {
    await check("matching " + op.kind, op, await reply(op, observation), true);
  }
  await check("later release", capture, await reply(capture, { ...part, hold: released }), true);
  await check("same price in credits", inCredits(usage), await reply(usage, charge), false);
  await check("changed count", usage, await reply(usage, { ...charge, entry: { ...entry, quantity: "1" } }), false);
  await check("different agent", usage, await reply(usage, { ...charge, entry: { ...entry, agentId: null } }), false);
  await check("another entry", capture, await reply(capture, { ...part, entry: { ...part.entry, holdId: null } }), false);
  await check("different meter", hold, await reply(hold, { ...reserved, hold: { ...view, meter: "other" } }), false);
  await check("wrong total", hold, await reply(hold, { ...reserved, hold: { ...view, amountMicros: 5000, remainingMicros: 3000 } }), false);
  await check("unkeyed cannot conflict", release, await reply(release, {state:"conflict"}), false);
  const final = { ...capture, final: true };
  await check("final closes hold", final, await reply(final, part), false);
  await check("insufficient funds for usage", usage, refusal, true, 402);
  await check("unrelated refusal", hold, refusal, false, 402);
  await check("wrong status", usage, refusal, false, 409);
  await check("wrong action for denial", usage, { ...refusal, error: "hold_not_open" }, false, 409);
}
{
  const example = (title, body, ok) => add("approval-observation.v1", contracts.ApprovalObservation, "observation " + title, body, ok);
  const fields = {
    observationVersion: 1, ...hold, tool: "warehouse_shipments.inspect",
    argumentsHash: await argumentsHash({ order: "sample" }), traceId: "4".repeat(32),
  };
  const role = { count: 1, approvers: ["person"], role: "admin" };
  const approvals = { given: 1, needed: [role] };
  const pending = { ...fields, status: "pending", approvals: { ...approvals, given: 0 } };
  const resultHash = await argumentsHash({ written: true });
  example("pending", pending, true);
  example("approved", { ...fields, status: "approved", approvals }, true);
  for (const status of ["executed", "failed"]) {
    example(status, { ...fields, status, resultHash, resultKept: status === "executed" }, true);
  }
  for (const status of [
    "running", "interrupted", "denied", "expired", "policy_denied", "policy_changed",
    "app_unavailable", "ended", "mismatch", "unknown", "unavailable",
  ]) example(status, { ...fields, status }, true);
  for (const [title, patch] of Object.entries({
    future: { observationVersion: 2 }, receipt: { status: "committed" }, wrapper: { tool: "admetos_call" },
    short: { tool: "a_x" }, path: { tool: "v1/warehouse_shipments.inspect" }, id: { id: "other" },
    trace: { traceId: "0".repeat(32) }, hash: { argumentsHash: "unknown" }, deadline: { expiresAt: "tomorrow" },
    private: { arguments: {} }, output: { structuredContent: {} }, note: { note: "example" },
    identity: { approvals: { ...approvals, votes: [] } }, voters: { approvals: { ...approvals, given: 51 } },
    empty: { approvals: { ...approvals, needed: [] } },
    count: { approvals: { ...approvals, needed: [{ ...role, count: 0 }] } },
    teams: { approvals: { ...approvals, needed: [{ ...role, team: "example" }] } },
    role: { approvals: { ...approvals, needed: [{ ...role, role: "other" }] } },
    finished: { status: "executed", resultKept: true, resultHash }, extra: { resultKept: false },
  })) example("reject " + title, { ...pending, ...patch }, false);
  example("reject missing approvals", { ...fields, status: "approved" }, false);
  example("reject missing result hash", { ...fields, status: "executed", resultKept: false }, false);
  example("reject missing retention flag", { ...fields, status: "failed", resultHash }, false);
  example("reject app message", { ...fields, status: "denied", error_description: "example" }, false);
  example("reject inferred result", { ...fields, status: "interrupted", resultHash, resultKept: true }, false);
}
const json = [];
for (const [name, value] of [
  ...normalized,
  ["argument snapshot", owner.requested],
  ["record request", request],
  ["catalog page", page],
  ["held record binding", { protocol: "admetos.record.hold.v1", ...heldRequest }],
  ["prepared position", { protocol: "admetos.record.position.v1", ...position }],
  ["fleet binding", { protocol: "admetos.fleet.window.v1", window: fleet }],
  ["private principal query", query],
  ["JSON scalar spelling", [null, true, false, 1e-7, 0.000001, 1.2, 1e21, 9007199254740991]],
  ["UTF-16 property order", { "\ue000": "BMP", "𐀀": "supplementary", a: { z: 1, é: 2 } }],
  ["escaping and distinct normalization", ["é", "e\u0301", "𝄞", "\n\t\r", '"', "\\", "\u0000"]],
  ["ordered values", { z: [3, 2, 1], a: { b: false, a: "東京" } }],
]) {
  json.push({ name, value, canonical: canonicalJson(value), digest: await argumentsHash(value) });
}
const content = {
  fixtureVersion: 1, contracts: tests, json, meter,
  placement: read("packages/sdk/test/fixtures/geometry-v1.json"),
};
const path = new URL("docs/sdk/v1/interop.json", root);
const body = JSON.stringify(content, null, 2) + "\n";
if (process.argv[2] === "--check") {
  assert.equal(readFileSync(path, "utf8"), body, "Wire examples changed. Review the protocol and version first.");
} else if (process.argv[2] === "--write") {
  writeFileSync(path, body);
} else throw new Error("Specify --check or --write");
console.log("Verified", tests.length, "wire examples,", json.length, "canonical JSON cases and", content.placement.length, "placement vectors.");
