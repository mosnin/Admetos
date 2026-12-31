"""Check local admission experiments with a separate model. Only the Python standard library."""
from collections import deque
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
BASE = ROOT / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = ROOT / "architecture/evidence"

EPOCH = 1798329600000
MAXIMA = [1,2,3,7,11,17,59,70,117,119,120,121,300,301,599,600,1200,3000,
          8191,10001,49999,50000,65537,131071,999999,1000000]


def require(ok, what):
    if not ok:
        raise ValueError(f"counter: {what}")


def pair(name):
    rows = []
    for major, expected in ((22,"v22.24.0"), (24,"v24.22.3")):
        row = json.loads((BASE / f"counter{name}-node{major}.json").read_text())
        require(row.pop("runtime") == expected and row["format"] == 1, "record identity")
        rows.append(row)
    return rows


def bursts(control):
    n = 0
    issues = []
    for start, seconds, rate in product((0,EPOCH,EPOCH+8123), (1,60), MAXIMA):
        duration = 1000*seconds
        tick = (duration+rate-1)//rate
        if control:
            interval = duration / rate
            end = float(start)
            count = 0
            while end+interval-duration <= start:
                end += interval
                count += 1
                require(count <= 2*rate, "baseline did not stop")
            early = max(end,start+tick-1)+interval-duration <= start+tick-1
            if early:
                end = max(end,start+tick-1)+interval
            first = max(end,start+tick)+interval-duration <= start+tick
            n += count
            if early or not first or count != rate:
                issues.append(dict(start=start,seconds=seconds,max=rate,accepted=count,early=early,first=first,idle=0))
        else:
            # The first full burst consumes rate * duration units. Every
            # tick then releases rate units. A subsequent read costs duration.
            require((tick-1)*rate < duration <= tick*rate, "first refill")
            n += rate
    return dict(maxima=MAXIMA,tested=6*len(MAXIMA),simultaneous=n,exceptions=issues)


def histories(control):
    keys = ("a","b","c","ab","ac","bc")
    excess = forgotten = repeated = accepted = peak = 0
    for sequence in product(keys,repeat=5):
        occupied = ""
        used = set()
        lost = grew = twice = False
        for batch in sequence:
            if any(x in occupied for x in batch):
                continue
            if len(occupied)+len(batch)>2:
                if not control:
                    continue
                occupied = occupied[-1:]
            occupied += batch
            accepted += 1
            twice |= bool(used.intersection(batch))
            used.update(batch)
            lost |= not used.issubset(occupied)
            grew |= len(occupied)>2
            peak = max(peak,len(occupied))
        excess += int(grew)
        forgotten += int(lost)
        repeated += int(twice)
    return dict(sequences=6**5,excess=excess,forgotten=forgotten,repeated=repeated,peak=peak,accepted=accepted)


# Each second retires twelve units of work. The first two choices share a
# key and vary the rate. Use explicit per-key increments and ceilings.
COSTS = ((0,36,36),(0,18,36),(1,12,24),(2,16,48),(3,8,24))
BATCHES = ("0","1","2","3","4","03","13","23","14","24","134","234","0234")


def closure(cap):
    actions = [[COSTS[int(c)] for c in word] for word in BATCHES if len(word)<=cap]
    initial = (0,0,0,0)
    visited = {initial}
    queue = deque([(initial,0)])
    digest = sha256()
    admitted = storage = quota = depth = 0
    while queue:
        current,depth = queue.popleft()
        following = [tuple(max(0,x-12) for x in current)]
        for action in actions:
            extra = [0]*4
            limits = [48]*4
            for i,work,bound in action:
                extra[i] = work
                limits[i] = bound
            # Independently find the first permissible twelfth-second by
            # testing whole states. This does not sort or index deadlines.
            def fit(ticks):
                offered = tuple(max(0,old-ticks)+cost for old,cost in zip(current,extra))
                space = sum(v>0 for v in offered)<=cap
                blocked = next((i for i,_,_ in action if offered[i]>limits[i]), -1)
                return space,blocked,offered
            space,blocked,new = fit(0)
            if space and blocked == -1:
                key,wait = -1,0
                admitted += 1
            else:
                if not space:
                    storage += 1
                else:
                    quota += 1
                lo,hi = 0,48
                while lo+1<hi:
                    mid = (lo+hi)//2
                    if fit(mid)[:2] == (True,-1):
                        hi = mid
                    else:
                        lo = mid
                key = fit(lo)[1]
                if key<0:
                    key = next(i for i,_,_ in action if not current[i])
                wait = (hi+11)//12
                new = current
            digest.update(bytes((*current,key+1,wait,*new)))
            following.append(new)
        for value in following:
            if value not in visited:
                queue.append((value,depth+1))
                visited.add(value)
    return dict(capacity=cap,states=len(visited),depth=depth,checks=len(visited)*len(actions),admitted=admitted,
                needSpace=storage,quotaOnly=quota,digest=digest.hexdigest())


