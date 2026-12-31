"""Independent oracle for two layouts. Enumerate individual gates, never solve a circulation."""
import argparse
from collections import Counter
from functools import cache
from hashlib import sha256
from itertools import combinations_with_replacement, product
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
BASE = (ROOT / ("architecture" if (ROOT/"architecture").is_dir() else "docs/sdk/v1")) / "evidence"

# At most four simultaneous units in this census. Integers 0..10 mean
# anonymous, A only, B only, four homes of A and four homes of B.
X = (2, 1, 1, "0122")
Y = (2, 1, 1, "0012")
POINTS = (3, 2, 1, "0123")
HALVES = (3, 1, 2, "0011")
ONE = (2, 1, 2, "0000")
CASES = [((X,), (Y,)), ((Y,), (X,)), ((HALVES,), (POINTS,)),
         ((X,X), (Y,)), ((POINTS,), (HALVES,HALVES)), ((ONE,), (X,)), ((), (X,X))]


def require(ok, msg):
    if not ok:
        raise ValueError("gate pair: " + msg)


def read(name):
    return json.loads((BASE / (name+".json")).read_bytes())


@cache
def allowed(restrictions):
    # The i-th bit of each assignment specifies which side unit i can use.
    return sum(1 << m for m in range(1 << len(restrictions))
               if all(not r or (m >> i & 1) == 2-r for i,r in enumerate(restrictions)))


@cache
def checks(gate, jobs):
    # Check total and workspace, total and cell, and all three together.
    total, org, cell, groups = gate
    if len(jobs) > total:
        return 0
    a = sum(j==1 or 3<=j<=6 for j in jobs)
    b = sum(j==2 or j>=7 for j in jobs)
    w = max(a,b)<=org
    c = max(Counter(groups[(j-3)%4] for j in jobs if j>=3).values(),default=0) <= cell
    return w + 2*c + 4*(w and c)


@cache
def order(left, right, n):
    orders = []
    for allocation in product(range(left+right),repeat=n):
        selected = sum(1 << i for i,k in enumerate(allocation) if k<left)
        members = tuple(tuple(i for i,k in enumerate(allocation) if k==index) for index in range(left+right))
        orders.append((1 << selected,members))
    return orders


def assign(left,right,jobs):
    workspaces = cells = both = 0
    for code, parts in order(len(left),len(right),len(jobs)):
        if both & code:
            continue
        fits = 7
        for gate, part in zip(left+right, parts):
            fits &= checks(gate, tuple(jobs[i] for i in part))
            if not fits:
                break
        if fits & 1:
            workspaces |= code
        if fits & 2:
            cells |= code
        if fits & 4:
            both |= code
    return workspaces, cells, both


@cache
def left_totals(choices):
    counts = 0
    while choices:
        m = (choices & -choices).bit_length()-1
        counts |= 1 << m.bit_count()
        choices &= choices-1
    return counts


