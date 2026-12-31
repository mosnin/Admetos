// Local application and three cooperating storage processes. No sockets, network services or live credentials.
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const installed = name => {
  const path = require.resolve(name);
  assert(path.startsWith(project+sep), "Install Field Notes before running this exercise");
  return import(pathToFileURL(path).href);
};
const { formatUrn, RecordReceipt } = await installed("@admetos/contracts");
const { mockIssuer, recordingBus, TEST_AGENT, TEST_ORG } = await installed("@admetos/conformance");
const { appAudience } = await installed("@admetos/sdk/auth");
const { address } = await installed("@admetos/sdk/geometry");
const { initializeOwner, openWriter, OwnerUnavailable, recoverWriters, writerChange } = await installed("@admetos/sdk/owners");
const { planTransfer } = await installed("@admetos/sdk/writer-transfer");
const { notes } = await import(pathToFileURL(join(project, "dist/contract.js")));
const { registry, createService, createPublisher } = await import(pathToFileURL(join(project, "dist/server.js")));

const roles = ["source","left","right"], sides = roles.slice(1);
const dir = mkdtempSync(join(tmpdir(), "admetos-three-files-"));
const connections = new Set();
const paths = { source: join(dir,"original.db") };
const channels = new Map();
const deaths = [];
let approved;
let nextTicket = 1;
let spawned = 0;

function connect(path, fresh = false) {
  assert(fresh || existsSync(path));
  const db = new DatabaseSync(path);
  db.exec("PRAGMA synchronous=FULL");
  connections.add(db);
  return db;
}
function invoke(role, method, body) {
  const peer = channels.get(role);
  if (!peer) throw Error("Storage channel unavailable");
  return peer.call(method, body);
}

async function route(role, operation, payload) {
  if (operation === "decision") {
    // This is a read of the original database. The coordinator cannot substitute its last observation.
    assert(sides.includes(role));
    assert.deepEqual(payload, approved.plan.parent);
    return invoke("source", "inspect");
  }
  assert.equal(role, "source");
  assert.equal(operation, "frame");
  const side = sides.find(k => approved.plan[k] === payload.slot);
  assert(side);
  assert.equal(payload.slot, payload.frame.slot);
  assert(Buffer.byteLength(JSON.stringify(payload.frame)) <= 2 ** 21);
  return invoke(side, "receive", payload.frame);
}

async function start(role) {
  assert(!channels.has(role) && existsSync(paths[role]));
  const child = fork(new URL("./sdk-transfer-worker.mjs", import.meta.url), [project, role, paths[role]],
    { execArgv:["--no-warnings"], serialization:"json", stdio:["ignore","ignore","inherit","ipc"] });
  spawned++;
  const calls = new Map();
  const done = new Promise(resolveExit => child.once("exit", (code,signal) => {
    channels.delete(role);
    for (const call of calls.values()) call.reject(Error("Storage process exited"));
    calls.clear();
    resolveExit({ code, signal });
  }));
  child.on("message", async message => {
    if (message.route) {
      const reply = { reply: message.id };
      try { reply.result = await route(role, message.route, message.payload); }
      catch { reply.error = true; }
      if (child.connected) child.send(reply);
      return;
    }
    const call = calls.get(message.id);
    assert(call);
    calls.delete(message.id);
    if (message.error) call.reject(Error(role+" "+call.method+" failed: "+message.error));
    else call.resolve(message.result);
  });
  const call = (method, body) => new Promise((resolveResult,reject) => {
    const id = nextTicket++;
    calls.set(id,{ method, resolve:resolveResult, reject });
    child.send({ id, method, body });
  });
  channels.set(role, { child, call, done });
  assert.equal(await call("integrity"), "ok");
  if (approved) await call("configure", approved);
}

async function close(role) {
  const peer = channels.get(role);
  if (!peer) return;
  if (peer.child.connected) peer.child.disconnect();
  assert.deepEqual(await peer.done, { code:0, signal:null });
}

async function interrupt(role, label, when, run) {
  const peer = channels.get(role);
  await invoke(role, "arm", { label, when });
  await assert.rejects(run, /exited|failed/);
  const exit = await Promise.race([peer.done, delay(10_000, null, { ref:false })]);
  assert.deepEqual(exit, { code:null, signal:"SIGKILL" });
  deaths.push([role,label,when].join("/"));
  await start(role);
}

async function both(role, label, run) {
  for (const when of ["before","after"]) await interrupt(role, label, when, run);
}

