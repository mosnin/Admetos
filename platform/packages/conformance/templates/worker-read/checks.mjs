import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import assert from "node:assert/strict";
import { test } from "node:test";
import { MCP_ACCESS_KEY_CLIENT } from "@admetos/contracts";
import { d1McpReadRedemptions } from "@admetos/sdk/mcp";
import {
  TEST_ORG, TEST_MCP_OTHER_ORG_ID, verifyMcpDiscovery, verifyMcpPilotIsolation, verifyMcpReadRedemptions,
} from "@admetos/conformance";
import { definitions, localStore, service, subject } from "./product.mjs";
import worker from "./worker.mjs";
import { issuer as pin } from "./issuer.mjs";

const { manifest, listing } = definitions();
const issuer = "https://accounts.example.invalid";
const remote = "usr_test0001";

// In-memory SQLite for the standalone tests. Require a separate primary
// session for each read. Drain the insert before reporting redemption.
function database(t, client = MCP_ACCESS_KEY_CLIENT) {
  const raw = new DatabaseSync(":memory:");
  t.after(() => raw.close());
  raw.exec("PRAGMA foreign_keys=ON; PRAGMA recursive_triggers=OFF");
  for (const file of ["0001_records", "0002_redemptions"]) {
    raw.exec(readFileSync(new URL("./migrations/" + file + ".sql", import.meta.url), "utf8"));
  }
  const statement = sql => ({
    bind(...args) {
      return { async first() {
        const rows = raw.prepare(sql).all(...args);
        assert.ok(rows.length <= 1);
        return rows[0] ?? null;
      } };
    },
  });
  const reads = [];
  const db = {
    prepare(sql) {
      assert.match(sql, /^insert into admetos_mcp_read_redemptions/i);
      return statement(sql);
    },
    withSession(start) {
      assert.equal(start, "first-primary");
      let used = false;
      return { prepare(sql) {
        assert.match(sql, /^\s*select/i);
        assert.equal(used, false);
        used = true;
        reads.push(sql);
        return statement(sql);
      } };
    },
  };
  for (const [i, org] of [TEST_ORG.id, TEST_MCP_OTHER_ORG_ID].entries()) {
    const workspace = "workspace-" + i;
    raw.prepare("insert into workspace_links values (?,?,?,?)").run(issuer, manifest.id, org, workspace);
    raw.prepare("insert into actor_links values (?,'person',?,'person-1')").run(workspace, remote);
    raw.prepare(`insert into local_links (grant_id,issuer,app_id,org_id,kind,subject,client_id,
      workspace_id,actor_id,role,active,get_record) values (?,?,?,?,'person',?,?,?,'person-1','owner',1,1)`)
      .run("grant-" + i, issuer, manifest.id, org, remote, client, workspace);
    for (const id of ["one", "hidden", "admin"]) {
      raw.prepare("insert into records values (?,?,?)").run(workspace, id, i ? "There" : "Here");
      if (id !== "hidden") raw.prepare("insert into record_access values (?,?,?,?)")
        .run("grant-" + i, workspace, id, Number(id === "admin"));
    }
  }
  return { db, raw, reads };
}

test("a private POST requires the reviewed issuer and a delegated token before product reads", async t => {
  const { db, reads } = database(t);
  const env = { DB: db, ISSUER: pin };
  const run = (origin, init, bindings = env) => worker.fetch(new Request(origin, init), bindings);
  const url = manifest.mcp.url;
  const post = { method: "POST" };
  assert.equal((await run(url, post, { ...env, ISSUER: pin + "/" })).status, 503);
  assert.equal((await run(url, post, { ISSUER: pin })).status, 503);
  assert.equal((await run(url + "?id=1", post)).status, 404);
  assert.equal((await run(url, {})).status, 405);
  assert.equal((await run(url, { ...post, headers: { origin: manifest.homepage } })).status, 403);
  const missing = await run(url, post);
  assert.equal(missing.status, 401);
  assert.equal(missing.headers.get("cache-control"), "no-store");
  assert.equal(reads.length, 0);
});

test("signed discovery returns only the reviewed read for a linked person", async t => {
  const { db } = database(t, "local-conformance");
  const report = await verifyMcpDiscovery({ manifest, listing, create: keys => service({ db, ...keys }) });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.pairs, 1);
});

test("the same actor and record are scoped to one workspace even after revocation", async t => {
  const report = await verifyMcpPilotIsolation({
    manifest, listing,
    cases: ["owner", "admin", "member"].map(role => ({
      principal: "person", role, tool: "get_record", arguments: { id: "one" }, expected: { title: "Here" },
      deniedArguments: { id: "hidden" }, other: { access: "allow", expected: { title: "There" } },
    })),
    create() {
      const { db, raw } = database(t);
      return {
        ...subject(localStore(db)),
        revoke() { raw.exec("update local_links set active=0, revision=revision+1 where grant_id='grant-0'"); },
      };
    },
  });
  assert.equal(report.ok, true, JSON.stringify(report));
  assert.equal(report.executions, 15);
  assert.equal(report.denials, 18);
});

test("an independent ticket ledger refuses repeated redemption", async t => {
  const { db } = database(t);
  const report = await verifyMcpReadRedemptions({ open: () => d1McpReadRedemptions(db) });
  assert.equal(report.ok, true, JSON.stringify(report));
});

test("authorization and delivery both require a current indexed grant", async t => {
  const { db, raw, reads } = database(t);
  const store = localStore(db);
  const signal = AbortSignal.timeout(5000);
  const key = { issuer, appId: manifest.id, orgId: TEST_ORG.id, kind: "person", subject: remote, clientId: MCP_ACCESS_KEY_CLIENT };
  const row = await store.lookup(key, signal);
  assert.equal(row.workspaceId, "workspace-0");
  const { grantId, workspaceId, actorId, revision } = row;
  const ctx = { grantId, workspaceId, actorId, revision, kind: "person", role: "member", signal, tool: "get_record" };
  assert.equal(await store.authorize(ctx, { id: "admin" }), false);
  const args = { id: "one" };
  assert.equal(await store.authorize(ctx, args), true);
  assert.equal((await store.query(ctx, args)).value.title, "Here");
  raw.exec("delete from record_access where grant_id='grant-0' and record_id='one'");
  assert.equal(await store.query(ctx, args), null);
  raw.exec("insert into record_access values ('grant-0','workspace-0','one',0)");
  assert.equal(await store.query(ctx, args), null);
  assert.throws(() => raw.exec("insert or replace into local_links select * from local_links"));
  assert.throws(() => raw.exec("update local_links set actor_id='new',revision=revision+1"));
  assert.throws(() => raw.exec("delete from local_links"));
  assert.equal(raw.prepare("pragma foreign_key_check").all().length, 0);
  assert.equal(new Set(reads).size, 3);
  for (const sql of new Set(reads)) {
    const plan = raw.prepare("explain query plan " + sql).all(...Array(sql.split("?").length - 1).fill(null));
    assert.ok(plan.every(row => row.detail.startsWith("SEARCH ")));
  }
});
