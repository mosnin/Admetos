import { describe, expect, it } from "vitest";
import { admission, address, geometry } from "../src/geometry.js";
import { rangeAdmission, type RangeBoundary, type RangeBudget, type RangeGate } from "../src/ranges.js";

const org = "org_example1";
const point = (i: number) => address(org,"urn:admetos:demo:profile:"+i);
const a = point(136335), b = point(165658), c = point(29029);
const budget = (revision: number, limits: number[], boundaries: RangeBoundary[] = []): RangeBudget =>
  ({revision,limits,partition:{rangeVersion:1,appId:"demo",prefix:"",boundaries}});
const make = () => admission({total:5,perCell:4,perWorkspace:3});
function issue(gate: RangeGate, point: typeof a) {
  const slot = gate.prepare()!;
  expect(slot.identify(point.orgId)).toBe(true);
  const result = slot.enter(point.subject);
  if (!result.ok) throw Error("Refused");
  return result;
}

describe("private interval pressure",()=>{
  it("keeps every base charge and the phases before and after an address is known",()=>{
    const base=make();
    const gate=rangeAdmission(base,budget(1,[1,2],[b]));
    const early=gate.prepare()!,authed=gate.prepare()!;
    expect(authed.identify(org)).toBe(true);
    const first=issue(gate,a);
    const blocked=gate.prepare()!;
    expect(blocked.identify(org)).toBe(true);
    expect(blocked.enter(a.subject)).toEqual({ok:false,reason:"cell"});
    expect(gate.stats()).toEqual({phase:"live",revision:1,active:3,pending:1,identified:1,charged:1,byPosition:[1,0]});
    const second=issue(gate,b);
    const extra=gate.prepare()!;
    expect(extra.identify(org)).toBe(false);
    expect(base.stats()).toMatchObject({workspaces:1,active:4,cells:1});
    const last=gate.prepare()!;
    expect(gate.prepare()).toBeUndefined();
    const other=address("org_second",c.subject);
    expect(last.identify(other.orgId)).toBe(true);
    last.release();
    expect(early.identify(other.orgId)).toBe(true);
    expect(authed.enter(c.subject).ok).toBe(true);
    expect(gate.stats().byPosition).toEqual([1,2]);
    expect(base.stats().active).toBe(4);
    for (const item of [first,authed,early,second,blocked,last,extra]) { item.release(); item.release(); }
    expect(base.stats()).toMatchObject({active:0,workspaces:0,cells:0});
    expect(gate.stats()).toMatchObject({active:0,pending:0,identified:0,charged:0,byPosition:[0,0]});
  });

  it("holds a whole change on one conflict and releases using both current layouts",()=>{
    const base=make();
    const gate=rangeAdmission(base,budget(1,[2,1],[c]));
    const p=issue(gate,a),q=issue(gate,b),r=issue(gate,c);
    expect(gate.regroup(1,budget(2,[2,1],[b]))).toEqual({kind:"hold",revision:1,reason:"capacity"});
    expect(gate.budget.partition.boundaries).toEqual([c]);
    expect(gate.stats().byPosition).toEqual([2,1]);
    expect(gate.regroup(2,budget(3,[3]))).toMatchObject({kind:"hold",reason:"revision"});
    expect(gate.regroup(1,budget(1,[3]))).toMatchObject({kind:"hold",reason:"revision"});
    expect(gate.regroup(1,budget(2,[1,2],[b]))).toEqual({kind:"applied",revision:2,charged:3});
    expect(gate.stats().byPosition).toEqual([1,2]);
    expect(base.regroup(1,geometry().split("")).kind).toBe("applied");
    expect(gate.regroup(2,budget(3,[1,1,1],[b,c])).kind).toBe("applied");
    expect(gate.stats().byPosition).toEqual([1,1,1]);
    r.release();
    expect(gate.regroup(3,budget(4,[2])).kind).toBe("applied");
    q.release();
    expect(gate.stats().byPosition).toEqual([1]);
    p.release();
    expect(base.stats()).toMatchObject({active:0,cells:0,revision:2});
  });

  it("closes a position, rejects inconsistent input and drains without retiring the shared base",()=>{
    const base=make();
    const mutable=[1];
    const gate=rangeAdmission(base,budget(1,mutable));
    mutable[0]=0;
    const ticket=issue(gate,a);
    expect(Object.isFrozen(gate.budget.limits)).toBe(true);
    expect(gate.regroup(1,budget(2,[0])).kind).toBe("hold");
    ticket.release();
    const pending=gate.prepare()!;
    expect(gate.regroup(1,budget(2,[0])).kind).toBe("applied");
    expect(pending.identify(org)).toBe(true);
    expect(pending.enter(a.subject).ok).toBe(false);
    const held=gate.prepare()!;
    expect(gate.regroup(2,budget(3,[1])).kind).toBe("applied");
    gate.retire();
    expect(gate.stats().phase).toBe("draining");
    expect(gate.regroup(3,budget(4,[2]))).toMatchObject({kind:"hold",reason:"retired"});
    expect(gate.prepare()).toBeUndefined();
    expect(held.identify(org) && held.enter(c.subject).ok).toBe(true);
    held.release();
    expect(gate.stats().phase).toBe("retired");
    const outside=base.enter(org,a.subject);
    expect(outside.ok).toBe(true);
    if (outside.ok) outside.release();
  });
});

