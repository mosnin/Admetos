// Installed SDK census. Synthetic names only. Do not issue any request or enroll a principal.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { endianness } from "node:os";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(process.argv[2]);
const local = createRequire(join(root, "package.json"));
const n = Number(process.argv[3] ?? 5);
assert(process.argv.length <= 4 && [5, 1e6, 1e9].includes(n));
assert.equal(endianness(), "LE");

async function load(spec) {
  const file = local.resolve(spec);
  assert(file.startsWith(root + sep));
  return import(pathToFileURL(file).href);
}
const { principalHome } = await load("@admetos/sdk/lifecycle");
const { homeOf } = await load("@admetos/sdk/geometry");
const { UserId, AgentId, OrgId } = await load("@admetos/contracts");
const org = OrgId.parse("org_example1");
const user = i => "usr_" + String(i).padStart(9, "0");
const agent = i => "agt_" + i.toString(16).padStart(16, "0");
const agentCount = Math.ceil(n/100);
for (const i of [0, n-1]) UserId.parse(user(i));
for (const i of [0, agentCount-1]) AgentId.parse(agent(i));
const place = (kind,id) => parseInt(principalHome("demo", org, { kind, id }).slice(3), 16);
const hash = data => createHash("sha256").update(data).digest("hex");
const start = performance.now();
const people = new Uint32Array(1 << 24);
const agents = new Uint32Array(people.length);
const personal = new Uint32Array(people.length);
const delegated = new Uint32Array(people.length);
const profiles = new Uint32Array(4096);

for (let group=0; group<agentCount; group++) {
  const host = place("agent",agent(group));
  agents[host]++;
  const end = Math.min((group+1)*100,n);
  const row = host & 0xfff000;
  for (let i=group*100; i<end; i++) {
    const owner = homeOf(org, "urn:admetos:demo:profile:" + i) >>> 12;
    const person = place("person",user(i));
    profiles[owner]++;
    people[person]++;
    personal[(person & 0xfff000) + owner]++;
    delegated[row + owner]++;
  }
  if (end%25_000_000 === 0) console.error("visited",end);
}
const counted = performance.now();

function census(a,total) {
  let sum=0, largest=0, empty=0, smallest=Infinity;
  for (const v of a) {
    sum+=v;
    largest=Math.max(largest,v);
    smallest=Math.min(smallest,v);
    empty+=Number(!v);
  }
  assert.equal(sum,total);
  return { total, smallest, largest, empty, digest:hash(a) };
}

function fold(a, width, factor) {
  const k=width/factor;
  const dest=new Uint32Array(k*k);
  for (let row=0;row<width;row++) {
    const left=Math.floor(row/factor)*k;
    for (let column=0;column<width;column++) dest[left+Math.floor(column/factor)] += a[row*width+column];
  }
  return dest;
}
const sum = x => x.reduce((a,b)=>a+b,0);
function sizes(a,b,depth) {
  const k=1<<depth;
  const inCount=new Uint32Array(k), outCount=new Uint32Array(k);
  const inBest=new Uint32Array(k), outBest=new Uint32Array(k);
  let diagonal=0, links=0, peak=0;
  for(let i=0;i<k;i++) {
    for(let j=0;j<k;j++) {
      const pos=i*k+j, count=a[pos]+(b ? b[pos] : 0);
      if (count===0) continue;
      if (i===j) diagonal+=count;
      links++;
      peak=Math.max(peak,count);
      inCount[j]+=count;
      outCount[i]+=count;
      inBest[j]=Math.max(inBest[j],count);
      outBest[i]=Math.max(outBest[i],count);
    }
  }
  const total=n*(b?2:1);
  const bound=Math.min(sum(inBest),sum(outBest));
  assert.equal(sum(inCount),total);
  assert.equal(sum(outCount),total);
  assert(diagonal<=bound && bound<=total);
  if(depth===12 && !b) assert.deepEqual(inCount,profiles);
  return { links, peak, maxTo:Math.max(...inCount), maxFrom:Math.max(...outCount),
           diagonal, rowBound:sum(outBest), columnBound:sum(inBest), bound };
}
const cuts=[];
let x=personal, y=delegated, prev=12;
for(const depth of [12,9,6,2,0]) {
  if(prev!==depth) {
    x=fold(x,1<<prev,1<<(prev-depth));
    y=fold(y,1<<prev,1<<(prev-depth));
  }
  cuts.push({ depth, personal:sizes(x,null,depth), delegated:sizes(y,null,depth), total:sizes(x,y,depth) });
  prev=depth;
}
let both=0, peak=0;
for(let i=0;i<people.length;i++) {
  both+=Number(!!people[i] && !!agents[i]);
  peak=Math.max(peak,people[i]+agents[i]);
}
const result={
  profiles:census(profiles,n), people:census(people,n), agents:census(agents,agentCount),
  personal:census(personal,n), delegated:census(delegated,n), sharedHomes:both, peak, cuts,
};
console.log(JSON.stringify({
  experiment:1, node:process.version, platform:process.platform, arch:process.arch,
  profiles:n, result,
  observed:{ countMs:counted-start, elapsedMs:performance.now()-start, peakKiB:process.resourceUsage().maxRSS },
},null,2));