def pressure(data, prior):
    require(data["baseline"] == prior and data["peakRSSKiB"]>0, "resource report")
    require([r["capacity"] for r in data["rows"]]==[8,256,4096,50000]*3, "size sequence")
    for i,row in enumerate(data["rows"]):
        n=row["capacity"]
        require(row["peak"]==n+int(prior), "upper bound")
        known=min(512,n//2)
        delay=120 if n==2*known else 60
        expected=[("fill",n//8,n//8,n,None),("known",known,known,n-int(prior),None),
                  ("new",1024,1024 if prior else 0,n+int(prior),None if prior else delay)]
        if not prior and i==11:
            expected.append(("full",1000000,0,n,60))
        expected.append(("replace",n//8,n//8,n,None))
        got=[(p["name"],p["count"],p["accepted"],p["places"],p["first"]) for p in row["phases"]]
        require(got==expected and all(p["first"]==p["last"] and p["cpuMicros"]>=0 for p in row["phases"]), "load phases")
    largest=data["rows"][3::4]
    return dict(heap=[r["heap"] for r in largest], knownCPU=[r["phases"][1]["cpuMicros"] for r in largest],
                refillCPU=[r["phases"][-1]["cpuMicros"] for r in largest],peakRSSKiB=data["peakRSSKiB"])


def index(rows):
    require([r["capacity"] for r in rows]==[8,32,128,1024,4096,50000,262144], "index sizes")
    for row in rows:
        n=row["capacity"]
        bound=96+16*(5*(n-1).bit_length()+8)
        require(row["bound"]==bound, "index bound")
        require([r["ok"] for r in row["probes"]]==[False]*3+[True,False]+[True]*3, "index scenarios")
        for p in row["probes"]:
            require(p["reads"]+p["writes"]<=bound and p["places"]<=n, "heap work")
            if not p["ok"]:
                require(p["reads"]<=64 and not p["writes"], "refusal work")
    return {str(r["capacity"]):max(p["reads"]+p["writes"] for p in r["probes"]) for r in rows}


def review():
    before, after = {}, {}
    table = [closure(n) for n in (1,2,3,4,8)]
    for prior,summary in ((True,before),(False,after)):
        suffix="-prior" if prior else ""
        one,two=pair(suffix)
        require(one==two and one["baseline"]==prior, "runtime drift")
        require(one["bursts"]==bursts(prior), "burst counts")
        require(one["histories"]==histories(prior), "pressure history")
        if not prior:
            require(one["closure"]==table, "reachable debt decisions")
        summary.update(one["histories"], bursts=one["bursts"]["tested"],
                       issues=len(one["bursts"]["exceptions"]),credits=one["bursts"]["simultaneous"],
                       load=[pressure(r,prior) for r in pair(suffix+"-load")])
    trace,replay=pair("-trace")
    require(trace==replay, "trace agreement")
    rows=trace["rows"]
    require([r["capacity"] for r in rows]==[1,2,3,8,32,128,256],"traced sizes")
    for r in rows:
        require(r["keys"]==3*r["capacity"]+8 and r["peak"]<=r["capacity"], "key count")
        require(r["calls"]==r["granted"]+r["quota"]+r["storage"]==(262144 if r["capacity"]==8 else 131072), "trace count")
        require(len(bytes.fromhex(r["digest"]))==32, "digest length")
    counts={k:sum(row[k] for row in rows) for k in ("calls","granted","quota","storage")}
    ia,ib=pair("-index")
    require(ia==ib, "index agreement")
    return dict(prior=before,current=after,trace=counts,heapAccess=index(ia["rows"]),
                stateTotals={k:sum(r[k] for r in table) for k in ("states","checks","admitted","needSpace","quotaOnly")})


if __name__=="__main__":
    report=review()
    for filename in sys.argv[1:]:
        candidate=json.loads(Path(filename).read_text())
        require(candidate.pop("runtime").startswith("v"), "runtime")
        if "phases" in candidate.get("rows",[{}])[0]:
            pressure(candidate,False)
        else:
            kind="" if "closure" in candidate else "-index" if "probes" in candidate["rows"][0] else "-trace"
            require(candidate==pair(kind)[0], "fresh replay")
    print(json.dumps(report,indent=2,sort_keys=True))