@cache
def observations(n):
    return [(tuple(j//3 for j in reads), allowed(tuple(j%3 for j in reads)))
            for size in range(n+1) for reads in combinations_with_replacement(range(33),size)]


def analyze(left,right,n):
    raw = bytearray()
    bucket = [0]*6
    separate = extra = 0
    candidates = {}
    for jobs, rest in observations(n):
        if jobs not in candidates:
            candidates[jobs] = assign(left,right,jobs)
        work, cells, both = candidates[jobs]
        actual = left_totals(both & rest)
        independent = left_totals(work & rest) & left_totals(cells & rest)
        require(actual & independent == actual, "separate constraints")
        separate += int(bool(independent) and not actual)
        extra += (independent ^ actual).bit_count()
        # A bit for every left total. Check contiguity without assuming it.
        if actual:
            low = (actual & -actual).bit_length()-1
            require(actual.bit_count()==actual.bit_length()-low,"gap in left totals")
        raw.append(actual)
        bucket[actual.bit_count()] += 1
    return dict(accepted=len(raw)-bucket[0],refused=bucket[0],splits=sum(i*x for i,x in enumerate(bucket)),
                bucket=bucket,mask=sha256(raw).hexdigest()), separate, extra


@cache
def oracle(small):
    reports, missed, extra = zip(*(analyze(*p,3 if small else 4) for p in CASES))
    return list(reports), sum(missed), sum(extra)

TOTAL = 10**9
SELECTED = 488_039_680
SIDES = ("left", "right")


def deficit(p,x,y):
    # All children exceed their own right-side capacity in these trials.
    # Upper and lower lists must count exactly the same fine rows.
    cells = [i for i in range(0,len(p),2) if sum(p[i:i+2]) > 240*x+242*y]
    require(cells == [550,3130], "hot pairs")
    lower = [dict(scope="cell",side="right",row=j) for i in cells for j in (i,i+1)]
    upper = [dict(scope="cell",side="left",row=i) for i in cells]
    return dict(minimum=sum(p[t["row"]]-121*y for t in lower), maximum=240*x*len(cells),
                lower=lower,upper=upper)


def spread(x,y):
    # Both pools use balanced integer rounding on one workspace.
    def peak(n,k,c):
        v = (n+k-1)//k
        require(v <= 10**6, "workspace and total")
        return [v,v,c]
    return dict(gates=x+y, entries=(x+y)*8192,
                maxima=[peak(SELECTED,x,240),peak(TOTAL-SELECTED,y,121)])


def feasible(p,x,y):
    # Each coarse cell contributes independently to the left side. We can
    # take any total between the sum of its child floors and its ceiling.
    lo,hi = 0,0
    for i in range(0,len(p),2):
        lower = sum(max(0,n-y*121) for n in p[i:i+2])
        upper = min(sum(p[i:i+2]),x*240)
        require(lower <= upper, "cell overload")
        lo += lower
        hi += upper
    lo,hi = max(lo,TOTAL-y*10**6),min(hi,x*10**6)
    require(lo <= SELECTED <= hi, "fixed target")
    return dict(minLeft=lo,maxLeft=hi,**spread(x,y))


def stable(p,x,y,forced):
    # Give both assignments the same high-use cells in order. Within each
    # cell assign the first child's spare capacity before its sibling's.
    # Independently derive both row sequences and charge their exact costs.
    def counts(dx,dy):
        a,b = x+dx,y+dy
        lower = [n-121*y for n in p]
        spare = SELECTED-sum(lower)+(forced if dy else 0)
        rows = []
        for i in range(0,len(p),2):
            total = lower[i]+lower[i+1]
            if total > 240*x:
                reduce = min(121,total-240*x) if dy else 0
                first = lower[i]-reduce
                second = (240*x-first) if dy else lower[i+1]
            else:
                take = min(spare,240*x-total)
                first = min(p[i],lower[i]+take)
                second = total+take-first
                spare -= take
            require(first+second<=240*a, "left quota")
            rows.extend([first,second])
        require(spare==0 and sum(rows)==SELECTED, "counts")
        require(all(b <= n-assigned <= 121*b and assigned >= a for assigned,n in zip(rows,p)), "fine quota")
        require(max(rows[i]+rows[i+1] for i in range(0,len(p),2)) > 239*a, "left peak")
        require(max(n-q for q,n in zip(rows,p)) > 120*b, "right peak")
        return rows

    assignments = [counts(0,1),counts(1,0)]
    attempts = []
    for side,allocation in zip(SIDES,assignments):
        packet = json.dumps(allocation, separators=(",",":")).encode()
        attempts.append(dict(loss=side,rows=2*len(p),hash=sha256(packet).hexdigest(),
                             **spread(x+(side=="right"),y+(side=="left"))))
    changed = sum(abs(i-j) for i,j in zip(*assignments))
    require(changed == 2*forced, "match minimum changes")
    return dict(forced=forced,changed=changed,attempts=attempts)


def population(report):
    p = read("workload-ranges")["population"]
    require(len(p)==8192 and sum(p)==TOTAL and min(p)>121*521, "histogram")
    require(min(report["planningMs"],report["allocationAndReviewMs"]) > 0, "timing")
    data = {k:v for k,v in report.items() if not k.endswith("Ms")}
    losses = [deficit(p,499,520),deficit(p,500,519)]
    results = []
    for i,spare in enumerate(SIDES):
        # x,y are the respective worst surviving counts.
        x, y = 500-i,519+i
        candidates = [dict(loss=loss,**feasible(p,x+(loss!="left"),y+(loss!="right")))
                      for loss in (None,*SIDES)]
        fixed = losses[1-i]
        best = stable(p,x,y,fixed["minimum"]-fixed["maximum"])
        difference = data["headroom"][i]["difference"]
        require(type(difference) is int and best["changed"]<=difference<=2*min(SELECTED,TOTAL-SELECTED)
                and difference%2==0, "changes between independent plans")
        results.append(dict(spare=spare,candidates=candidates,low=max(r["minLeft"] for r in candidates),
                            high=min(r["maxLeft"] for r in candidates),difference=difference,
                            fixed=fixed,stable=best))
    require(data == dict(**feasible(p,500,520),selected=SELECTED,loss=losses,headroom=results), "large assignment")
    return data


def verify(report):
    small = report["small"]
    require(type(small) is bool and report["experiment"]==1, "version")
    trials, missed, extra = oracle(small)
    require(report["trials"] == trials, "direct assignment masks")
    require(report["live"] == dict(minLeft=34,maxLeft=70,entered=3811,running=2,positions=103,
                                  released=3811,equal="fits"), "local gates")
    k = 97 if small else 32768
    require(report["chain"]["ms"]>0 and report["trialsMs"]>0 and report["rssKiB"]>0, "observations")
    chain = {key:v for key,v in report["chain"].items() if key!="ms"}
    require(chain == dict(rows=2*k,left=k,gates=2,entries=2*k,maxima=[[k,1,1]]*2), "long chain")
    accepted,refused,splits = (sum(t[key] for t in trials) for key in ("accepted","refused","splits"))
    require(not small or report["population"] is None, "small trial")
    return dict(accepted=accepted,refused=refused,splits=splits,
                separateFalseAccepts=missed,separateExtraTotals=extra,live=report["live"],chain=chain,
                population=None if small else population(report["population"]))


def review():
    versions = []
    for major in (22,24):
        report = read(f"gate-pair-node{major}")
        require(report["node"].startswith(f"v{major}.") and not report["small"], "runtime")
        versions.append(verify(report))
    require(versions[0]==versions[1],"runtime discrepancy")
    return versions[0]


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", type=Path, help="Review a fresh report")
    args = parser.parse_args()
    if args.check:
        result = verify(json.loads(args.check.read_bytes()))
        print("Verified",result["accepted"]+result["refused"],"cases and",result["splits"],"feasible totals")
    else:
        print(json.dumps(review(),indent=2))