async function configure(plan,stop) {
  approved = { plan, stop };
  for (const role of roles) await invoke(role, "configure", approved);
}

async function provision(parent, number) {
  approved = undefined;
  for (const side of sides) {
    paths[side] = join(dir, side+number+".db");
    writeFileSync(paths[side],"",{mode:0o600,flag:"wx"});
    await start(side);
  }
  if (number === 2) await both("left","reserve",() => invoke("left","reserve"));
  const plan = planTransfer(parent, {
    left: await invoke("left","reserve"), right: await invoke("right","reserve"),
    review:{ reference:"offline-exercise", maxRows:100, maxSharedRows:5 }, maxBytes:1024*1024,
  });
  await configure(plan);
  return plan;
}

const issuer = await mockIssuer();
const orgId = TEST_ORG.id;
const appId = notes.manifest.id;
const auth = { audience:appAudience(appId), scope:"context:read context:write" };
const person = await issuer.accessToken(auth);
const agent = await issuer.agentToken(auth);
const now = Date.now();

function service(store) {
  return createService({
    issuer:issuer.issuer, jwks:issuer.jwks, store, lookup:() => null, now:() => now, retainPreparedForMs:60_000,
    permit:(_, {principal}) => principal.org.id === orgId,
  });
}

async function tool(endpoint, token, name, args) {
  const response = await endpoint.fetch(new Request(notes.manifest.mcp.url, {
    method:"POST", headers:{ authorization:"Bearer "+token, "content-type":"application/json" },
    body:JSON.stringify({ jsonrpc:"2.0", id:1, method:"tools/call", params:{name,arguments:args} }),
  }));
  assert.equal(response.status,200);
  const { result } = await response.json();
  assert(result && !result.isError);
  return result.structuredContent;
}

function subjects() {
  const groups = [[],[]];
  for (let n=0; n<10000 && groups.some(g => g.length<4); n++) {
    const urn = formatUrn(appId, "note", "private-"+n);
    const bucket = groups[address(orgId,urn).home >>> 23];
    if (bucket.length < 4) bucket.push(urn);
  }
  assert(groups.every(g => g.length===4));
  return Array.from({length:8},(_, i) => groups[i%2][i>>1]);
}

