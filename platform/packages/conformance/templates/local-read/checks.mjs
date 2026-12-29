import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  TEST_AGENT, TEST_MCP_OTHER_ORG_ID, TEST_ORG, verifyMcpDiscovery, verifyMcpPilotIsolation, verifyMcpReadRedemptions,
} from "@admetos/conformance";
import { MCP_READ_REDEMPTIONS_SQL, sqliteMcpReadRedemptions } from "@admetos/sdk/mcp";
import { definitions, localStore, service, subject } from "./product.mjs";

const { manifest, listing } = definitions();
const issuer = "https://accounts.example.invalid";
const orgs = [TEST_ORG.id, TEST_MCP_OTHER_ORG_ID];
test("an independent ticket primary permits one metered read per credential", async t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  if (typeof db.isTransaction !== "boolean") return t.skip("Metered reads require node:sqlite transaction state");
  db.exec(MCP_READ_REDEMPTIONS_SQL);
  const port = sqliteMcpReadRedemptions(db);
  db.exec("begin");
  assert.equal(await port.redeem("sha256:" + "f".repeat(64), Math.floor(Date.now() / 1000) + 30), false);
  db.exec("rollback");
  const report = await verifyMcpReadRedemptions({ open: () => sqliteMcpReadRedemptions(db) });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.unique, 34);
});
const callers = [
  { kind: "person", subject: "usr_test0001", clientId: "local-conformance", role: "owner" },
  { kind: "agent", subject: TEST_AGENT.id, clientId: "govern", role: "agent" },
];
const cases = [
  ...["owner", "admin", "member"].map(role => ({ principal: "person", role })),
  { principal: "agent" },
].map(actor => ({
  ...actor, tool: "get_record", arguments: { id: "one" }, expected: { title: "Here" },
  deniedArguments: { id: "hidden" }, other: { access: "allow", expected: { title: "There" } },
}));

function storeFor(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec(readFileSync(new URL("./schema.sql", import.meta.url), "utf8"));
  orgs.forEach((orgId, i) => {
    const workspaceId = "workspace-" + i;
    db.prepare("INSERT INTO workspace_links VALUES (?,?,?,?)").run(issuer, manifest.id, orgId, workspaceId);
    for (const id of ["one", "hidden", "admin"]) {
      db.prepare("INSERT INTO records VALUES (?,?,?)").run(workspaceId, id, i ? "There" : "Here");
    }
    for (const { kind, subject, clientId, role } of callers) {
      const actor = "local-" + kind;
      const grant = "grant-" + kind + i;
      db.prepare("INSERT INTO actor_links VALUES (?,?,?,?)").run(workspaceId, kind, subject, actor);
      db.prepare(`INSERT INTO local_links
        (grant_id,issuer,app_id,org_id,kind,subject,client_id,workspace_id,actor_id,role,active,get_record)
        VALUES (?,?,?,?,?,?,?,?,?,?,1,1)`)
        .run(grant, issuer, manifest.id, orgId, kind, subject, clientId, workspaceId, actor, role);
      db.prepare("INSERT INTO record_access VALUES (?,?,?,0)").run(grant, workspaceId, "one");
      db.prepare("INSERT INTO record_access VALUES (?,?,?,1)").run(grant, workspaceId, "admin");
    }
  });
  return db;
}

