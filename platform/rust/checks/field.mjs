// Only used in the local, generated Field Notes fixture. No live endpoints.
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";
import { EventEnvelope, preparedOperationKey } from "@admetos/contracts";
import { compareReceipt, expectCommit, recordEtag } from "@admetos/sdk/records";
import { objectEvent } from "@admetos/sdk/objects";
import { notes } from "./dist/contract.js";

const run = spawnSync("/field-notes-host", ["--test-transcript"], {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60000, maxBuffer: 65536
});
assert.equal(run.status, 0);
assert.equal(run.stderr, "");
const report = JSON.parse(run.stdout);
assert.equal(notes.manifest.id, "field-notes");
assert.equal(report.orgId, "org_example1");
assert.equal(report.saves.length, 2);
assert.equal(report.events.length, 2);
const orgId = report.orgId;
const get = notes.tools.get.input.parse(report.get);
assert.equal(get.prepare, true);
assert.equal(get.urn, "urn:admetos:field-notes:note:one");
const grants = new Set();
for (const [i, save] of report.saves.entries()) {
  const principal = i === 0 ? { kind: "person", id: "usr_0000000001" } : { kind: "agent", id: "agt_example1" };
  assert.deepEqual({ kind:save.kind,id:save.id },principal);
  const read = notes.tools.get.output.parse(save.read);
  const input = notes.tools.save.input.parse(save.input);
  const receipt = notes.tools.save.output.parse(save.receipt);
  assert.equal(read.version, i);
  assert.deepEqual(read.value, i === 0 ? null : report.saves[i-1].input.value);
  assert.equal(save.etag, recordEtag(i));
  assert.equal(input.version, i);
  assert.equal(input.urn, get.urn);
  const key = await preparedOperationKey({
    orgId, subject:get.urn, principal, grant:report.grant, expectedVersion:i, nonce:read.operationKey.slice(7,39)
  });
  assert.equal(key,read.operationKey);
  if (i === 0) assert.equal(input.requestId,key);
  grants.add(key);
  const expected = await expectCommit(notes, "save", input, {
    orgId, principal, expectedVersion:i, idempotencyKey:input.requestId, ifMatch:save.etag
  });
  assert.equal(compareReceipt(expected,receipt).kind,"match");
  assert.equal(compareReceipt(expected,{...receipt,version:receipt.version+1}).kind,"mismatch");
  assert.equal(compareReceipt(expected,null).kind,"missing");
  const event = EventEnvelope.parse(report.events[i]);
  const app=notes.manifest.id;
  const canonical = objectEvent({ app,kind:"note",id:"one",verb:"changed",orgid:orgId,
    actor:{type:"system",id:app}, eventId:receipt.eventId,time:receipt.committedAt,
    data:{version:i+1,...(principal.kind === "agent" && { agentId:principal.id })}});
  assert.deepEqual(report.events[i],event);
  // The installed queue adds its delivery key to the object event.
  assert.deepEqual(event,{...canonical,idempotencykey:"sdk."+receipt.eventId});
}
assert.equal(grants.size,2);
assert.deepEqual(notes.tools.receipt.input.parse(report.inspection),
  {urn:get.urn,requestId:report.saves[0].input.requestId});
assert.deepEqual(notes.tools.receipt.output.parse(report.found).receipt,report.saves[0].receipt);
assert.deepEqual(report.replay,report.saves[0].receipt);
assert.deepEqual(notes.tools.get.output.parse(report.final),{version:2,value:report.saves[1].input.value});
console.log("Field Notes verified two prepared positions, commits and queued events, recovery and replay");