async function exercise() {
  const original = connect(paths.source, true);
  const root = initializeOwner(original, appId);
  const cached = openWriter(original,root);
  cached.transaction(tx => {
    registry.install(tx, { orgId, accountsId:"ins_demo", scopes:notes.manifest.auth.scopes, expectedRevision:0 });
    assert(registry.enroll(tx, { orgId, userId:"usr_test0001", role:"admin" }));
    assert(registry.admitAgent(tx, orgId, TEST_AGENT.id));
  });
  const endpoint = service(cached);
  const work = [];
  const ids = subjects();
  async function save(n) {
    const urn = ids[n], actor = n%4<2 ? agent : person;
    const { version, operationKey } = await tool(endpoint, actor, "get", { urn, prepare:n>1 });
    const args = { urn, version, requestId:operationKey ?? "ordinary-"+n, value:{ text:"Test note "+n } };
    const receipt = RecordReceipt.parse(await tool(endpoint, actor,"save",args));
    work.push({ args, actor, receipt });
  }
  for (let i=0; i<6; i++) await save(i);
  const inspect = () => invoke("source","inspect");
  const copy = side => invoke("source","copy",side);
  const stop = () => invoke("source","stop");
  const commit = () => invoke("source","commit");
  const cancel = () => invoke("source","cancel");
  const activate = side => invoke(side,"activate");
  const held = () => assert.throws(() => cached.transaction(() => {}),OwnerUnavailable);
  const live = () => assert.equal(cached.transaction(() => "active"), "active");
  await start("source");

  // The first pair promises custody. The source stops before publishing.
  // Recover it by a durable cancellation, including loss of its own reply.
  const first = await provision(root,1);
  const abandoned = await stop();
  await configure(first,abandoned);
  for (const side of sides) assert((await copy(side)).complete);
  await interrupt("source","commit","before",commit);
  assert.equal((await inspect()).state,"stopped");
  held();
  await interrupt("source","cancel","before",cancel);
  assert.equal((await inspect()).state,"stopped");
  held();
  await interrupt("source","cancel","after",cancel);
  assert.equal((await inspect()).state,"active");
  live();
  for (const side of sides) {
    await assert.rejects(() => activate(side), /OwnerUnavailable/);
    await close(side);
  }

  // Begin again under the same review reference with two entirely new slots.
  const plan = await provision(root,2);
  assert.notEqual(plan.left,first.left);
  assert.notEqual(plan.right,first.right);
  await both("left","start",() => copy("left"));
  await both("left","replace",() => copy("left"));
  const resumed = await copy("left");
  assert(resumed.complete && resumed.pages===0);
  assert((await copy("right")).complete);
  live();
  // One new note in each half invalidates part of each seed.
  await save(6);
  await save(7);
  await interrupt("source","stop","before",stop);
  assert.equal((await inspect()).state,"active");
  live();
  await interrupt("source","stop","after",stop);
  const state = await inspect();
  assert.equal(state.state,"stopped");
  const frozen = state.transfer;
  assert.notEqual(frozen.attempt,abandoned.attempt);
  assert.deepEqual(await stop(),frozen);
  held();
  await configure(plan,frozen);
  await both("right","patch",() => copy("right"));
  const done = await copy("right");
  assert(done.complete && done.pages===0);
  const added = await copy("left");
  assert(added.complete && added.sentRows>0 && added.reusedRows>0);
  await both("left","seal",commit);
  assert.equal((await inspect()).state,"stopped");
  for (const side of sides) await assert.rejects(() => activate(side), /OwnerUnavailable/);
  await interrupt("source","commit","before",commit);
  assert.equal((await inspect()).state,"stopped");
  held();
  await interrupt("source","commit","after",commit);
  const published = await inspect();
  assert.equal(published.state,"committed");
  assert.deepEqual(published.transfer,frozen);
  assert.deepEqual(await commit(),published.decision);
  await assert.rejects(cancel,/OwnerUnavailable/);
  held();

  // A timeout or even the coordinator's own copy of the decision is insufficient.
  await close("source");
  for (const side of sides) await assert.rejects(() => activate(side), /failed/);
  await start("source");
  assert.deepEqual(await inspect(),published);
  await both("right","activate",() => activate("right"));
  assert.deepEqual(await activate("right"),published.decision.right);
  assert.throws(() => openWriter(connect(paths.left),published.decision.left),OwnerUnavailable);
  assert.deepEqual(await activate("left"),published.decision.left);
  for (const role of roles) {
    assert.equal(await invoke(role,"integrity"),"ok");
    await close(role);
  }

  const files = new Map([[root.ownerId, original], [plan.left, connect(paths.left)], [plan.right,connect(paths.right)]]);
  const tree = recoverWriters(root, { maxFiles:3, read: binding => writerChange(files.get(binding.ownerId),binding) });
  assert.deepEqual(tree.leaves.map(w => w.ownerId), [plan.left,plan.right]);
  const stores = new Map(tree.leaves.map(w => [w.ownerId,openWriter(files.get(w.ownerId), w)]));
  const counts = { agent:0, person:0 };
  for (const { args, actor, receipt } of work) {
    const w = tree.locate(address(orgId,args.urn));
    const app = service(stores.get(w.ownerId));
    const read = await tool(app, actor,"receipt",{ urn:args.urn, requestId:args.requestId });
    assert.deepEqual(read.receipt,receipt);
    const replay = await tool(app, actor,"save",args);
    assert.deepEqual(replay,receipt);
    const current = await tool(app,person,"get",{ urn:args.urn });
    assert.deepEqual(current,{ version:1, value:args.value });
    counts[actor===person ? "person" : "agent"]++;
  }
  const bus = recordingBus({app:appId});
  for (const store of stores.values()) {
    const publisher = createPublisher({ store, eventsUrl:bus.eventsUrl, fetch:bus.fetch,
      clientId:"demo", clientSecret:"fixture", onRequest() {} });
    await publisher.drain({batchSize:5});
    assert.equal(publisher.nextAttemptAt(),undefined);
  }
  assert.equal(bus.sent.length,work.length);
  assert.deepEqual(bus.stored.map(e => e.id).sort(),work.map(w => w.receipt.eventId).sort());
  held();
  return {
    version:1, node:process.version, platform:process.platform, arch:process.arch,
    attempts:2, spawned, deaths, canceledPromises:2, activationRefusalsWithoutSource:2,
    originalReceipts:counts, preservedEvents:bus.stored.length, destinationRows:frozen.counts,
    availableWriters:tree.leaves.length,
  };
}

try {
  console.log(JSON.stringify(await exercise(),null,2));
} finally {
  for (const role of roles) await close(role);
  for (const db of connections) db.close();
  rmSync(dir, { recursive:true, force:true });
}
