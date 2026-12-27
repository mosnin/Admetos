import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import BetterSQLite from "better-sqlite3";
import { describe, expect, it, onTestFinished } from "vitest";
import { address, type RecordAddress } from "@admetos/sdk/geometry";
import {
  initializeOwner, openOwner, openWriter, ownerDecision, splitOwner, splitRange,
  OwnerUnavailable, writerDecision, writerIndex, RangeBinding, RangeSplit, type WriterBinding,
} from "@admetos/sdk/owners";
import { planRangeGrowth, rangeDirectory } from "@admetos/sdk/ranges";
import { storeKey, type SQLiteConnection } from "@admetos/sdk/storage";

const key = (id: number, org = "org_example1") => address(org, "urn:admetos:demo:profile:" + id);
const a = key(136335), b = key(165658), c = key(29029);
const record = (p: RecordAddress, lifetime = 0) => storeKey("record", p.orgId, p.subject, "ins-" + lifetime);
const value = (p: RecordAddress, deleted = false) =>
  JSON.stringify({ schemaVersion: 1, version: 2, value: deleted ? null : { urn: p.subject } });
const review = { reference: "window-1", maxRows: 64, maxSharedRows: 0 };
const cut = { at: b, leftRecords: 1, rightRecords: 2 };

interface DB extends SQLiteConnection { close(): void }
const drivers: Record<string, (path: string) => DB> = {
  builtin: (p) => new DatabaseSync(p),
  native: (p) => new BetterSQLite(p),
};

