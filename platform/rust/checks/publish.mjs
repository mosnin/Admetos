// Network-isolated example. Rust builds each request. Only the two
// functions in the installed recording platform can receive one.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import assert from "node:assert/strict";
import { appToken, EVENTS_AUDIENCE } from "@admetos/sdk/auth";
import { checkDelivery, DELIVERY_RULES } from "@admetos/conformance";
import { DEFAULT_DELIVERY_POLICY, EventEnvelope } from "@admetos/contracts";
import { notes } from "./dist/contract.js";

const begin = 1_800_000_000_000;
const issuer = "https://accounts.conformance.invalid";
const eventsUrl = "https://events.conformance.invalid";
const limits = DEFAULT_DELIVERY_POLICY;
const org = "org_example1";

// Obtain the exact current client_credentials request from the other SDK.
let expected;
await appToken({
  issuer, clientId:"private_fixture", clientSecret:"example_only",
  org, resource:EVENTS_AUDIENCE, scopes:["events:publish"],
  fetch:async (url, init) => {
    const post = new Request(url, init);
    expected = { url:post.url, auth:post.headers.get("authorization"), body:await post.text() };
    return Response.json({access_token:"test-token", scope:"events:publish", token_type:"Bearer", expires_in:300});
  }
});
assert(expected);
const closes = [];
const results = [];
const failures = [];
const seen = new Set();

function fresh(){
  let now = begin;
  let body;
  const child = spawn("/field-notes-host", ["--delivery-review"], {
    timeout:300_000, env:{}, stdio:["pipe","pipe","ignore"]
  });
  child.stdin.on("error", () => child.kill());
  const exit = once(child,"close");
  const reader = createInterface({input:child.stdout,crlfDelay:Infinity,terminal:false})[Symbol.asyncIterator]();
  const stats = { accounts:0, events:0, redrives:0 };
  results.push(stats);
  closes.push(async () => {
    child.stdin.end('{"op":"close"}\n');
    assert.deepEqual(await exit,[0,null]);
  });

  async function talk(op, extra = {}){
    const message = JSON.stringify({op,at:now,...extra});
    assert(Buffer.byteLength(message) < 131_072);
    child.stdin.write(message + "\n");
    const reply = await reader.next();
    assert(!reply.done && Buffer.byteLength(reply.value) < 131_072);
    return JSON.parse(reply.value);
  }
  async function attempt(platform, request){
    const { service, path, authorization, traceparent, contentType, deadline } = request;
    assert(service === "accounts" || service === "events");
    assert.equal(platform.issuer,issuer);
    assert.equal(platform.eventsUrl,eventsUrl);
    assert.equal(deadline-now,limits.callTimeoutMs);
    assert.match(traceparent,/^00-[\da-f]{32}-[\da-f]{16}-01$/);
    assert(!seen.has(traceparent));
    seen.add(traceparent);
    if(service === "accounts"){
      assert.equal(issuer+path,expected.url);
      assert(authorization === expected.auth);
      assert.equal(request.body,expected.body);
      assert.equal(contentType,"application/x-www-form-urlencoded");
    }else{
      assert.equal(path,"/v1/events");
      assert(authorization.startsWith("Bearer "));
      assert.equal(contentType,"application/json");
      const {events} = JSON.parse(request.body);
      assert.equal(events.length,1);
      const event = EventEnvelope.parse(events[0]);
      assert.equal(event.orgid,org);
      assert.equal(event.type,"com.admetos.field-notes.note.changed");
      assert.equal(event.idempotencykey,"sdk."+event.id);
      assert.deepEqual(event.data,{agentId:"agt_example1", version:1});
      body ??= request.body;
      assert(request.body === body);
    }
    stats[service]++;
    let result = null;
    try {
      const res = await platform.fetch((service === "accounts" ? issuer : eventsUrl) + path,{
        method:"POST", headers:{authorization,traceparent,"content-type":contentType,accept:"application/json"},
        body:request.body, signal:AbortSignal.timeout(deadline-now), redirect:"error", credentials:"omit",
      });
      const text = await res.text();
      if(Buffer.byteLength(text) <= 65_536) result = {status:res.status,body:text};
    } catch {}
    console.info("delivery",service,result?.status ?? "unavailable","trace="+traceparent.slice(3,35));
    return talk(service,{response:result});
  }
  // A throwing adapter can otherwise go unnoticed in an already successful rule.
  function tracked(fn){
    return async (...args) => {
      try {return await fn(...args)}
      catch {failures.push(fn.name); throw new Error("Isolated adapter failed in " + fn.name)}
    };
  }
  return {
    change:tracked(async function change(){assert.equal(await talk("change"),null)}),
    recover:tracked(async function recover(platform,at){
      now = at;
      const token = await talk("recover");
      if(token === null)return;
      assert.equal(token.service,"accounts");
      const publish = await attempt(platform,token);
      if(publish === null)return;
      assert.equal(publish.service,"events");
      assert.equal(publish.traceparent.slice(0,35),token.traceparent.slice(0,35));
      assert.equal(await attempt(platform,publish),null);
    }),
    deadLetters:tracked(async function list(){return talk("letters")}),
    redrive:tracked(async function redrive(eventId,at){
      now=at;
      assert.equal(await talk("redrive",{eventId}),true);
      stats.redrives++;
    })
  }
}
try{
  const checks = await checkDelivery({app:notes.manifest.id,issuer,eventsUrl,now:begin,fresh});
  assert.deepEqual(failures,[]);
  assert.deepEqual(checks.map(c=>c.id),[...DELIVERY_RULES]);
  assert.equal(checks.length,10);
  assert.deepEqual(checks.filter(c=>!c.ok || c.notApplicable),[]);
  assert.deepEqual(results,[
    {accounts:1,events:1,redrives:0},
    {accounts:9,events:9,redrives:1},
    {accounts:1,events:1,redrives:0}
  ]);
  console.log(JSON.stringify({node:process.version,checked:checks.length,traced:seen.size,results}));
}finally{
  await Promise.all(closes.map(close=>close()));
}
