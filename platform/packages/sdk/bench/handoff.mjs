// Offline subdivision of dedicated record owners. Synthetic local files only.
// Run with bash scripts/sdk-handoff.sh from platform/. No remote calls.
import { strict as assert } from "node:assert";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { ObjectUrn, ACCOUNTS_EVENT_TYPES, accountsUrn, toolAction } from "@admetos/contracts";
import { defineApp, SDK_VERSION, z } from "@admetos/sdk/app";
import { createEvent } from "@admetos/sdk/events";
import { geometry } from "@admetos/sdk/geometry";
import { lifecycle } from "@admetos/sdk/lifecycle";
import { outbox } from "@admetos/sdk/outbox";
import { initializeOwner, ownerDecision, ownerIndex, openOwner, OwnerUnavailable, splitOwner } from "@admetos/sdk/owners";
import { records } from "@admetos/sdk/records";

const orgId = "org_example1", user = "usr_example1", erased = "usr_revoked1", agentId = "agt_revoked1";
const scopes = ["openid", "context:read", "context:write", "events:publish"];
const schema = z.strictObject({ title: z.string() });
const target = { argument: "urn" };
const app = defineApp({
  manifest: {
    manifestVersion: 1, id: "demo", name: "Demo", description: "Local writer migration",
    homepage: "https://demo.example", publisher: { name: "Demo", url: "https://demo.example" },
    auth: { redirectUris: ["https://demo.example/cb"], scopes, agents: { scopes: ["context:read"] } },
    mcp: { url: "https://demo.example/mcp" },
    objects: [{ kind: "profile", is: "document", url: "https://demo.example/profiles/{id}" }],
    events: { publishes: [{ type: "com.admetos.demo.profile.changed" }], subscribes: [] },
  },
  tools: {
    save: {
      description: "Save one profile", scopes: ["context:write"], policy: { effect: "write", target },
      input: z.strictObject({ urn: ObjectUrn, title: z.string() }), output: z.object({}),
    },
    read: {
      description: "Read one profile", scopes: ["context:read"], policy: { effect: "read", target },
      input: z.strictObject({ urn: ObjectUrn }), output: schema,
    },
    remove: {
      description: "Delete one profile", scopes: ["context:write"], policy: { effect: "destructive", target },
      input: z.strictObject({ urn: ObjectUrn }), output: z.object({}),
    },
  },
});
const registry = lifecycle(app);
const cut = geometry();
const signal = new AbortController().signal;
const issuedAt = Math.floor(Date.now() / 1000);
const traceparent = "00-00000000000000000000000000000001-1111111111111111-01";
const subject = (id) => "urn:admetos:demo:profile:" + id;
const title = (id) => "title-" + id;
const key = (id) => "save-" + id;

async function context(grant, id, tool = "save", operation = key(id), next = title(id)) {
  const urn = subject(id);
  const definition = app.manifest.mcp.tools.find((d) => d.name === tool);
  const args = tool === "save" ? { urn, title: next } : { urn };
  const action = await toolAction("demo", tool, definition, args);
  return {
    appId: "demo", action, signal, traceparent, grant, idempotencyKey: operation, route: cut.route(orgId, urn),
    principal: {
      kind: "person", role: "member", id: id === 4100 ? erased : user, membershipVersion: 1,
      org: { id: orgId, slug: "example" }, scopes, delegation: [], issuedAt, expiresAt: issuedAt + 3600,
    },
  };
}
const collection = (store) => records({
  app, store, kind: "profile", schema, schemaVersion: 1, event: "changed", current: registry.authorize,
});
const name = (dir, prefix) => join(dir, "writer-" + (prefix || "root") + ".db");
const review = { reference: "local-split-1", maxRows: 15_000, maxSharedRows: 5 };
const options = (dir) => ({ review, pathFor: (child) => name(dir, child.prefix) });

function database(dir, prefix = "") {
  const db = new DatabaseSync(name(dir, prefix));
  db.exec("PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000");
  return db;
}

function image(db) {
  const rows = db.prepare("SELECT k,v,queue,at FROM admetos_sdk_v1 ORDER BY k").all();
  return rows.filter(({ k }) => JSON.parse(k)[2] !== "physical-owner");
}

function notice(type, subject, data) {
  return createEvent({ type, subject, source: "adm://accounts", actortype: "system", actorid: "accounts",
    orgid: orgId, data: { org: orgId, by: "usr_owner001", ...data } });
}

function interrupt(where, dir, binding) {
  const db = database(dir);
  const adapter = {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => {
      if (sql === "COMMIT") {
        assert.equal(image(db).length, 0);
        for (const alias of ["adm_left", "adm_right"]) {
          assert(db.prepare("SELECT count(*) AS n FROM " + alias + ".admetos_sdk_v1").get().n > 5000);
        }
        if (where === "after") db.exec(sql);
        writeSync(1, where + " commit");
        // No JS cleanup. Stop only this disposable test process.
        process.kill(process.pid, "SIGKILL");
        throw new Error("child should have exited");
      }
      db.exec(sql);
    },
  };
  splitOwner(adapter, binding, options(dir));
  throw new Error("did not exercise cutover");
}

