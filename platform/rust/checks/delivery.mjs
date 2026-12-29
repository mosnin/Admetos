// Exercise the installed contract, including its pure settlement helper.
// Lease expiry, host authorization and exact acknowledgements are separate checks.
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import assert from "node:assert/strict";
import {
  DEFAULT_DELIVERY_POLICY as policy, newDelivery, claimDelivery, settleDelivery,
  redriveDelivery, retryDelayMs, publishVerdict, isDue
} from "@admetos/contracts";

const actual = JSON.parse(execFileSync("/delivery-check", {encoding:"utf8",env:{},timeout:120000}));
let now = 1800000000000;
const verdicts = [];
for (const status of [null,...Array.from({length:500},(_,i)=>100+i)]) {
  for (const body of [{},{code:"unlinked_budget"}]) verdicts.push(publishVerdict(status,body));
}
const first = newDelivery(now);
const attempts = [first];
let state = first;
for(let i=0;i<policy.maxAttempts;i++){
  const id = crypto.randomUUID();
  const claim = claimDelivery(state,now,id);
  assert(claim);
  assert(!isDue(claim,now+policy.leaseMs-1));
  assert(isDue(claim,now+policy.leaseMs));
  assert.equal(settleDelivery(claim,"late","published",now),null);
  state = settleDelivery(claim,id,publishVerdict(null),now,"unavailable");
  assert(state);
  attempts.push(state);
  now = state.nextAttemptAt;
}
assert.equal(state.status,"dead");
assert(!isDue(state,now));
const redriven = redriveDelivery(state,now);
assert(isDue(redriven,now));
const expected = {verdicts,attempts,redriven,delays:Array.from({length:21},(_,i)=>retryDelayMs(i)),
  lease:policy.leaseMs,timeout:policy.callTimeoutMs,max:policy.maxAttempts};
const raw = JSON.stringify(expected);
assert.deepEqual(actual,JSON.parse(raw));
console.info(JSON.stringify({node:process.version,responses:verdicts.length,
  rows:attempts.length,delays:expected.delays.length,redrives:1,
  digest:createHash("sha256").update(raw).digest("hex")}));
