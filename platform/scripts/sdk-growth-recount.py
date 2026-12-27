"""Generate a closed prefix deployment and independently solve migration windows.
Uses a maximum heap of exact local costs. No SDK, proposed cuts or bindings are
read. Retain the census, rank vector and selected keys to replay the SDK.
"""
import argparse
from array import array
from bisect import bisect_left, bisect_right
from collections import defaultdict
from functools import lru_cache
from hashlib import sha256
from heapq import heapify, heapreplace
from itertools import accumulate
import json
from pathlib import Path
from struct import iter_unpack
import subprocess
import sys
import tempfile

ROOT=Path(__file__).resolve().parent
WIDTH=1<<24
DEPLOYED=4096
GROUPS=(4096,4097,4112,4608,8192)
EXTRA=8990


def require(ok, label):
    if not ok:
        raise ValueError(label)


def digest(value):
    return sha256(json.dumps(value,separators=(",",":")).encode()).hexdigest()


def census(options,folder):
    n=1_000_000_000 if options.billion else 1_000_000
    hot=n//1000
    exe=folder/"census"
    subprocess.run(["g++","-O3","-std=c++17",str(ROOT/"geometry-crosscheck.cpp"),"-o",str(exe)],check=True)
    commands=[str(exe)]+([] if options.billion else ["--million"])
    dest=options.inputs
    dest.mkdir()
    raw=dest/"histograms.bin"
    if options.histograms:
        raw=options.histograms
    else:
        with raw.open("xb") as f:
            subprocess.run(commands,stdout=f,check=True)
    counts,popular,by_id=(array("I") for _ in range(3))
    with raw.open("rb") as f:
        counts.fromfile(f,WIDTH)
        popular.fromfile(f,WIDTH)
        require(not f.read(),"unexpected bytes")
    require(sum(counts)==n and sum(popular)==hot,"totals")
    with (dest/"homes.bin").open("xb") as f:
        counts.tofile(f)
    if options.hot_order:
        with options.hot_order.open("rb") as f:
            by_id.fromfile(f,hot)
            require(not f.read(),"extra ranks")
    else:
        by_id.frombytes(subprocess.run([*commands,"--order"],input=memoryview(counts).cast("B"),
                                      stdout=subprocess.PIPE,check=True).stdout)
    with (dest/"order.bin").open("xb") as f:
        by_id.tofile(f)
    ranks=array("I",sorted(by_id))
    require(len(ranks)==hot and ranks[-1]<n and all(a<b for a,b in zip(ranks,ranks[1:])),"strict ranks")
    offsets=array("I",accumulate(counts,initial=0))
    original=offsets[::WIDTH//DEPLOYED]
    require(len(original)==DEPLOYED+1 and original[-1]==n,"depth 12")
    for r in ranks:
        h=bisect_right(offsets,r)-1
        require(popular[h]>0,"popular home")
        popular[h]-=1
    require(not any(popular),"incomplete popular sample")
    print("ordered",n,file=sys.stderr)
    trials=[]
    for weighted in (False,True):
        trials.extend(windows(original,ranks,weighted))
    reports=bind_trials(trials,offsets,counts,commands,dest,by_id,options.detail)
    outcomes=dict(histogram=sha256(counts).hexdigest(),hotRankDigestById=sha256(by_id).hexdigest(),
                  hotRankDigest=sha256(ranks).hexdigest(),**reports)
    return dict(experiment=1,method="cpp17-python-heap",records=n,outcomes=outcomes)


def bind_trials(trials,offsets,counts,commands,dest,by_id=(),saved=None):
    n=offsets[-1]
    hot=len(by_id)
    wanted=bytearray(WIDTH)
    neighbors=defaultdict(list)
    for _,_,marks,_ in trials:
        for _,rank,*_ in marks:
            for i in (rank-1,rank):
                home=bisect_right(offsets,i)-1
                wanted[home]=1
                neighbors[home].append(i)
    print("required homes",sum(wanted),file=sys.stderr)
    raw=(saved.read_bytes() if saved else
         subprocess.run([*commands,"--detail"],input=wanted,stdout=subprocess.PIPE,check=True).stdout)
    with (dest/"detail.bin").open("xb") as f:
        f.write(raw)
    rows=defaultdict(list)
    previous=-1
    for h,i in iter_unpack("<II",raw):
        require(previous<i<n and wanted[h],"selection")
        rows[h].append(i)
        previous=i
    require(set(rows)==set(neighbors),"missing home")
    for h,ids in rows.items():
        require(len(ids)==counts[h],"wrong home size")
        ids.sort(key=str)
        for offset,i in enumerate(ids):
            if i<hot:
                require(by_id[i]==offsets[h]+offset,"rank control")
    def boundary(rank):
        h=bisect_right(offsets,rank)-1
        if rank==offsets[h]:
            return [h]
        return [h,"org_example1","urn:admetos:demo:profile:"+str(rows[h][rank-offsets[h]])]

    for view,loads,marks,witness in trials:
        cuts=[boundary(m[1]) for m in marks]
        view["internal"]=sum(len(c)>1 for c in cuts)
        view["digest"]=digest([loads,marks,cuts,witness])
    return dict(recordsInDetail=len(raw)//8,homesInDetail=sum(wanted),windows=[view for view,_,_,_ in trials])


def windows(original,ranks,weighted):
    n=original[-1]
    # An exact inverse derived from the premium ranks, independent of the
    # run index. The interval following a popular rank may have a price gap.
    extra=EXTRA if weighted else 0
    paid=array("Q",(x+1+(i+1)*extra for i,x in enumerate(ranks))) if weighted else []
    def weight(x):
        return x+extra*bisect_left(ranks,x) if weighted else x
    def advance(x,limit):
        target=limit+weight(x)
        if not weighted:
            return min(n,target)
        c=bisect_right(paid,target)
        return min(target-c*extra,ranks[c] if c<len(ranks) else n)
    runs=1
    if weighted:
        runs+=(ranks[0]!=0)+(ranks[-1]!=n-1)+2*sum(a+1<b for a,b in zip(ranks,ranks[1:]))
    yield from projected(original,weight,advance,extra+1,runs,weighted,GROUPS)


def projected(original,weight,advance,largest,runs,weighted,groups):
    n=original[-1]
    rows=[(a,b,weight(b)-weight(a)) for a,b in zip(original,original[1:])]
    def local_price(i,k):
        a,b,total=rows[i]
        lo,hi=0,total
        while hi-lo>1:
            p=(lo+hi)//2
            at=a
            for _ in range(k):
                at=advance(at,p)
                if at>=b:
                    break
            if at>=b:
                hi=p
            else:
                lo=p
        return hi

    # With an additional position, choose a current maximum. Any strict
    # improvement must increase the allowance there. Ties work in any order.
    queue=[(-total,i,1) for i,(_,_,total) in enumerate(rows)]
    heapify(queue)
    prices={DEPLOYED:-queue[0][0]}
    for cap in range(DEPLOYED+1,max(groups)+1):
        peak,i,count=queue[0]
        if -peak>largest:
            heapreplace(queue,(-local_price(i,count+1),i,count+1))
        prices[cap]=-queue[0][0]

    # The largest position that cannot be touched gives the independent
    # movement bound. Treat ties as a unit and include record indivisibility.
    grouped=defaultdict(int)
    for a,b,total in rows:
        grouped[total]+=b-a
    ranked=sorted(grouped.items(),reverse=True)
    def charge(limit):
        return sum(c for u,c in ranked if u>limit)
    def movement_peak(budget):
        for u,c in ranked:
            if c>budget:
                return u
            budget-=c
        return largest

    for k in groups:
        minimum=charge(prices[k])
        budgets=sorted({0,n//1000,n//100,n,minimum,max(0,minimum-1)})
        for budget in budgets:
            peak=max(prices[k],movement_peak(budget))
            # Reconstruct only after computing the threshold independently.
            def replay(limit):
                touched=changed=depth=copies=shifted=0
                loads=[]
                marks=[]
                for position,(a,b,total) in enumerate(rows):
                    if total>limit:
                        touched+=b-a
                        if touched>budget:
                            return ["movement",position,a,weight(a+1)-weight(a),touched]
                        changed+=1
                    at=a
                    cuts=[a]
                    while at<b:
                        following=weight(at+1)-weight(at)
                        if len(loads)+(DEPLOYED-position)>k or following>limit:
                            why="record" if following>limit else "positions"
                            return [why,position,at,following,touched]
                        end=b if total<=limit else min(advance(at,limit),b)
                        require(at<end and weight(end)-weight(at)<=limit,"fit")
                        if len(loads)!=position:
                            shifted+=end-at
                        loads.append([position,end-at,weight(end)-weight(at)])
                        if end<b:
                            marks.append([position,end,weight(end),weight(end)-weight(end-1),weight(end+1)-weight(end)])
                        cuts.append(end)
                        at=end
                    if len(cuts)>2:
                        height,price=cost(tuple(cuts))
                        copies+=price
                        depth=max(height,depth)
                require(len(loads)==DEPLOYED+len(marks),"retained gaps")
                return dict(positions=len(loads),affectedRecords=touched,affectedPositions=changed,
                            byOrderedPosition=shifted,maxDepth=depth,recordCopies=str(copies),fixedSplits=0),loads,marks

            view,loads,marks=replay(peak)
            below=replay(peak-1)
            require(isinstance(below,list) and max(t[2] for t in loads)==peak,"threshold")
            require(view["affectedRecords"]==charge(peak),"touch bound")
            yield (dict(weighted=weighted,runs=runs,maxPositions=k,maxAffectedRecords=budget,
                        peak=peak,rejected=below[0],**view),loads,marks,below)


def cost(points):
    n=len(points)-1
    d=(n-1).bit_length()
    require((1<<d)-n<=256,"expected exact schedule")
    @lru_cache(maxsize=None)
    def price(a,b,h):
        if b-a==1:
            return 0
        local=1<<(h-1)
        return points[b]-points[a]+min(price(a,j,h-1)+price(j,b,h-1)
            for j in range(max(a+1,b-local),min(b,a+local+1)))
    return d,price(0,n,d)


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs",type=Path,required=True,help="New directory for the installed-client replay")
    parser.add_argument("--billion",action="store_true")
    parser.add_argument("--histograms",type=Path,help="Existing output of the C++ census")
    parser.add_argument("--hot-order",type=Path,help="Existing --order output for that census")
    parser.add_argument("--detail",type=Path,help="Existing edge rows from this same experiment")
    parser.add_argument("--check",nargs="+",type=Path,help="Compare reports")
    args=parser.parse_args()
    require(sys.byteorder=="little" and array("I").itemsize==4,"little endian uint32 required")
    with tempfile.TemporaryDirectory() as folder:
        result=census(args,Path(folder))
    for file in args.check or []:
        sample=json.loads(file.read_text())
        require(sample["records"]==result["records"] and sample["outcomes"]==result["outcomes"],str(file))
    print(json.dumps(result,indent=2))
