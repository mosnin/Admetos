// Closed service trial on an independently installed and built Field Notes app.
// No network I/O. Only the local conformance issuer and unprivileged synthetic data.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { tmpdir } from "node:os";
import { mkdtempSync, rmSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const root = resolve(process.argv[2]);
const small = process.argv[3] === "--small";
assert.equal(process.argv.length,small ? 4 : 3);
const local = createRequire(join(root, "package.json"));
const installed = spec => {
  const path = local.resolve(spec);
  assert(path.startsWith(root + sep));
  return import(pathToFileURL(path).href);
};
const { mockIssuer, TEST_AGENT, orgClaim } = await installed("@admetos/conformance");
const { appAudience } = await installed("@admetos/sdk/auth");
const { admission, geometry } = await installed("@admetos/sdk/geometry");
const { serveApp } = await installed("@admetos/sdk/app");
const { batchPrincipalChecks, bindPrincipalBatch, principalHome } = await installed("@admetos/sdk/lifecycle");
const { memoryStore, sqliteStore } = await installed("@admetos/sdk/storage");
const { notes } = await import(pathToFileURL(join(root,"dist/contract.js")).href);
const { registry, noteHandlers } = await import(pathToFileURL(join(root,"dist/server.js")).href);
const appId = notes.manifest.id;
assert.deepEqual(notes.manifest.mcp.tools.map(t=>t.name).sort(),["get","receipt","save"]);

const orgId = "org_00000000";
const issuer = await mockIssuer();
const claims = { scope:"context:read", audience:appAudience(appId) };
const agent = { kind:"agent", id:TEST_AGENT.id, ok:true, token:await issuer.agentToken({ ...claims, org:orgId }) };
const count = small ? 32 : 256;
async function persons(n,offset) {
  const people = [];
  for (let i=0;i<n;i++) {
    const id = "usr_" + String(offset+i).padStart(9,"0");
    const token = await issuer.accessToken({ ...claims, sub:id, org:orgClaim(orgId,"admin") });
    people.push({ id, kind:"person", ok:n===5 ? i!==4 : (i+1)%16!==0, token });
  }
  return people;
}
const five = await persons(5,1000), many = await persons(count,0);
const scenarios = [
  ["five",five,0],
  ["people",many,0], ["people",many,6], ["people",many,12],
  ["agent",Array(count).fill(agent),12],
];
const modes = ["single","microtask","timer"];
const repetitions = small ? 1 : 3;
const config = { parallel:8, size:32, waitMs:2, width:128, repetitions, count, orgId, appId };
const now = () => performance.now();
const rounded = n => Math.round(n * 1000)/1000;
function times(values) {
  const sorted = values.slice().sort((a,b) => a-b);
  assert(sorted.length && sorted[0]>=0);
  return { mean:rounded(sorted.reduce((a,b)=>a+b,0)/sorted.length),
    p95:rounded(sorted[Math.ceil(sorted.length*0.95)-1]), max:rounded(sorted.at(-1)) };
}

function setup(directory) {
  const opened=[];
  function make(name) {
    if (!directory) return memoryStore();
    const db = new DatabaseSync(join(directory,name+".db"));
    opened.push(db);
    return sqliteStore(db);
  }
  const roster = make("roster"), records = make("records");
  roster.transaction(tx => {
    registry.install(tx, { orgId, accountsId:"ins_example", scopes:notes.manifest.auth.scopes, expectedRevision:0 });
    assert(registry.admitAgent(tx,orgId,agent.id));
    for (const p of [...five,...many]) if (p.ok) assert(registry.enroll(tx,{ orgId, userId:p.id, role:"admin" }));
  });
  const refresh = () => {
    const snapshot = roster.transaction(tx=>registry.snapshot(tx,orgId,60000));
    assert(snapshot && records.transaction(tx=>registry.applySnapshot(tx,orgId,snapshot)));
  };
  return { roster, records, refresh, close() { for (const db of opened) db.close(); } };
}

async function trial(storage, fixture, [actors,people,depth], injectedMs, mode, repeat) {
  fixture.refresh();
  const cut = geometry({geometryVersion:1,revision:1,depth,splits:[]});
  const cellOf = home => cut.cell(parseInt(home.slice(3),16));
  const width = Math.min(people.length,config.width);
  const entry = new Map(), received = new Set(), accepted = new Set();
  const cells = new Map();
  const calls = [], delay = [], pool = [];
  let ideal = 0, approved = 0, checked = 0, read = 0, bytesOut = 0, bytesBack = 0;
  let peak = 0, running = 0;
  const blocked = [];
  const sizes = Array(config.size+1).fill(0);

  function encode(value,outgoing) {
    const text=JSON.stringify(value);
    const n=Buffer.byteLength(text);
    assert(n<=256*1024 && !text.includes("urn:admetos:") && !text.includes("Bearer "));
    if (outgoing) bytesOut+=n;
    else bytesBack+=n;
    return JSON.parse(text);
  }

  async function transport(data, questions, receiver) {
    const start = now();
    for (const q of questions) {
      assert(entry.has(q.nonce));
      delay.push(start-entry.get(q.nonce));
    }
    assert(questions.length>0 && questions.length<=config.size);
    sizes[questions.length]++;
    const payload=encode(data,true);
    const arrived=now();
    if (running===config.parallel) await new Promise(resolve=>blocked.push(resolve));
    else running++;
    peak=Math.max(peak,running);
    pool.push(now()-arrived);
    try {
      if (injectedMs) await pause(injectedMs);
      return encode(await receiver(payload),false);
    } finally {
      if (blocked.length) blocked.shift()();
      else running--;
    }
  }

  async function check(home,q,signal) {
    assert.equal(home,principalHome(appId,orgId,q.actor));
    assert(!received.has(q.nonce));
    received.add(q.nonce);
    const decision = await registry.checkPrincipal(fixture.roster,home,q,signal);
    if (decision) accepted.add(q.nonce);
    return decision;
  }
  const binding={appId,layout:cut.layout};
  // Register the trusted target set independently of any request body.
  for (const p of people) {
    const cell=cellOf(principalHome(appId,orgId,p));
    if (!cells.has(cell)) cells.set(cell,bindPrincipalBatch({ ...binding,cell,check }));
  }
  const batch = mode==="single" ? null : batchPrincipalChecks({
    ...binding, timeoutMs:5000, capacity:width, size:config.size, waitMs:mode==="timer" ? config.waitMs : 0,
    send: (b,s) => transport(b,b.questions,data=>cells.get(b.cell)(data,s)),
  });
  const directory = registry.directory({
    store:fixture.records, maxAgeMs:5000, permit:(_tx,r) => r.action?.tool==="get",
    async check(home,q,signal) {
      assert(!entry.has(q.nonce));
      entry.set(q.nonce,now());
      const d = await (batch ? batch.check(home,q,signal) :
        transport(q,[q],question=>check(home,question,signal)));
      checked++;
      if (d) approved++;
      return d;
    },
  });
  const endpoint=serveApp(notes,{
    issuer:issuer.issuer,jwks:issuer.jwks,authorize:directory.authorize,
    admission:admission({total:width,perCell:width,perWorkspace:width}),
    handlers:noteHandlers({store:fixture.records,current(tx,req) {
      const d = directory.current(tx,req);
      if (d) read++;
      return d;
    }}),
  });
  async function invoke(person,i) {
    const start=now();
    const urn="urn:admetos:"+appId+":note:"+i;
    const response=await endpoint.fetch(new Request(notes.manifest.mcp.url,{
      method:"POST", headers:{"content-type":"application/json",authorization:"Bearer "+person.token},
      body:JSON.stringify({jsonrpc:"2.0", id:i, method:"tools/call", params:{name:"get",arguments:{urn}}}),
    }));
    const text=await response.text();
    calls.push(now()-start);
    assert.equal(response.status,person.ok?200:403,actors+" "+mode+" "+i);
    if (person.ok) {
      const payload=JSON.parse(text);
      assert.equal(payload.id,i);
      assert.deepEqual(payload.result.structuredContent,{version:0,value:null});
    } else assert.equal(text.length,0);
  }

  const waves=[];
  for (let i=0;i<people.length;i+=width) {
    const groups=new Map();
    const wave=people.slice(i,i+width);
    waves.push([wave,i]);
    for (const p of wave) {
      const cell=cellOf(principalHome(appId,orgId,p));
      groups.set(cell,(groups.get(cell)??0)+1);
    }
    for (const n of groups.values()) ideal+=Math.ceil(n/config.size);
  }
  const start=now();
  for (const [wave,i] of waves) await Promise.all(wave.map((p,j)=>invoke(p,i+j)));
  const elapsedMs=rounded(now()-start);
  const total=people.length, expected=people.filter(p=>p.ok).length;
  assert.deepEqual([running,blocked.length],[0,0]);
  if (batch) {
    assert.deepEqual(batch.stats(),{waiting:0,inFlight:0,awaiting:0,requests:0,closed:false});
    batch.close();
  }
  const envelopes=sizes.reduce((a,b)=>a+b,0);
  assert.deepEqual([entry.size,received.size,checked,calls.length,delay.length,
    sizes.reduce((n,c,i)=>n+i*c,0)],Array(6).fill(total));
  assert.deepEqual([accepted.size,approved,read],Array(3).fill(expected));
  assert(ideal<=envelopes && envelopes<=total && peak<=config.parallel);
  if (!batch) assert.equal(envelopes,total);
  return { storage,actors,depth,total,repeat,injectedMs,mode,ideal,envelopes,
    sizes:Object.fromEntries(sizes.map((v,i)=>[i,v]).filter(([,v])=>v)), bytesOut,bytesBack,
    received:received.size,checked,approved,read,denied:total-approved,peak,elapsedMs,
    callMs:times(calls),groupMs:times(delay),connectionMs:times(pool) };
}

const directory=mkdtempSync(join(tmpdir(),"admetos-directory-"));
const measurements=[];
try {
  for (const storage of ["memory","sqlite"]) {
    const fixture=setup(storage==="memory"?null:directory);
    try {
      for (const mode of modes) await trial(storage,fixture,scenarios[0],0,mode,-1);
      for (let r=0;r<repetitions;r++) {
        for (const scenario of scenarios) for (const d of [0,8]) {
          for (let i=0;i<3;i++) measurements.push(await trial(storage,fixture,scenario,d,modes[(r+i)%3],r));
        }
        console.error("finished",storage,r+1,measurements.length);
      }
    } finally { fixture.close(); }
  }
} finally { rmSync(directory,{recursive:true,force:true}); }
console.log(JSON.stringify({experiment:1,node:process.version,config,measurements},null,2));
