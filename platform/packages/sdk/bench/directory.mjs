// Closed, deterministic access sample. Local adapters and synthetic identities only.
// No time-based performance claims. Each question and answer crosses a JSON boundary.
import { strict as assert } from "node:assert";
import { toolAction, ObjectUrn } from "@admetos/contracts";
import { defineApp, z, SDK_VERSION } from "@admetos/sdk/app";
import { geometry } from "@admetos/sdk/geometry";
import { lifecycle, principalHome } from "@admetos/sdk/lifecycle";
import { memoryStore } from "@admetos/sdk/storage";

const members = 10_000;
const size = 64;
const visits = 4;
const orgId = "org_example1";
const scopes = ["openid", "context:read"];
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: "demo", name: "Demo", description: "Roster comparison",
    homepage: "https://demo.example", publisher: { name: "Demo", url: "https://demo.example" },
    auth: { redirectUris: ["https://demo.example/callback"], scopes, agents: { scopes: ["context:read"] } },
    mcp: { url: "https://demo.example/mcp" },
    objects: [{ kind: "profile", is: "document", url: "https://demo.example/profiles/{id}" }],
    events: { publishes: [], subscribes: [] },
  },
  tools: {
    read: {
      description: "Read one profile", scopes: ["context:read"], agents: true,
      input: z.strictObject({ urn: ObjectUrn }), output: z.strictObject({ name: z.string() }),
      policy: { effect: "read", target: { argument: "urn" } },
    },
  },
});

const registry = lifecycle(app);
const root = memoryStore();
root.transaction((tx) => registry.install(tx, { orgId, accountsId: "ins_example", scopes, expectedRevision: 0 }));
const roster = Array.from({ length: size }, () => memoryStore());
const owners = Array.from({ length: size }, () => memoryStore());
const shard = (home) => Number.parseInt(home.slice(3), 16) >>> 18;
function refresh() {
  const snapshot = root.transaction((tx) => registry.snapshot(tx, orgId, 60_000));
  for (const db of [...roster, ...owners]) assert(db.transaction((tx) => registry.applySnapshot(tx, orgId, snapshot)));
}
refresh();
function actor(i) {
  const suffix = String(i).padStart(8, "0");
  return i % 2 === 0 ? { kind: "agent", id: "agt_" + suffix, role: "agent" }
    : { kind: "person", id: "usr_" + suffix, role: "member", membershipVersion: 1 };
}

const address = (actor) => principalHome(app.manifest.id, orgId, actor);
const load = Array(size).fill(0);
for (let i = 0; i < members; i++) {
  const a = actor(i);
  const at = shard(address(a));
  assert(roster[at].transaction((tx) => a.kind === "agent" ? registry.admitAgent(tx, orgId, a.id)
    : registry.enroll(tx, { orgId, userId: a.id, role: a.role, membershipVersion: a.membershipVersion })));
  load[at]++;
}

// Pick one real record in each of the 64 fixed record partitions.
const g = geometry();
const actions = new Map();
for (let n = 0; actions.size < size && n < 10_000; n++) {
  const urn = "urn:admetos:demo:profile:" + n;
  const at = g.route(orgId, urn).home >>> 18;
  if (!actions.has(at)) actions.set(at, await toolAction("demo", "read", app.manifest.mcp.tools[0], { urn }));
}
assert.equal(actions.size, size);
const wire = (data) => JSON.parse(JSON.stringify(data));
const lookups = new Map();
const services = owners.map((store) => registry.directory({
  store, maxAgeMs: 5000,
  async check(home, question, signal) {
    assert(!JSON.stringify(question).includes("urn:admetos:"));
    lookups.set(home, (lookups.get(home) ?? 0) + 1);
    assert.equal(address(question.actor), home);
    return wire(await registry.checkPrincipal(roster[shard(home)], home, wire(question), signal));
  },
  permit: (_tx, { action }) => action.tool === "read",
}));

async function visit(index, record) {
  const controller = new AbortController();
  const now = Math.floor(Date.now() / 1000);
  const a = actor(index);
  const request = {
    signal: controller.signal, appId: app.manifest.id, action: actions.get(record),
    principal: { ...a, issuedAt: now, expiresAt: now + 300, scopes: ["context:read"], delegation: [],
      org: { id: orgId, slug: "acme" } },
  };
  const directory = roster[shard(address(a))];
  const baseline = directory.transaction((tx) => registry.authorize(tx, request));
  assert(baseline);
  const service = services[record];
  const result = await service.authorize(request);
  assert.deepEqual(result, baseline);
  const held = () => owners[record].transaction((tx) => service.current(tx, request));
  assert.deepEqual(held(), baseline);
  controller.abort();
  assert.equal(held(), null);
}

for (let i = 0; i < members; i++) {
  if (i % 1000 === 0) refresh();
  for (let j = 0; j < visits; j++) await visit(i, (i + j * 17) % size);
}
const rows = (stores) => stores.reduce((n, store) => n + store.stats().rows - 1, 0);
const total = [...lookups.values()].reduce((n, k) => n + k, 0);
assert.equal(total, members * visits);
assert.equal(rows(roster), members);
assert.equal(rows(owners), 0);
const regular = { lookups: total, distinctHomes: lookups.size, peakHome: Math.max(...lookups.values()) };
lookups.clear();
refresh();
const repeated = 1000;
for (let i = 0; i < repeated; i++) await visit(0, i % size);
assert.equal(lookups.size, 1);
assert.equal(lookups.get(address(actor(0))), repeated);
assert.equal(rows(owners), 0);

console.log(JSON.stringify({
  experiment: 1, sdk: SDK_VERSION, node: process.version, members, people: members / 2, agents: members / 2,
  rosterPartitions: size, recordPartitions: size, visits, regular,
  rosterRows: rows(roster), minRows: Math.min(...load), maxRows: Math.max(...load),
  membershipRowsAtRecordOwners: rows(owners), installationRows: size * 2 + 1,
  fullReplicaRowsCalculated: members * size,
  counterexample: { repeated, distinctHomes: lookups.size, peakHome: Math.max(...lookups.values()) },
}, null, 2));
