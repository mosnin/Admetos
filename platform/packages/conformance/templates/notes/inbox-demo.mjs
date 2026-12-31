// Synthetic incoming item only. No Messaging permission or connection.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { TEST_ORG } from "@admetos/conformance";
import { sqliteStore } from "@admetos/sdk/storage";
import { notes } from "./dist/contract.js";
import { receiveOne } from "./dist/mailbox.js";

const dir = mkdtempSync(join(tmpdir(), "admetos-inbox-"));
const file = join(dir, "inbox.db");
const destination = { orgId: TEST_ORG.id, kind: "app", id: notes.manifest.id };
const grant = { installationId: "local-only", revision: 1 };
const item = {
  id: "msg_" + "1".repeat(26), person: "usr_test0001", channel: "imessage",
  senderProof: "platform", text: "Local fixture", receivedAt: 1234,
};
const count = "app/reduced";
let db, waiting = true, tries = 0;
function start() {
  db = new DatabaseSync(file);
  const store = sqliteStore(db);
  return {
    grant, destination,
    ownerFor: () => store,
    current: (tx, to, person) => {
      assert.deepEqual(to, destination);
      assert.equal(person, item.person);
      return grant;
    },
    source: {
      async inbox({ limit }) {
        assert.equal(limit, 1);
        return waiting ? [item] : [];
      },
      async acknowledge(ids) {
        assert.deepEqual(ids, [item.id]);
        if (++tries === 1) throw new Error("Acknowledgement did not reach the service");
        waiting = false;
        throw new Error("Lost acknowledgement response");
      },
    },
    apply(tx) {
      tx.put(count, String(1 + Number(tx.get(count) ?? 0)));
    },
  };
}
try {
  let host = start();
  assert.deepEqual(await receiveOne(host), { local: "applied", ack: "unconfirmed" });
  console.log("The inbox still has the message. The local result is committed.");
  db.close();
  db = undefined;
  host = start();
  assert.deepEqual(await receiveOne(host), { local: "duplicate", ack: "unconfirmed" });
  assert.deepEqual(await receiveOne(host), { local: "empty", ack: "none" });
  assert.equal(tries, 2);
  assert.equal(host.ownerFor().transaction(tx => tx.get(count)), "1");
  console.log("After restart the inbox is empty. SQLite recorded one local change.");
} finally {
  db?.close();
  rmSync(dir, { recursive: true, force: true });
}
