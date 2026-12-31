// Install the kit's Job Desk or Field Notes before running this file.
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { join, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";

assert(process.argv[2], "Pass an installed application directory");
const dir = resolve(process.argv[2]);
const target = createRequire(join(dir, "package.json")).resolve("@admetos/contracts");
assert(target.startsWith(join(dir,"node_modules") + sep), "Use the installed contracts");
const { filtersForEventType, TypeFilter, EVENT_TYPE_PATTERN, matchesFilter } = await import(pathToFileURL(target));

const base = "com.admetos.";
const apps = ["a", "log-svc", "p3"];
const entities = ["job", "item_1", "e"];
const verbs = ["done", "v", "save_2"];
const pieces = ["", "*", "z", ...apps, ...entities, ...verbs];
const candidates = new Set();
function collect(parts) {
  if (parts.length === 4) return;
  for (const part of pieces) {
    const next = [...parts, part];
    const filter = base + next.join(".");
    if (TypeFilter.safeParse(filter).success) candidates.add(filter);
    collect(next);
  }
}
collect([]);
assert.equal(candidates.size, 17657);
assert(candidates.has(base+"*.*") && candidates.has(base+"a..*"));

function lookup(type) {
  assert(type.length <= 200 && EVENT_TYPE_PATTERN.test(type));
  const keys = filtersForEventType(type);
  assert.equal(keys.length, 6);
  assert.equal(new Set(keys).size, 6);
  for (const key of keys) {
    TypeFilter.parse(key);
    assert(matchesFilter(key, type));
  }
  return keys;
}

const hits = new Map();
let events = 0, matched = 0, subsets = 0, complete = 0, singleOmissions = 0;
for (const app of apps) for (const entity of entities) for (const verb of verbs) {
  const type = base+[app, entity, verb].join(".");
  const actual = lookup(type);
  const forward = [];
  for (const key of candidates) {
    if (!matchesFilter(key,type)) continue;
    forward.push(key);
    hits.set(key, (hits.get(key) || 0) + 1);
  }
  assert.deepEqual(new Set(actual), new Set(forward));
  assert(candidates.has(type+".*") && !forward.includes(type+".*"));
  for (let mask = 0; mask < (1 << actual.length); mask++) {
    const cut = actual.filter((_,i) => (mask & (1 << i)) !== 0);
    const missing = forward.filter(k => !cut.includes(k));
    assert.equal(missing.length, 6 - cut.length);
    if (missing.length === 0) complete++;
    if (missing.length === 1) singleOmissions++;
    subsets++;
  }
  events++;
  matched += forward.length;
}
assert(!hits.has(base+"*.*"));
const histogram = new Map();
for (const n of hits.values()) histogram.set(n, (histogram.get(n)||0) + 1);

// Every positive length split across the three segments with this alphabet at
// the envelope limit. The last character of any segment can be a digit.
let boundary = 0;
const budget = 200 - base.length - 2;
for (let a=1; a <= budget-2; a++) for (let b=1; b <= budget-a-1; b++) {
  const c = budget-a-b;
  const type = base + ["a".padEnd(a,"-3"),"b".padEnd(b,"_0"),"c".padEnd(c,"_9")].join(".");
  assert.equal(type.length, 200);
  lookup(type);
  assert.equal(filtersForEventType(type+"d"),null);
  boundary++;
}
const outside = ["", "com", "org.admetos.a.b.c", ...[
  "*", "a.b", ".b.c", "a..c", "a.b.", "a.b.c.d", "A.b.c", "a_b.c.d", "a.b-c.d",
  "a.b.c-d", "a.b.0", "a.b.c\n", "a.b.c ", "a.b.*", "*.b.c", "a.é.c", "a.b.c\u0000",
].map(s => base+s)];
for (const t of outside) assert.equal(filtersForEventType(t), null);
assert.equal(complete, events);
console.log(JSON.stringify({experiment:1, events, filters:candidates.size, comparisons:events*candidates.size,
  matched, useful:hits.size, frequency:[...histogram].sort((a,b)=>a[0]-b[0]),
  subsets, complete, singleOmissions, boundary, overLimit:boundary, outside:outside.length}, null, 2));
