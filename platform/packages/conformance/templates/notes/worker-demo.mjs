// An offline Events fixture with one task, a lost acknowledgement and a
// second lease after restart. For real transport see the service test.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TEST_AGENT, TEST_ORG } from "@admetos/conformance";
import { sqliteStore } from "@admetos/sdk/storage";
import {
  completed, followingNotes, openTaskWorker, requestPosition, taskAccess, approvePosition, withdrawPosition, completionCount,
} from "./dist/worker.js";

const dir = mkdtempSync(join(tmpdir(), "admetos-queue-"));
const filename = join(dir, "tasks.db");
const { id: orgId } = TEST_ORG;
const baseUrl = "https://events.example";
const task = "urn:admetos:operate:task:launch";
const event = {
  id: "task-example", specversion: "1.0", source: "adm://operate", type: completed, orgid: orgId,
  subject: task, time: new Date(1000).toISOString(), actortype: "agent", actorid: TEST_AGENT.id, data: { title: "Sensitive fixture" },
};
const binding = {
  consumerVersion: 1, orgId, appId: followingNotes.manifest.id, id: "con_" + "3".repeat(32), createdAt: 900,
  name: "task-counts", filter: completed, leaseSeconds: 60, maxAttempts: 3,
};
const path = baseUrl + "/v1/consumers/" + binding.name + "/instance";
const lag = { pending: 0, capped: false, inFlight: 0, delayed: 0, oldestPendingAgeMs: null, deadLettered: 0 };
let pulls = 0, sends = 0;
const connection = {
  orgId, token: "local-example", baseUrl,
  async fetch(url, init) {
    const body = JSON.parse(init.body);
    if (url === path && init.method === "PUT") {
      assert.equal(body.filter, completed);
      return Response.json({ created: true, binding, lag }, { status: 201 });
    }
    const handle = n => "1." + String(n).padStart(16, "0");
    if (url === path + "/" + binding.id + "/pull" && init.method === "POST") {
      const attempt = ++pulls;
      const events = attempt < 3 ? [{ event, attempt, id: handle(attempt) }]
        : [{ event: { ...event, id: "next-completion" }, attempt: 1, id: "2.0000000000000003" }];
      return Response.json({ events, binding, full: false, contended: false, lag: { ...lag, inFlight: 1, pending: 1 } });
    }
    if (url === path + "/" + binding.id + "/ack" && init.method === "POST") {
      assert.deepEqual(body.ids, [handle(++sends)]);
      if (sends === 1) throw new Error("Simulated interruption");
      return Response.json({ binding, acked: body.ids, stale: [] });
    }
    throw new Error("Unexpected call");
  },
};

let db;
try {
  const { binding: reviewed } = await requestPosition(connection);
  assert.deepEqual(reviewed, binding);
  db = new DatabaseSync(filename);
  let store = sqliteStore(db);
  store.transaction(tx => {
    const grant = taskAccess.install(tx, {
      orgId, accountsId: "ins_example", scopes: ["events:subscribe"], expectedRevision: 0,
    });
    approvePosition(tx, orgId, reviewed, grant, [completed]);
  });
  const first = await openTaskWorker(connection, store).run();
  assert.equal(first.results[0]?.local, "applied");
  assert.equal(first.results[0]?.settlement, "unconfirmed");
  console.log("One task completion committed. The acknowledgement was interrupted.");
  db.close();
  db = new DatabaseSync(filename);
  store = sqliteStore(db);

  // The fixture gives the same event a new lease after expiry.
  const reopened = openTaskWorker(connection, store);
  const second = await reopened.run();
  assert.equal(second.results[0]?.local, "duplicate");
  assert.equal(second.results[0]?.settlement, "accepted");
  assert.equal(store.transaction(tx => completionCount(tx, orgId, task)), 1);
  console.log("After reopening SQLite, the duplicate was acknowledged. The count is still one.");

  store.transaction(tx => withdrawPosition(tx, orgId, reviewed.id));
  const third = await reopened.run();
  assert.equal(third.results[0]?.local, "withdrawn");
  assert.equal(sends, 2);
  assert.throws(() => openTaskWorker(connection, store), /No active/);
  console.log("With the local position withdrawn, no new change or acknowledgement was made.");
} finally {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
}