test("signed discovery uses the reviewed manifest and current local links", async t => {
  const db = storeFor(t);
  const result = await verifyMcpDiscovery({
    manifest, listing, create: keys => service({ db, ...keys }),
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.pairs, 2);
});

test("the same subject and record id stay separate for all four callers across revocation", async t => {
  const result = await verifyMcpPilotIsolation({
    manifest, listing, cases,
    create() {
      const db = storeFor(t);
      return {
        ...subject(localStore(db)),
        revoke() {
          db.prepare("UPDATE local_links SET active = 0, revision = revision + 1 WHERE org_id = ?").run(TEST_ORG.id);
        },
      };
    },
  });
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(result.executions, 20);
  assert.equal(result.denials, 8);
});

test("the record query rechecks current permission, revision, actor and role after authorization", async t => {
  const db = storeFor(t);
  const store = localStore(db);
  const signal = new AbortController().signal;
  const key = {
    issuer, appId: manifest.id, orgId: TEST_ORG.id, kind: "person",
    subject: callers[0].subject, clientId: callers[0].clientId,
  };
  for (const field of Object.keys(key)) {
    assert.equal(await store.lookup({ ...key, [field]: "different" }, signal), null);
  }
  const link = await store.lookup(key, signal);
  const { workspaceId, actorId, grantId, revision, role } = link;
  const ctx = { workspaceId, actorId, grantId, revision, role, kind: "person", signal, tool: "get_record" };
  const input = { id: "one" };
  assert.equal(await store.authorize(ctx, input), true);
  assert.equal((await store.query(ctx, input)).value.title, "Here");
  for (const change of [
    { workspaceId: "workspace-1" }, { actorId: "local-agent" }, { grantId: "grant-person1" },
    { kind: "agent" }, { revision: "4" },
  ]) assert.equal(await store.query({ ...ctx, ...change }, input), null);
  assert.equal(await store.authorize(ctx, { id: "admin" }), true);
  assert.equal(await store.query({ ...ctx, role: "member" }, { id: "admin" }), null);
  assert.equal(await store.authorize(ctx, { id: "hidden" }), false);
  assert.equal(await store.query(ctx, { id: "hidden" }), null);
  const remove = db.prepare("DELETE FROM record_access WHERE grant_id = ? AND record_id = 'one'");
  remove.run(grantId);
  assert.equal(await store.query(ctx, input), null);
  db.prepare("INSERT INTO record_access VALUES (?,?,?,0)").run(grantId, workspaceId, "one");
  assert.equal(await store.query(ctx, input), null);
  const current = await store.lookup(key, signal);
  assert.equal(Number(current.revision), Number(revision) + 2);
  const renewed = { ...ctx, revision: current.revision };
  assert.equal(await store.authorize(renewed, input), true);
  db.prepare("UPDATE local_links SET get_record = 0, revision = revision + 1 WHERE grant_id = ?").run(grantId);
  assert.equal(await store.query(renewed, input), null);
  assert.equal(await store.lookup(key, signal), null);
});

test("storage refuses cross-workspace grants, duplicate links, revision rollback and identity changes", t => {
  const db = storeFor(t);
  for (const sql of [
    "INSERT INTO record_access VALUES ('grant-person0','workspace-1','hidden',0)",
    "UPDATE local_links SET active = 0",
    "UPDATE local_links SET revision = revision - 1",
    "UPDATE local_links SET subject = 'other', revision = revision + 1",
    "DELETE FROM local_links",
    "UPDATE record_access SET admin_only = 0",
    "INSERT INTO local_links SELECT * FROM local_links LIMIT 1",
    "INSERT OR REPLACE INTO local_links SELECT * FROM local_links LIMIT 1",
  ]) assert.throws(() => db.exec(sql));
  db.exec("UPDATE local_links SET membership_version = 9, revision = revision + 1 WHERE kind = 'person'");
  assert.throws(() => db.exec("UPDATE local_links SET membership_version = 8, revision = revision + 1 WHERE kind = 'person'"));
  assert.equal(db.prepare("PRAGMA foreign_key_check").all().length, 0);
  db.exec("PRAGMA recursive_triggers = OFF");
  assert.throws(() => localStore(db));
});

test("permission paths use indexed lookups, including record access", t => {
  const db = storeFor(t);
  const plans = [];
  localStore({
    prepare(sql) {
      if (/^\s*SELECT/.test(sql)) {
        const plan = db.prepare("EXPLAIN QUERY PLAN " + sql).all(...Array(sql.split("?").length - 1).fill(null));
        plans.push(plan.map(r => r.detail));
      }
      return db.prepare(sql);
    },
  });
  assert.equal(plans.length, 3);
  for (const plan of plans) {
    assert.ok(plan.every(step => /^SEARCH /.test(step)), JSON.stringify(plan));
  }
  assert.deepEqual(plans.map(plan => plan.length), [1, 3, 3]);
});

test("all finite link, role and record combinations agree before and during the SQLite read", async t => {
  const db = storeFor(t);
  const store = localStore(db);
  const signal = AbortSignal.timeout(30_000);
  const observed = [];
  let checks = 0;
  for (let state = 0; state < 16; state++) {
    const active = !!(state & 1), enabled = !!(state & 2);
    const access = !!(state & 4), ceiling = (state & 8) ? "owner" : "member";
    db.prepare(`UPDATE local_links SET active = ?, get_record = ?,
      role = CASE WHEN kind = 'person' THEN ? ELSE 'agent' END, revision = revision + 1`)
      .run(+active, +enabled, ceiling);
    db.exec("DELETE FROM record_access");
    if (access) db.exec(`INSERT INTO record_access
      SELECT l.grant_id,l.workspace_id,r.record_id,r.record_id = 'admin'
        FROM local_links l JOIN records r ON r.workspace_id = l.workspace_id
       WHERE r.record_id != 'hidden'`);
    for (const grantKind of ["person", "agent"]) for (const grantOrg of [0, 1]) {
      const grantId = "grant-" + grantKind + grantOrg;
      const current = db.prepare("SELECT revision FROM local_links WHERE grant_id = ?").get(grantId).revision;
      for (const org of [0, 1]) for (const actor of ["person", "agent"]) for (const kind of ["person", "agent"])
      for (const revision of [current - 1, current]) for (const tool of ["other", "get_record"])
      for (const role of ["member", "admin", "owner", "agent"]) for (const id of ["one", "admin", "hidden", "unknown"]) {
        const workspaceId = "workspace-" + org, actorId = "local-" + actor;
        const context = { workspaceId, actorId, grantId, revision: String(revision), kind, role, tool, signal };
        const identity = grantOrg === org && grantKind === kind && actor === kind;
        const roles = kind === "agent" ? ["agent"] : ceiling === "owner" ? ["member", "admin", "owner"] : ["member"];
        const record = id === "one" || (id === "admin" && ["admin", "owner"].includes(role));
        const expected = active && enabled && access && identity && roles.includes(role) &&
          revision === current && tool === "get_record" && record;
        const admitted = await store.authorize(context, { id });
        const reply = await store.query(context, { id });
        if (admitted !== expected || (reply !== null) !== expected) assert.fail("Decision mismatch at " + checks);
        if (reply) {
          assert.deepEqual(reply, { source: { grantId, workspaceId, actorId, revision: String(current), tool, granted: true },
            value: { title: org ? "There" : "Here" } });
          observed.push(checks);
        }
        checks++;
      }
    }
  }
  assert.equal(checks, 32768);
  assert.equal(observed.length, 16);
  if (process.env.MCP_LOCAL_AUDIT === "1") {
    console.log("MCP_LOCAL_MATRIX " + JSON.stringify({ checks, observed }));
  }
});
