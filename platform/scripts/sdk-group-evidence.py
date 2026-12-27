"""Reconstruct the workload, logical clocks, row sizes and operation counts independently."""
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import combinations_with_replacement, product
import json
from math import ceil
from pathlib import Path
import runpy
from statistics import median
import sys

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"
home = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]
FIRST, SECOND = "org_test0001", "org_example2"
ROOT = "urn:admetos:job-desk:job:"
POLICIES = ((0,0),(32,0),(8,2),(32,2),(32,8))
DRIVERS = ("memory","sqlite")


def require(ok,why):
    if not ok:
        raise ValueError("shared reads: "+str(why))


def partitions(n):
    # All partitions of the IDs. One unlabeled capture per part.
    if n==0:
        yield ()
    else:
        for prior in partitions(n-1):
            yield prior+((n-1,),)
            for i,part in enumerate(prior):
                if len(part)<4:
                    yield prior[:i]+(part+(n-1,),)+prior[i+1:]


def optima(n):
    cases=[(p,len(p),max(map(len,p))) for p in partitions(n)]
    @lru_cache(None)
    def evaluate(available):
        costs=[n]*4
        ways=[0]*4
        for parts,price,limit in cases:
            for members in parts:
                common=15
                for i in members:
                    common &= available[i]
                if not common:
                    break
            else:
                for k in range(limit-1,4):
                    costs[k]=min(costs[k],price)
                    ways[k]+=1
        return costs,sum(ways)
    return evaluate


def dispatch(start,end,k,fifo,early):
    pending=[]
    cost=0
    for now in range(4):
        pending.extend(deadline for release,deadline in zip(start,end) if release==now)
        if not fifo:
            pending.sort()
        while pending and (now in pending or (early and len(pending)>=k)):
            del pending[:k]
            cost+=1
    require(not pending,"missed a deadline")
    return cost


def windows():
    totals=Counter()
    for n in range(1,7):
        answer=optima(n)
        for start in combinations_with_replacement(range(4),n):
            for end in product(*(range(t,4) for t in start)):
                masks = tuple(sorted((2 << d)-(1 << s) for s,d in zip(start,end)))
                opt,count=answer(masks)
                uniform=len({d-s for s,d in zip(start,end)})==1
                totals["partitions"]+=count
                totals["loads"]+=sum(opt)
                totals["uniform" if uniform else "variable"]+=4
                for k,minimum in enumerate(opt,1):
                    for early,fifo in product((False,True),repeat=2):
                        loss=dispatch(start,end,k,fifo,early)-minimum
                        require(loss>=0 and (not loss or (not uniform and (early or fifo))),"interval counterexample")
                        if loss:
                            totals["arrivalFull" if early and fifo else "full" if early else "arrival"]+=1
                            require(loss==1,"larger difference")
    require(totals==dict(partitions=9599692,loads=575739,uniform=1300,variable=174704,
                         arrival=20215,arrivalFull=20215,full=2919),"scheduling totals")
    return dict(totals)


def doc(index,org=FIRST,width=1024):
    identity=("3183","5305")[index] if index<2 else f"other{index-2:03}"
    item=dict(orgId=org,urn=ROOT+identity,installationId="*"*36,version=index+(1 if org==FIRST else 200),
              state="running",privateLog="internal product bytes"+"."*width)
    return len(json.dumps(item,separators=(",",":")).encode("ascii"))


def workload():
    turns=[(n,n,"one","none") for n in (1,2,7,8,9,16,32,64,65,128)]
    turns.extend((64,64,p,"none") for p in ("pair","unique","skew","workspaces"))
    turns.extend((32,n,"one","none") for n in (1,4,16))
    turns.append((32,16,"one","later"))
    for (n,step,pattern,change),size in product(turns,(0,8,32)):
        yield dict(n=n,step=step,pattern=pattern,change=change,size=size)
    for change in ("edit","deny","all","cancel","refresh","replace","absent","binding","fail","denyFail","close"):
        yield dict(n=6,step=6,pattern="one",change=change,size=8)
    yield dict(n=12,step=12,pattern="overflow",change="none",size=4,queue=4)
    yield dict(n=12,step=12,pattern="one",change="none",size=8,gate=4)