it("cleans up both gates on a bad workspace, malformed subject, refusal or inconsistent base ticket",()=>{
  const base=make();
  const gate=rangeAdmission(base,budget(1,[3]));
  const invalid=gate.prepare()!;
  expect(()=>invalid.identify("")).toThrow();
  const unknown=gate.prepare()!;
  expect(unknown.identify(org)).toBe(true);
  expect(()=>unknown.identify("changed")).toThrow();
  expect(()=>unknown.enter("bad")).toThrow();
  expect(()=>unknown.enter(c.subject)).toThrow();
  const other=gate.prepare()!;
  expect(other.identify(org)).toBe(true);
  expect(()=>other.enter("urn:admetos:other:profile:1")).toThrow();
  const wrong=rangeAdmission({prepare(){
    const slot=base.prepare()!;
    return {...slot,enter:()=>slot.enter(b.subject)};
  }},budget(1,[3]));
  const forged=wrong.prepare()!;
  expect(forged.identify(org)).toBe(true);
  expect(()=>forged.enter(a.subject)).toThrow(/ticket/);
  for (const wrapped of [gate,wrong]) {
    expect(wrapped.stats()).toMatchObject({active:0,pending:0,identified:0,charged:0,byPosition:[0]});
  }
  expect(base.stats().active).toBe(0);
  const strict=admission({total:5,perCell:1,perWorkspace:3});
  const outer=rangeAdmission(strict,budget(1,[2,2],[b]));
  const first=issue(outer,a);
  const another=outer.prepare()!;
  expect(another.identify(org)).toBe(true);
  expect(another.enter(b.subject)).toEqual({ok:false,reason:"cell"});
  expect(outer.stats().byPosition).toEqual([1,0]);
  first.release();
  expect(strict.stats().active).toBe(0);
});

it("refuses mismatched scopes and invalid caps, and checks the copied revision on a live edit",()=>{
  const base=make();
  expect(()=>rangeAdmission({...base,appId:"other"},budget(1,[1]))).toThrow(/application/);
  const one=budget(1,[1]);
  const gate=rangeAdmission(base,one);
  for (const limits of [[],[1,2],[-1],[1.1],[Infinity],[NaN],[Number.MAX_SAFE_INTEGER+1],new Array<number>(1)]) {
    expect(()=>gate.regroup(1,budget(2,limits))).toThrow();
  }
  const next=budget(2,[2]);
  for (const partition of [{...one.partition,prefix:"0"},{...one.partition,appId:"other"}]) {
    expect(()=>gate.regroup(1,{...next,partition})).toThrow();
  }
  expect(gate.budget).toEqual(one);
  const nested={...next,get partition() {
    expect(gate.regroup(1,budget(3,[4])).kind).toBe("applied");
    return next.partition;
  }};
  expect(gate.regroup(1,nested)).toEqual({kind:"hold",reason:"revision",revision:3});
  expect(gate.budget).toEqual(budget(3,[4]));
});
