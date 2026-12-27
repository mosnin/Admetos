import { describe, expect, it } from "vitest";
import { address } from "../src/geometry.js";
import {
  planRangeGrowth, rangeDirectory, type GrowthReview, type GrowthWindow, type RangePartition, type RecordLoad,
} from "../src/ranges.js";

const key = (n: number, org = "org_example1") => address(org,"urn:admetos:demo:profile:"+n);
const points = [key(195558),key(200003,"org_水"),key(136335),key(165658),key(29029),
                key(200573,"org_水"),key(200486,"org_💡")];
const rows = points.map(p=>({...p,units:1}));
const root: RangePartition = { rangeVersion:1, appId:"demo", prefix:"", boundaries:[] };
const scope = (records:number,units=records)=>({appId:"demo",domain:"test",snapshot:"closed",prefix:"",records,units});
const windowFor = (n:number, k:number): GrowthWindow => ({
  current:root,occupancy:[{records:n,units:n}],maxPositions:k,maxAffectedRecords:n,
});
function resolve(review:GrowthReview, items:RecordLoad[]=rows) {
  return review.bind(review.sample,review.boundaries.map(({rank,unitsBefore})=>({
    rank,unitsBefore,previous:items[rank-1]!,next:items[rank]!,
  })));
}
const uniform = (n:number)=>[{records:n,weight:1}];

describe("retaining private boundaries",()=>{
  it("keeps a tied peak when the window is one writer or one record short",()=>{
    const config: GrowthWindow = {
      current:{...root,boundaries:[points[3]!]},
      occupancy:[{records:3,units:3},{records:3,units:3}],maxPositions:4,maxAffectedRecords:6,
    };
    const review = (maxPositions:number,maxAffectedRecords:number) =>
      planRangeGrowth(scope(6),{...config,maxPositions,maxAffectedRecords},uniform(6));
    for (const [k,limit,reason] of [[3,6,"positions"],[4,5,"movement"],[4,0,"movement"]] as const) {
      const hold=review(k,limit);
      expect(hold.peak).toBe(3);
      expect(hold.rejected).toMatchObject({limit:2,reason});
      expect(hold.affectedRecords).toBe(0);
      expect(hold.recordCopies).toBe("0");
      expect(resolve(hold)).toEqual({partition:config.current,steps:[]});
    }
    const result=review(4,6);
    expect(result).toMatchObject({peak:2,affectedRecords:6,affectedPositions:2,maxDepth:1,recordCopies:"6"});
    expect(result.loads.map(p=>p.records)).toEqual([2,1,2,1]);
    const decision=resolve(result);
    expect(decision.steps.map(s=>[s.position,s.parent])).toEqual([[0,null],[1,null]]);
    const final=rangeDirectory(decision.partition);
    expect(points.slice(0,6).map(p=>final.locate(p))).toEqual([0,0,1,2,2,3]);
  });

  it("preserves an empty original position and checks binding against both neighbors",()=>{
    const review=planRangeGrowth(scope(5),{
      current:{...root,boundaries:[{home:7800000}, {home:7900000}]},
      occupancy:[{records:2,units:2},{records:0,units:0},{records:3,units:3}],
      maxAffectedRecords:3,maxPositions:4,
    },uniform(5));
    expect(review).toMatchObject({peak:2,affectedRecords:3,affectedPositions:1});
    expect(review.loads.map(v=>v.records)).toEqual([2,0,2,1]);
    expect(review.boundaries).toEqual([{rank:4,unitsBefore:4,previousWeight:1,nextWeight:1,position:2}]);
    expect(resolve(review).steps[0]).toEqual({
      parent:null,position:2,cut:{at:points[4],leftRecords:2,rightRecords:1},
    });
    const evidence= {rank:4,unitsBefore:4,previous:rows[1]!,next:rows[4]!};
    expect(()=>review.bind(scope(5),[evidence])).toThrow(/same original/);
    expect(()=>review.bind(scope(5),[{...evidence,previous:rows[0]!,next:rows[1]!}])).toThrow(/same original/);
    expect(()=>review.bind({...scope(5),snapshot:"later"},[evidence])).toThrow(/Different/);
  });

  it("selects a height-minimal split order, independently of sorted rank order",()=>{
    const result=planRangeGrowth(scope(7),windowFor(7,7),uniform(7));
    expect(result).toMatchObject({peak:1,maxDepth:3,affectedRecords:7,recordCopies:"20"});
    const {partition,steps}=resolve(result);
    expect(steps.map(s=>s.parent)).toEqual([
      null,{step:0,side:"left"},{step:1,side:"right"},{step:0,side:"right"},
      {step:3,side:"left"},{step:3,side:"right"},
    ]);
    expect(steps[0]!.cut).toEqual({at:points[3],leftRecords:3,rightRecords:4});
    expect(points.map(p=>rangeDirectory(partition).locate(p))).toEqual([0,1,2,3,4,5,6]);
    expect(Object.isFrozen(steps[2]!.cut)).toBe(true);
    expect(result.rejected).toMatchObject({limit:0,reason:"record",nextWeight:1});
  });

  it("handles huge exact totals, sample controls and positional weights",()=>{
    const n=Number.MAX_SAFE_INTEGER;
    const result=planRangeGrowth(scope(n),windowFor(n,4),uniform(n));
    expect(result.peak).toBe(2**51);
    expect(result.recordCopies).toBe((2n*BigInt(n)).toString());
    const current={...root,boundaries:[points[2]!]};
    const window={...windowFor(4,4),current,occupancy:[{records:2,units:5},{records:2,units:6}]};
    const ordered=[{records:1,weight:2},{records:3,weight:3}];
    const review=planRangeGrowth(scope(4,11),window,ordered);
    expect(review.peak).toBe(3);
    expect(review.rejected).toMatchObject({limit:2,reason:"record",through:1,nextWeight:3});
    const shifted=[{records:2,units:6},{records:2,units:5}];
    for (const bad of [{occupancy:shifted},{occupancy:[]},{maxPositions:1},{maxAffectedRecords:-1},
        {current:{...current,prefix:"0"}},{occupancy:[{records:0,units:1},{records:4,units:10}]}]) {
      expect(()=>planRangeGrowth(scope(4,11),{...window,...bad},ordered)).toThrow();
    }
    expect(()=>planRangeGrowth(scope(4,11),window,uniform(4))).toThrow(/Incomplete/);
  });
});

it("puts a larger group closer to the root without increasing the worst copy depth",()=>{
  const weights=[1,2,1,1];
  const window={...windowFor(4,3),occupancy:[{records:4,units:5}]};
  const plan=planRangeGrowth(scope(4,5),window,weights.map(weight=>({records:1,weight})));
  expect(plan).toMatchObject({peak:2,recordCopies:"6",fixedSplits:0,maxDepth:2});
  const bound=resolve(plan,rows.map((row,i)=>({...row,units:weights[i]??1})));
  expect(bound.steps[0]!.cut).toEqual({at:{home:points[2]!.home},leftRecords:2,rightRecords:2});
});

it("keeps a bounded schedule at the first imposed median and reports the restriction",()=>{
  const result=planRangeGrowth(scope(513),windowFor(513,513),uniform(513));
  expect(result).toMatchObject({peak:1,maxDepth:10,recordCopies:"4619",fixedSplits:1});
  expect(result.loads.length).toBe(513);
});