for (const [driver, open] of Object.entries(drivers)) describe("private intervals · " + driver, () => {
  function setup() {
    const dir = mkdtempSync(join(tmpdir(), "admetos-range-"));
    const live = new Set<DB>();
    function connect(path: string) {
      const db = open(path);
      db.exec("PRAGMA synchronous=FULL");
      live.add(db);
      return db;
    }
    onTestFinished(() => {
      for (const handle of live) handle.close();
      rmSync(dir, { recursive: true, force: true });
    });
    const first = join(dir, "root.db");
    const db = connect(first);
    const root = initializeOwner(db, "demo");
    const pathFor = (w: WriterBinding) => join(dir, w.ownerId + ".db");
    const host = (w: WriterBinding) => connect(w.ownerId === root.ownerId ? first : pathFor(w));
    const cached = openOwner(host(root), root);
    return { db, root, pathFor, host, cached };
  }

  it("separates three colliding records over two cuts, fences the old stores and counts lifetimes once", () => {
    const { db, root, cached, host, pathFor } = setup();
    expect([a.home,b.home,c.home]).toEqual([8010548,8010548,8010548]);
    cached.transaction(tx => {
      for (let i=0;i<37;i++) tx.put(record(a,i),value(a,i===0));
      tx.put(record(b),value(b));
      tx.put(record(c),value(c));
    });
    const first = splitRange(db, root, { review, cut, pathFor });
    expect(first.counts).toEqual({ parent:39,left:37,right:2,shared:0 });
    expect(first.right.lower).toEqual(b);
    expect(first.left.upper).toEqual(b);
    expect(first.left.anchorId).toBe(root.ownerId);
    expect(Object.isFrozen(first.left.upper)).toBe(true);
    expect(() => cached.transaction(()=>{})).toThrow(OwnerUnavailable);
    expect(() => ownerDecision(db,root)).toThrow(OwnerUnavailable);
    expect(() => openOwner(db,root)).toThrow(OwnerUnavailable);
    expect(() => splitOwner(db,root,{review,pathFor})).toThrow(OwnerUnavailable);
    expect(writerDecision(host(root),root)).toEqual(first);
    expect(splitRange(host(root),root,{ review,cut,pathFor() { throw Error("no new files"); } })).toEqual(first);
    expect(() => splitRange(db,root,{review,cut:{...cut,at:c},pathFor})).toThrow(/another review/);
    const stale = openWriter(host(first.right),first.right);
    const second = splitRange(host(first.right),first.right,{
      review,cut:{ at:c,leftRecords:1,rightRecords:1 },pathFor,
    });
    expect(() => stale.transaction(tx => tx.get(record(b)))).toThrow(OwnerUnavailable);
    const index = writerIndex(root, JSON.parse(JSON.stringify([second,first])));
    expect(index.leaves).toEqual([first.left,second.left,second.right]);
    expect(index.leaves.map(w=>w.prefix)).toEqual(["","",""]);
    for (const [i,p] of [a,b,c].entries()) {
      const writer = index.locate(p);
      expect(writer).toBe(index.leaves[i]);
      const store = openWriter(host(writer),writer);
      expect(store.transaction(tx=>tx.get(record(p)))).toBe(value(p,p===a));
      const foreign = record(p===a ? b : a);
      expect(() => store.transaction(tx=>tx.get(foreign))).toThrow(/another physical/);
      expect(() => store.transaction(tx=>tx.delete(foreign))).toThrow(/another physical/);
      expect(() => store.transaction(tx=>tx.put(foreign,value(a)))).toThrow(/another physical/);
    }
    const left = openWriter(host(first.left),first.left);
    expect(left.transaction(tx=>tx.get(record(a,36)))).toBe(value(a));
    // Keys need not have been present during the review.
    for (const p of [key(0),key(1),key(1,"org_other")]) {
      const writer = index.locate(p);
      const store = openWriter(host(writer),writer);
      store.transaction(tx=>tx.put(record(p),value(p)));
      expect(store.transaction(tx=>tx.get(record(p)))).toBe(value(p));
    }
    expect(() => writerIndex(root,[second])).toThrow(/Unattached/);
    expect(() => writerIndex(root,[first,first])).toThrow(/More than one/);
    expect(() => writerIndex(root,[first,{...second,left:{...second.left, ownerId:first.left.ownerId}}])).toThrow(/reused/);
    expect(() => writerIndex(root,[first,{...second,parent:{...second.parent,ownerId:first.left.ownerId}}])).toThrow();
    expect(() => writerIndex(root,[first,{...second,right:second.left}])).toThrow();
    expect(() => writerIndex(root,[{...first,cut:{...cut,at:c}}])).toThrow();
    expect(() => index.locate({...b,home:1})).toThrow();
    expect(() => index.locate(address("org_example1","urn:admetos:other:profile:x"))).toThrow();
    expect(() => openWriter(host(second.right),second.left)).toThrow(OwnerUnavailable);
  });

  it("continues a v1 prefix with a workspace boundary and refuses a mixed subtree", () => {
    const { db, root, cached, host, pathFor } = setup();
    const x = key(195558), y = key(200003,"org_水"), z = key(200573,"org_水");
    expect([x.home,y.home,z.home]).toEqual([7701496,7701496,16488735]);
    cached.transaction(tx=>{ for (const p of [x,y,z]) tx.put(record(p),value(p)); });
    const first = splitOwner(db,root,{review,pathFor});
    const second = splitRange(host(first.left),first.left,{ review,cut:{at:y,leftRecords:1,rightRecords:1},pathFor });
    expect(writerDecision(db,root)).toEqual(first);
    expect(writerDecision(host(first.left),first.left)).toEqual(second);
    expect(second.right.anchorId).toBe(first.left.ownerId);
    const index = writerIndex(root,[second,first]);
    const local = writerIndex(first.left,[second]);
    expect(index.leaves).toEqual([second.left,second.right,first.right]);
    expect([x,y,z].map(p=>index.locate(p))).toEqual(index.leaves);
    expect(local.locate(y)).toEqual(second.right);
    expect(() => local.locate(z)).toThrow(/outside/);
    expect(() => writerIndex(first.right,[second])).toThrow(/Unattached/);
    for (const p of [x,y,z]) {
      const leaf = index.locate(p);
      expect(openWriter(host(leaf),leaf).transaction(tx=>tx.get(record(p)))).toBe(value(p));
    }
  });

  it("rejects a changed count, an unoccupied pivot, an empty child, invalid bounds and an unknown format", () => {
    const { db, root, pathFor, cached, host } = setup();
    cached.transaction(tx=>{
      tx.put(record(a),value(a));
      tx.put(record(c),value(c));
    });
    const pair = { at:b,leftRecords:1,rightRecords:1 };
    for (const bad of [pair,{...pair,at:a},{...pair,at:{home:a.home}},cut]) {
      expect(() => splitRange(db,root,{review,pathFor,cut:bad})).toThrow(/reviewed range/);
      expect(writerDecision(db,root)).toBeNull();
    }
    expect(() => splitRange(db,root,{review,pathFor,cut:{...cut,leftRecords:0}})).toThrow();
    expect(() => splitRange(db,root,{review,pathFor,cut:{...cut,at:{...b,home:0}}})).toThrow();
    expect(() => splitRange(db,root,{review,pathFor,cut:{...cut,at:{home:0}}})).toThrow();
    cached.transaction(tx=>tx.put(record(b),value(b)));
    const split = splitRange(db,root,{review,cut,pathFor});
    expect(RangeBinding.safeParse({...split.left,lower:b}).success).toBe(false);
    expect(RangeBinding.safeParse({...split.left,ownerId:root.ownerId}).success).toBe(false);
    expect(RangeBinding.safeParse({...split.left,upper:null}).success).toBe(false);
    expect(RangeBinding.safeParse({...split.left,geometryVersion:2}).success).toBe(false);
    expect(RangeSplit.safeParse({...split,counts:{...split.counts,left:0}}).success).toBe(false);
    expect(RangeSplit.safeParse({...split,splitVersion:3}).success).toBe(false);
    const child = host(split.left);
    const handle = openWriter(child,split.left);
    child.prepare("UPDATE admetos_sdk_v1 SET v=? WHERE k=?").run("{}",storeKey("physical-owner"));
    expect(() => writerDecision(child,split.left)).toThrow(OwnerUnavailable);
    expect(() => handle.transaction(()=>{})).toThrow(OwnerUnavailable);
  });

  it("applies the reviewed schedule only under the affected prefix and preserves its neighbor",()=>{
    const { db,root,host,cached,pathFor }=setup();
    const points=[key(195558),key(200003,"org_水"),a,b,c];
    const other=key(200573,"org_水");
    cached.transaction(tx=>{
      for (const p of [...points,other]) tx.put(record(p),value(p));
    });
    const initial=splitOwner(db,root,{review,pathFor});
    const live=openWriter(host(initial.right),initial.right);
    const sample={appId:"demo",domain:"trial",prefix:"",snapshot:"before",records:6,units:6};
    const current={rangeVersion:1 as const,appId:"demo",prefix:"",boundaries:[{home:2**23}]};
    const result=planRangeGrowth(sample,{
      current,occupancy:[{records:5,units:5},{records:1,units:1}],maxPositions:6,maxAffectedRecords:5,
    },[{records:6,weight:1}]);
    const rows=[...points,other].map(p=>({...p,units:1}));
    const plan=result.bind(sample,result.boundaries.map(({rank,unitsBefore})=>({
      rank,unitsBefore,previous:rows[rank-1]!,next:rows[rank]!,
    })));
    expect(result).toMatchObject({peak:1,affectedRecords:5,recordCopies:"12",maxDepth:3});
    const before=writerIndex(root,[initial]);
    const adopted: RangeSplit[]=[];
    for (const [step,change] of plan.steps.entries()) {
      const {parent,cut,position}=change;
      const binding=parent ? adopted[parent.step]![parent.side] : before.leaves[position]!;
      const options={review:{...review,reference:"review-"+step},pathFor,cut};
      const decision=splitRange(host(binding),binding,options);
      expect(splitRange(host(binding),binding,options)).toEqual(decision);
      adopted.push(decision);
      expect(live.transaction(tx=>tx.get(record(other)))).toBe(value(other));
    }
    expect(adopted).toHaveLength(4);
    expect(adopted[0]!.cut.at).toEqual({home:a.home});
    const index=writerIndex(root,[...adopted.reverse(),initial]);
    const expected=rangeDirectory(plan.partition);
    for (const [i,p] of [...points,other].entries()) {
      const leaf=index.locate(p);
      expect(index.leaves.indexOf(leaf)).toBe(expected.locate(p));
      expect(expected.locate(p)).toBe(i);
      expect(openWriter(host(leaf),leaf).transaction(tx=>tx.get(record(p)))).toBe(value(p));
    }
    expect(index.locate(other)).toEqual(initial.right);
  });

  it("recovers only from the authoritative parent across early interruption and a lost commit response", () => {
    const { db, root, pathFor, cached, host } = setup();
    cached.transaction(tx=>{ for (const p of [a,b,c]) tx.put(record(p),value(p)); });
    function fail(after: string): SQLiteConnection {
      return {
        prepare: (sql) => db.prepare(sql),
        exec(sql) { db.exec(sql); if (sql.startsWith(after)) throw Error("interrupt"); },
      };
    }
    expect(() => splitRange(fail("DELETE FROM main."),root,{ review,cut,pathFor })).toThrow(/interrupt/);
    expect(writerDecision(host(root),root)).toBeNull();
    expect(cached.transaction(tx=>tx.get(record(b)))).toBe(value(b));
    expect(() => splitRange(fail("COMMIT"),root,{ review,cut,pathFor })).toThrow(/interrupt/);
    expect(() => cached.transaction(()=>{})).toThrow(OwnerUnavailable);
    const recovered = writerDecision(host(root),root);
    expect(recovered?.splitVersion).toBe(2);
    expect(splitRange(db,root,{review,cut,pathFor})).toEqual(recovered);
    expect(() => splitRange(db,root,{review,cut:{at:c,leftRecords:2,rightRecords:1},pathFor})).toThrow(/another review/);
    expect(writerDecision(host(recovered!.left),recovered!.left)).toBeNull();
  });
});
