// Install and build the example first. Every SDK import comes from its private dependencies.
import { mock } from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const project = resolve(process.argv[2]);
const require = createRequire(join(project, "package.json"));
const installed = name => {
  const path = require.resolve(name);
  assert(path.startsWith(project + sep), "Use the self-contained app");
  return import(pathToFileURL(path).href);
};
const { admission, homeOf } = await installed("@admetos/sdk/geometry");
const { IDEMPOTENCY_META } = await installed("@admetos/contracts");
const { groupReads } = await installed("@admetos/sdk/reads");
const { memoryStore, sqliteStore } = await installed("@admetos/sdk/storage");
const { appAudience } = await installed("@admetos/sdk/auth");
const { mockIssuer, TEST_AGENT, TEST_ORG, orgClaim } = await installed("@admetos/conformance");
const { jobs } = await import(pathToFileURL(join(project, "dist/contract.js")));
const { access, createService } = await import(pathToFileURL(join(project, "dist/server.js")));
const { manifest } = jobs;
assert.equal(manifest.id, "job-desk");
assert.deepEqual(manifest.mcp.tools.map(t => [t.name, t.effect]), [["status", "read"]]);
assert.deepEqual(manifest.auth.scopes, ["openid", "context:read", "events:subscribe"]);
assert.deepEqual(manifest.auth.agents.scopes, ["context:read"]);
assert.equal(manifest.events.publishes.length, 0);

const first = TEST_ORG.id, second = "org_example2";
const profile = i => "urn:admetos:" + manifest.id + ":job:" + i;
function collision() {
  const seen = new Map();
  for (let n = 0; n < 100000; n++) {
    const key = homeOf(first, profile(n));
    if (seen.has(key)) return [seen.get(key), n, key];
    seen.set(key, n);
  }
  throw Error("Expected two jobs at one home");
}
const [x, y, home] = collision();
const target = profile(x), other = profile(y);
const authority = await mockIssuer();
const options = { audience: appAudience(manifest.id), scope: "context:read" };
const tokens = {
  person: await authority.accessToken(options),
  agent: await authority.agentToken(options),
  other: await authority.accessToken({ ...options, org: orgClaim(second, "admin") }),
};
const position = row => "app/job/" + JSON.stringify([row.orgId, row.installationId, row.urn]);
const wall = process.argv[3] === "--clock";
const temporary = mkdtempSync(join(tmpdir(),"job-reader-"));
const idle = { waiting: 0, groups: 0, inFlight: 0, closed: false };
const marker = "internal product bytes";
const ids = [target, other, ...Array.from({ length: 126 }, (_,i) => profile("other" + String(i).padStart(3,"0")))];

function shape(pattern, i) {
  const index = pattern === "overflow" ? i+10 : pattern === "unique" ? i : pattern === "pair" ? i % 2 :
    pattern === "skew" && i % 2 ? 1 + (i >> 1) : 0;
  const actor = pattern === "workspaces" && i % 3 === 0 ? "other" : i % 2 ? "agent" : "person";
  return { actor, urn: ids[index], version: (actor === "other" ? 200 : 1) + index };
}

function meters() {
  return {
    admission: 0, release: 0, authorizations: 0, permissions: 0, transactions: 0, gets: 0,
    loads: 0, projections: 0, sourceBytes: 0, replies: {},
  };
}