function stopProcess(where, dir, root) {
  const child = spawnSync(process.execPath, [import.meta.filename, "--interrupt", where, dir, JSON.stringify(root)],
    { timeout: 60_000, encoding: "utf8" });
  if (child.error) throw child.error;
  assert.equal(child.signal, "SIGKILL", child.stderr);
  assert.equal(child.stdout, where + " commit");
}

function inspectRecovery(where, dir, root) {
  const db = database(dir);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  const decision = ownerDecision(db, root);
  const source = image(db).length;
  db.close();
  const children = [];
  for (const prefix of ["0", "1"]) {
    const target = database(dir, prefix);
    assert.equal(target.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    const tables = target.prepare("SELECT name FROM sqlite_schema WHERE type='table'").all();
    if (where === "before") {
      assert(!decision);
      assert.equal(tables.length, 0);
      children.push(0);
    } else {
      assert(decision);
      assert.equal(source, 0);
      assert.equal(ownerDecision(target, prefix === "0" ? decision.left : decision.right), null);
      children.push(image(target).length);
    }
    target.close();
  }
  return { source, children, decided: !!decision };
}

const publishing = {
  app, current: (tx, item) => registry.grant(tx, item.orgId, "events:publish"), onRequest() {},
  clientId: "demo", clientSecret: "fixture",
};
function token() {
  return Response.json({ token_type: "Bearer", access_token: "fixture", scope: "events:publish" });
}

async function run(dir) {
  const db = database(dir);
  const root = initializeOwner(db, "demo");
  const store = openOwner(db, root);
  const grant = store.transaction((tx) => {
    const g = registry.install(tx, { orgId, accountsId: "ins_demo", scopes, expectedRevision: 0 });
    for (const userId of [user, erased]) assert(registry.enroll(tx, { orgId, userId, role: "member", membershipVersion: 1 }));
    assert(registry.admitAgent(tx, orgId, agentId));
    return g;
  });
  const source = collection(store);
  const ids = [...Array(4101).keys(), 6899];
  const receipts = new Map();
  for (const id of ids) {
    const receipt = await source.change(await context(grant, id), 0, { title: title(id) });
    receipts.set(id, receipt);
    if (id === 4) assert.equal(image(db).filter(({ k }) => JSON.parse(k)[2] === "record").length, 5);
  }
  await source.change(await context(grant, 2, "remove", "delete-2"), 1, null);
  store.transaction((tx) => {
    registry.apply(tx, notice(ACCOUNTS_EVENT_TYPES.personErased, accountsUrn("person", erased), { userId: erased, membershipVersion: 2 }));
    registry.apply(tx, notice(ACCOUNTS_EVENT_TYPES.agentRevoked, accountsUrn("agent", agentId), { agentId }));
    registry.apply(tx, notice(ACCOUNTS_EVENT_TYPES.signingKeyRetired, accountsUrn("signing_key", "key-1"), { kid: "key-1" }));
  });
  let blocked = false;
  const publisher = outbox({ ...publishing, store, fetch: async (input) => {
    if (String(input).endsWith("/oauth2/token")) {
      assert.throws(() => splitOwner(db, root, options(dir)), /outstanding delivery/);
      blocked = true;
      return token();
    }
    return Response.json({ code: "cycle" }, { status: 422 });
  } });
  assert.equal((await publisher.drain({ limit: 1 })).dead, 1);
  assert(blocked);
  const letter = publisher.deadLetters(orgId).letters[0];
  assert.throws(() => splitOwner(db, root, { ...options(dir), review: { ...review, maxSharedRows: 4 } }), /shared row limit/);
  const start = image(db);
  assert.equal(start.length, 12313);
  db.close();
  stopProcess("before", dir, root);
  const before = inspectRecovery("before", dir, root);
  assert.equal(before.source, start.length);
  const live = database(dir);
  assert.deepEqual(image(live), start);
  const cached = openOwner(live, root);
  stopProcess("after", dir, root);
  const after = inspectRecovery("after", dir, root);
  assert.throws(() => cached.transaction(() => {}), OwnerUnavailable);
  const changed = ownerDecision(live, root);
  assert.deepEqual(splitOwner(live, root, options(dir)), changed);
  live.close();
  const changes = [changed];
  for (const parent of [changed.left, changed.right]) {
    const file = database(dir, parent.prefix);
    changes.push(splitOwner(file, parent, options(dir)));
    assert.equal(image(file).length, 0);
    file.close();
  }
  const index = ownerIndex(root, [...changes].reverse());
  const copy = new Map(), shared = new Map(), files = [], stores = [], sizes = [], populations = [0, 0, 0, 0];
  const local = new Set(["record", "operation", "event"]);
  const counts = {};
  for (const binding of index.leaves) {
    const file = database(dir, binding.prefix);
    files.push(file);
    assert.equal(file.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    const rows = image(file);
    sizes.push(rows.length);
    const access = openOwner(file, binding);
    stores.push(access);
    access.transaction((tx) => {
      assert.deepEqual(registry.grant(tx, orgId), grant);
      assert.equal(registry.enroll(tx, { orgId, userId: erased, role: "member", membershipVersion: 3 }), false);
      assert.equal(registry.admitAgent(tx, orgId, agentId), false);
    });
    for (const row of rows) {
      const [, , kind, tenant, urn] = JSON.parse(row.k);
      if (!local.has(kind)) {
        assert(["agent", "retired", "member", "installation"].includes(kind));
        if (shared.has(row.k)) assert.deepEqual(shared.get(row.k).row, row);
        else shared.set(row.k, { row, copies: 0 });
        shared.get(row.k).copies++;
      } else {
        const event = kind === "event" ? JSON.parse(row.v).event : undefined;
        const point = cut.route(event?.orgid ?? tenant, event?.subject ?? urn);
        assert.equal(point.home >>> 22, parseInt(binding.prefix, 2));
        assert.equal(index.locate(point).ownerId, binding.ownerId);
        assert(!copy.has(row.k));
        copy.set(row.k, row);
        counts[kind] = (counts[kind] ?? 0) + 1;
        if (kind === "record") populations[point.home >>> 22]++;
      }
    }
  }
  for (const row of start) assert.deepEqual(copy.get(row.k) ?? shared.get(row.k).row, row);
  assert.equal(copy.size + shared.size, start.length);
  assert.equal(shared.size, 5);
  for (const { copies } of shared.values()) assert.equal(copies, 4);
  const where = (point) => parseInt(index.locate(point).prefix, 2);
  const current = collection((point) => stores[where(point)]);
  let replayed = 0;
  for (const id of ids) {
    const ctx = await context(grant, id, "read");
    if (id === 4100) {
      assert.throws(() => current.read(ctx), (err) => err.code === "forbidden");
      continue;
    }
    const row = current.read(ctx);
    assert.equal(row.version, id === 2 ? 2 : 1);
    assert.equal(row.value?.title ?? null, id === 2 ? null : title(id));
    assert.deepEqual(current.receipt(ctx, key(id)), receipts.get(id));
    if (id % 97 === 0 || [2, 3642, 6899].includes(id)) {
      const repeated = await current.change(await context(grant, id), 0, { title: title(id) });
      assert.deepEqual(repeated, receipts.get(id));
      replayed++;
    }
  }
  assert.equal(cut.route(orgId, subject(3642)).home, cut.route(orgId, subject(6899)).home);
  const update = await current.change(await context(grant, 3642, "save", "after-move", "updated"), 1, { title: "updated" });
  assert.equal(update.version, 2);
  assert.equal(current.read(await context(grant, 6899, "read")).version, 1);
  assert.equal(current.read(await context(grant, 2, "read")).value, null);
  let cleaned = 0;
  for (const owner of stores) {
    const result = owner.transaction((tx) => registry.eraseReceipts(tx, 10));
    assert(!result.more);
    cleaned += result.deleted;
  }
  assert.equal(cleaned, 1);
  const sent = new Set();
  const publishers = stores.map((partition) => outbox({ ...publishing, store: partition, fetch: async (url, init) => {
    if (String(url).endsWith("/oauth2/token")) return token();
    const { events } = JSON.parse(init.body);
    for (const event of events) {
      assert(!sent.has(event.id));
      sent.add(event.id);
    }
    return Response.json({ accepted: events.map((e) => e.id) });
  } }));
  assert.equal(publishers.filter((sender) => sender.redrive(orgId, letter.eventId)).length, 1);
  for (const sender of publishers) {
    while (sender.nextAttemptAt() !== undefined) {
      const result = await sender.drain({ limit: 100, batchSize: 100 });
      assert(result.sent > 0 && result.claimed === result.sent);
    }
  }
  assert(sent.has(letter.eventId) && sent.has(update.eventId));
  assert.equal(sent.size, counts.event + 1);
  for (const file of files) file.close();
  return {
    experiment: 1, sdk: SDK_VERSION, node: process.version, initialRecords: 5, owners: sizes.length,
    journal: "DELETE", synchronous: "FULL", interruption: { before, after },
    counts, documentsByOwner: populations, rowsByOwner: sizes, accessBefore: shared.size, accessAfter: 4 * shared.size,
    unchangedRows: start.length, readable: ids.length - 1, replayed, erasedReceipts: cleaned,
    tombstoneVersion: 2, firstCollisionVersion: update.version, secondCollisionVersion: 1, published: sent.size,
    redriven: 1, refused: ["active_claim", "access_copy_limit", "retired_writer", "erased_member", "revoked_agent"],
  };
}

if (process.argv[2] === "--interrupt") {
  interrupt(process.argv[3], process.argv[4], JSON.parse(process.argv[5]));
} else {
  const dir = mkdtempSync(join(tmpdir(), "sdk-handoff-"));
  try { console.log(JSON.stringify(await run(dir), null, 2)); }
  finally { rmSync(dir, { recursive: true, force: true }); }
}