def logical(n,step,pattern,change,size,queue=None,gate=None):
    # A row names a real job, not a placement prefix. All overflow candidates
    # have the same byte length and a different exact key.
    auth=gate or n
    count=queue or auth
    current=count-int(change=="cancel")
    ready=[]
    loads=byte_count=captures=0
    for base in range(0,count,step):
        bucket=Counter()
        for i in range(base,min(base+step,count)):
            org=SECOND if pattern=="workspaces" and i%3==0 else FIRST
            key={"one":0,"workspaces":0,"pair":i%2,"unique":i,"skew":(i+1)//2 if i%2 else 0,
                 "overflow":10+i}[pattern]
            bucket[key,org]+=1
        if size:
            remaining=[v%size for v in bucket.values()]
            ready.append([sum(remaining),sum(bool(v) for v in remaining)])
        for (key,org),number in bucket.items():
            requests=ceil(number/(size or 1))
            captures+=requests
            loads+=requests
            byte_count+=doc(key,org)*requests
    # In all modified scenarios the six admitted readers fit in a
    # single waiting group. A cancel only removes the first request.
    if change in ("all","refresh","replace","close"):
        loads=byte_count=0
    if change=="close":
        captures=0
    if change in ("refresh","replace","close"):
        current=0
    projected=0 if change in ("absent","binding") else loads
    gets=5*(auth+current)+loads
    if change in ("refresh","replace"):
        # Installation itself refused the call before checking product permissions.
        gets+=n
    if change in ("deny","denyFail"):
        gets-=n//2
    outcome={"ok":count}
    if queue or gate:
        outcome["429" if gate else "capacity_exhausted"]=n-count
    if change in ("refresh","replace","all"):
        outcome={"forbidden":n}
    elif change in ("deny","denyFail"):
        outcome={"forbidden":n//2,"ok" if change=="deny" else "500":n//2}
    elif change=="cancel":
        outcome={"504":1,"ok":n-1}
    elif change in ("close","absent","binding","fail"):
        outcome={dict(close="capacity_exhausted",absent="not_found",binding="500",fail="500")[change]:n}
    replies=Counter()
    for k,m in outcome.items():
        replies[{"ok":"ok","429":"busy","504":"cancelled","500":"error"}.get(k,"refused")]+=m
    return dict(admission=n,release=n,authorizations=auth,permissions=current,transactions=auth+captures,
                gets=gets,loads=loads,projections=projected,sourceBytes=byte_count,
                waiting=ready,replies=dict(replies),outcomes=outcome)


def clock(rows):
    by=defaultdict(list)
    for r in rows:
        n,width,size,wait=r["n"],r["width"],r["size"],r["wait"]
        repeats=by[n,width,size,wait]
        require(r["pass"]==len(repeats),"repetition order")
        reads=r["loads"]
        require(ceil(n/(size or 1))<=reads<=n,"clock loads")
        require(all(r[k]==n for k in ("authorizations","permissions","admission","release")) and
                r["replies"]=={"ok":n} and r["transactions"]==n+reads and r["gets"]==10*n+reads and
                r["projections"]==reads and r["sourceBytes"]==reads*doc(0,width=width),"clock checks")
        require(len(r["durations"])==n and all(type(t) is int and 0<t<=r["micros"] for t in r["durations"]),"clock times")
        repeats.append(r)
    require(set(by)=={(n,w,s,t) for n,w,(s,t) in product((1,8,64),(1024,65536),POLICIES)} and
            all(len(rs)==10 for rs in by.values()),"policy coverage")
    return by


def summarize(by):
    for (n,w,s,t),records in sorted(by.items()):
        micros=[r["micros"] for r in records]
        counts=[r["loads"] for r in records]
        intervals=sorted(x for r in records for x in r["durations"])
        yield dict(n=n,width=w,size=s,wait=t,median=median(micros),p95=intervals[ceil(.95*len(intervals))-1],
                   minLoads=min(counts),maxLoads=max(counts),medianLoads=median(counts))


def check(report):
    require(report["experiment"]==1 and set(report["rows"])==set(DRIVERS),"drivers")
    require(report["collision"]==[3183,5305,6461956] and
            home(FIRST,ROOT+"3183")==home(FIRST,ROOT+"5305")==6461956,"placement")
    if report["method"]=="controlled":
        for storage in DRIVERS:
            for actual,setup in zip(report["rows"][storage],workload(),strict=True):
                expected=dict(**setup,**logical(**setup))
                require(expected==actual,(storage,setup,{k:(v,actual.get(k)) for k,v in expected.items() if v!=actual.get(k)}))
        return None
    require(report["method"]=="elapsed","method")
    return {driver:list(summarize(clock(rows))) for driver,rows in report["rows"].items()}


def review(measurements=False):
    archive={}
    for major,method in product((22,24),("elapsed","controlled")):
        report=json.loads((BASE/f"group-{method}-node{major}.json").read_text())
        require(report["node"].startswith("v"+str(major)+".") and report["method"]==method,"runtime")
        result=check(report)
        if method=="elapsed":
            archive[str(major)]=result
    if measurements:
        return archive
    return dict(logical=4*len(list(workload())),elapsed=4*len(POLICIES)*6*10,
                requests=4*sum(r["n"] for r in workload()),timed=4*len(POLICIES)*2*10*(1+8+64))


if __name__=="__main__":
    if sys.argv[1:]==["--schedules"]:
        print(json.dumps(windows(),indent=2))
    elif sys.argv[1:]==["--times"]:
        print(json.dumps(review(True),indent=2))
    elif sys.argv[1:]:
        for name in sys.argv[1:]:
            report=json.loads(Path(name).read_text())
            check(report)
            print("Verified",report["method"],report["node"])
    else:
        print(json.dumps(review(),indent=2))