function fixture(base, calls, setup, size, wait, limits = {}) {
  const { change, width } = setup;
  const entries = new Map();
  const pendingKeys = new Set();
  const installation = orgId => ({ orgId, scopes: manifest.auth.scopes, accountsId: orgId===first ? "ins_first123" : "ins_other123" });
  base.transaction(tx => {
    for (const orgId of [first,second]) {
      const { installationId } = access.install(tx, { ...installation(orgId), expectedRevision: 0 });
      access.enroll(tx, { orgId, role: "admin", userId: "usr_test0001" });
      access.admitAgent(tx, orgId, TEST_AGENT.id);
      entries.set(orgId, installationId);
    }
    for (const job of calls) {
      const orgId = job.actor === "other" ? second : first;
      const row = { orgId, urn: job.urn, installationId: entries.get(orgId), version: job.version,
        state: "running", privateLog: marker + ".".repeat(width) };
      tx.put(position(row), JSON.stringify(row));
    }
  });
  let account = meters();
  const control = admission({ total: 256, perWorkspace: 256, perCell: limits.gate ?? 256 });
  const host = createService({
    issuer: authority.issuer, jwks: authority.jwks, lookup: () => null, erase() {},
    ...(size ? { grouping: { groupReads, size, waitMs: wait, capacity: limits.queue ?? 256 } } : {}),
    admission: control,
    onService(event) {
      if (event.phase === "reserve") account.admission++;
      if (event.phase === "release") account.release++;
      if (event.phase === "response") {
        account.replies[event.outcome] = (account.replies[event.outcome] ?? 0) + 1;
      }
    },
    store: {
      transaction(work) {
        account.transactions++;
        return base.transaction(tx => {
          const result = work({ ...tx, get(key) { account.gets++; return tx.get(key); } });
          if ((change === "fail" || change === "denyFail") && account.loads) throw new Error(marker);
          return result;
        });
      },
    },
    permit(tx, request) {
      if ("grant" in request) {
        if (request.principal.kind === "agent") assert(pendingKeys.delete(request.idempotencyKey));
        else assert.equal(request.idempotencyKey,undefined);
        account.permissions++;
      } else account.authorizations++;
      return tx.get("app/deny") !== request.principal.kind && tx.get("app/denyAll") === undefined;
    },
    read(tx, key) {
      if (!wall) assert.deepEqual(Object.keys(key).sort(),["installationId","orgId","urn"]);
      const text = tx.get(position(key));
      account.loads++;
      account.sourceBytes += Buffer.byteLength(text);
      const row = JSON.parse(text);
      if (change === "absent") return null;
      if (change === "binding") row.urn = other;
      return { ...row, get state() { account.projections++; return row.state; } };
    },
  });
  assert.equal(!!host.reads,!!size, "Expected an installed Job Desk with the grouping option");
  async function send({ actor, urn, version }, id, signal, offset) {
    const attempt = "read-"+id;
    const meta = actor==="agent" ? { [IDEMPOTENCY_META]: attempt } : {};
    if (actor==="agent") pendingKeys.add(attempt);
    const start = performance.now();
    const res = await host.fetch(new Request(manifest.mcp.url, {
      method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + tokens[actor] },
      body: JSON.stringify({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "status", arguments: { urn }, _meta: meta } }),
      signal,
    }));
    const text = await res.text();
    const micros = Math.round((performance.now()-start)*1000);
    for (const restricted of [first, second, ...entries.values(), marker]) assert(!text.includes(restricted));
    let outcome;
    if (res.status === 200) {
      const reply = JSON.parse(text);
      assert.equal(reply.id,id);
      if (reply.result.isError) outcome = reply.result.content[0].text;
      else {
        assert.deepEqual(reply.result.structuredContent, { urn, state: "running", version: version+offset });
        outcome = "ok";
      }
    } else {
      assert([429,500,504].includes(res.status), res.status+" "+actor);
      if (res.status !== 429) assert.equal(text,"");
      outcome = String(res.status);
    }
    if (actor==="agent" && outcome==="ok") assert(!pendingKeys.has(attempt));
    pendingKeys.delete(attempt);
    return { outcome, micros };
  }
  return { host, send, control, counts: () => account, reset() { account=meters(); }, update() {
    base.transaction(tx => {
      if (change==="replace" || change==="refresh") {
        const i = installation(first);
        access.install(tx, { ...i, expectedRevision: 1, ...(change==="replace" ? {accountsId: "ins_new12345"} : {}) });
      } else if (change==="deny" || change==="denyFail" || change==="all") {
        tx.put(change==="all" ? "app/denyAll" : "app/deny","agent");
      } else if (change==="edit" || change==="later") {
        const p=position({ orgId: first, installationId: entries.get(first), urn: target });
        const row=JSON.parse(tx.get(p));
        tx.put(p, JSON.stringify({ ...row, version: row.version + 1 }));
      }
    });
  }};
}

async function quiet(f, n, complete) {
  const until = performance.now()+10000;
  while (complete() + f.host.reads.stats().waiting !== n) {
    assert(performance.now() < until, "Readers did not reach the controlled window");
    await turn();
  }
}

const controlCases = [
  ...[1,2,7,8,9,16,32,64,65,128].map(n => ({ n })),
  ...["pair","unique","skew","workspaces"].map(pattern => ({ n: 64, pattern })),
  { n: 32, step: 1 }, { n: 32, step: 4 }, { n: 32, step: 16 }, { n: 32, step: 16, change: "later" },
];
const variations = ["edit","deny","all","cancel","refresh","replace","absent","binding","fail","denyFail","close"];

async function run(base, scenario, size) {
  const { n, step = n, pattern = "one", change = "none", queue, gate } = scenario;
  const calls = Array.from({length:n},(_,i) => shape(pattern,i));
  const f = fixture(base, calls, { change, width: 1024 }, size, 5, { queue, gate });
  const rows = [];
  const waiting = [];
  mock.timers.enable({apis:["setTimeout"]});
  try {
    for (let i=0;i<n;i+=step) {
      const batch = calls.slice(i,i+step);
      const signals = batch.map(() => new AbortController());
      let settled = 0;
      const offset = Number((i>0 && change==="later") || change==="edit");
      const work = batch.map((job,j) => f.send(job,i+j+1,signals[j].signal,offset).finally(() => settled++));
      const result = Promise.all(work);
      if (size) {
        await Promise.race([quiet(f,batch.length,()=>settled),result]);
        const stats=f.host.reads.stats();
        assert.equal(stats.inFlight,0);
        waiting.push([stats.waiting, stats.groups]);
        if (change!=="later") f.update();
        if (change==="cancel") signals[0].abort();
        if (change==="close") f.host.reads.close();
        mock.timers.tick(5);
      }
      rows.push(...await result);
      await turn();
      if (size) assert.deepEqual(f.host.reads.stats(),{ ...idle, closed: change==="close" });
      assert.equal(f.control.stats().active,0);
      if (change==="later" && i===0) f.update();
    }
  } finally {
    mock.timers.reset();
    f.host.reads?.close();
  }
  const counts = f.counts();
  assert.equal(counts.admission,n);
  assert.equal(counts.release,n);
  assert.equal(Object.values(counts.replies).reduce((s,c) => s+c,0),n);
  const outcomes = {};
  for (const {outcome} of rows) outcomes[outcome]=(outcomes[outcome] ?? 0)+1;
  if (queue || gate) {
    const limit = queue ?? gate;
    assert.deepEqual(outcomes, { ok: limit, [gate ? "429" : "capacity_exhausted"]: n-limit });
  } else for (let i=0;i<n;i++) {
    const code = (["deny","denyFail"].includes(change) && i%2) || ["all","refresh","replace"].includes(change) ? "forbidden" :
      change==="cancel" && i===0 ? "504" : change==="absent" ? "not_found" :
      ["binding","fail","denyFail"].includes(change) ? "500" : change==="close" ? "capacity_exhausted" : "ok";
    assert.equal(rows[i].outcome,code,change+" "+i);
  }
  const ordered = item => Object.fromEntries(Object.entries(item).sort());
  return { n, step, pattern, change, size, ...(queue ? {queue}:{}), ...(gate ? {gate}:{}), waiting,
    ...counts, replies: ordered(counts.replies), outcomes: ordered(outcomes) };
}

async function logical(storage) {
  const rows=[];
  const sample = (scenario, size) => trial(storage, "run-"+rows.length, base => run(base,scenario,size));
  for (const scenario of controlCases) for (const size of [0,8,32]) {
    rows.push(await sample(scenario,size));
  }
  for (const change of variations) rows.push(await sample({n:6,change},8));
  rows.push(await sample({n:12,pattern:"overflow",queue:4},4));
  rows.push(await sample({n:12,gate:4},8));
  return rows;
}

// Real timers. Vary which method starts the round. Keep the raw counts
// and caller intervals. These local measurements have no service target.
async function elapsed(storage) {
  const rows=[];
  const policies = [[0,0],[32,0],[8,2],[32,2],[32,8]];
  for (const width of [1024,65536]) for (const n of [1,8,64]) {
    const calls = Array.from({ length:n },(_,i) => shape("one",i));
    const sessions=[];
    for (const [size,wait] of policies) {
      const db = storage==="memory" ? null : new DatabaseSync(join(temporary,[width,n,size,wait].join("-")+".db"));
      const data = db ? sqliteStore(db) : memoryStore();
      const f = fixture(data,calls,{ change:"none",width },size,wait);
      sessions.push({ size, wait, f, db });
      const warm = await Promise.all(calls.map((job,i) => f.send(job,i+1,undefined,0)));
      assert(warm.every(row => row.outcome==="ok"));
    }
    try {
      for (let pass=0;pass<10;pass++) for (let j=0;j<sessions.length;j++) {
        const offset = pass%2===0 ? j : sessions.length-j;
        const { size, wait, f } = sessions[(offset+pass)%sessions.length];
        f.reset();
        const start = performance.now();
        const captures = await Promise.all(calls.map((job,i) => f.send(job,i+1,undefined,0)));
        const micros = Math.round((performance.now()-start)*1000);
        assert(captures.every(row => row.outcome==="ok"));
        const counts = f.counts();
        assert.equal(counts.authorizations,n);
        assert.equal(counts.permissions,n);
        assert.equal(counts.release,n);
        assert.equal(counts.projections,counts.loads);
        assert(counts.loads>=Math.ceil(n/(size || 1)) && counts.loads<=n);
        assert.equal(f.control.stats().active,0);
        if (size) assert.deepEqual(f.host.reads.stats(),idle);
        rows.push({ n, width, size, wait, pass, micros,
          durations: captures.map(row => row.micros), ...counts });
      }
    } finally {
      for (const { f,db } of sessions) {
        f.host.reads?.close();
        db?.close();
      }
    }
  }
  return rows;
}

async function trial(storage, label, work) {
  if (storage==="memory") return work(memoryStore());
  const db = new DatabaseSync(join(temporary,label+".db"));
  try { return await work(sqliteStore(db)); }
  finally { db.close(); }
}

try {
  const report = { experiment: 1, node:process.version, sqlite:process.versions.sqlite, collision:[x,y,home],
    method: wall ? "elapsed" : "controlled", rows: {} };
  for (const storage of ["memory","sqlite"]) {
    report.rows[storage] = wall ? await elapsed(storage) : await logical(storage);
  }
  if (!wall) assert.deepEqual(report.rows.memory,report.rows.sqlite);
  const { rows, ...header } = report;
  console.log(JSON.stringify(header).slice(0,-1)+',"rows":{');
  for (const storage of ["memory","sqlite"]) {
    console.log((storage==="sqlite" ? "," : "")+JSON.stringify(storage)+":[");
    console.log(rows[storage].map(row => JSON.stringify(row)).join(",\n"));
    console.log("]");
  }
  console.log("}}");
} finally {
  rmSync(temporary,{ recursive:true,force:true });
}
