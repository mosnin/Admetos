"""Reprice both histories. Grow only currently executable moves in a priority queue."""
import argparse
from array import array
from bisect import bisect_right
from hashlib import sha256
from heapq import heappush, heappop
from itertools import accumulate
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
EVIDENCE = HERE.parent/"docs/sdk/v1/evidence"
if not EVIDENCE.is_dir():
    EVIDENCE = HERE.parent/"architecture/evidence"
N = 65536
BYTES = 192
SHARED = 640
ROWS = 3


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def read(path):
    return json.loads(path.read_bytes())


def vector(folder, name, size):
    a = array("I")
    check(sys.byteorder=="little" and a.itemsize==4,"use a little-endian host with uint32")
    with (folder/name).open("rb") as f:
        a.fromfile(f,size)
        check(not f.read(),"trailing input")
    return a


def prices(inputs):
    homes = vector(inputs,"homes.bin",1<<24)
    counts = [sum(homes[i:i+256]) for i in range(0,len(homes),256)]
    check(len(counts)==N and min(counts)>0,"empty region")
    total = sum(counts)
    scale = {10**6:"million",10**9:"billion"}[total]
    ranks = vector(inputs,"order.bin",total//1000)
    previous = read(EVIDENCE/("growth-"+scale+"-independent.json"))["outcomes"]
    histogram, ordered = sha256(homes).hexdigest(), sha256(ranks).hexdigest()
    check(histogram==previous["histogram"] and ordered==previous["hotRankDigestById"],"population")
    cumulative = list(accumulate(counts,initial=0))
    units = counts.copy()
    for rank in ranks:
        units[bisect_right(cumulative,rank)-1]+=8990
    volume = list(accumulate(units,initial=0))
    common = dict(histogram=histogram,hotRankDigestById=ordered,total=total,peak=max(units),units=sum(units),
                  writers=N,unit=BYTES,shared=ROWS,common=SHARED,extra=8990)

    def walk(shape, max_records=total, max_units=sum(units)):
        heap = []
        active = {(i,i+1) for i in range(N)}

        def propose(a,m,b):
            records = cumulative[b]-cumulative[a]
            weight = volume[b]-volume[a]
            if records<=max_records and weight<=max_units:
                heappush(heap,(records,b-a,a,m,b,weight))

        if shape=="balanced":
            for first in range(0,N,2):
                propose(first,first+1,first+2)
        else:
            propose(N-2,N-1,N)
        result = []
        while heap:
            records,width,a,m,b,amount = heappop(heap)
            active.remove((a,m))
            active.remove((m,b))
            active.add((a,b))
            result.append((a,m,b,amount,records,BYTES*records+SHARED))
            if width==N:
                continue
            if shape=="chain":
                check(b==N and (a-1,a) in active,"chain")
                propose(a-1,a,b)
            elif (a//width)%2:
                if (a-width,a) in active:
                    propose(a-width,a,b)
            elif (b,b+width) in active:
                propose(a,b,b+width)
        check(len(active)+len(result)==N,"active")
        return result

    def profile(path, goal=1, budget=None):
        copied = repeated = moves = 0
        digest = sha256()
        for row in path:
            if moves==N-goal or (budget is not None and copied+row[-1]>budget):
                break
            copied+=row[-1]
            repeated+=row[-2]
            moves+=1
            digest.update((",".join(map(str,row))+"\n").encode())
        return dict(after=N-moves,minimumWriters=N-len(path),
                    reason="target" if N-moves==goal else "constraints" if moves==len(path) else "budget",
                    nextBytes=None if moves==len(path) else path[moves][-1],copiedBytes=copied,
                    copiedRows=repeated+ROWS*moves,recordCopies=repeated,savedSharedBytes=SHARED*moves,
                    savedSharedRows=ROWS*moves,steps=moves,digest=digest.hexdigest())

    answer = {}
    for shape in ("balanced","chain"):
        work = walk(shape)
        limited = walk(shape,(total+2047)//2048,max(max(units),(sum(units)+1023)//1024))
        profiles = dict(all=profile(work),leave4096=profile(work,4096),
                        onePass=profile(work,budget=BYTES*total+N*SHARED),capacity=profile(limited))
        paid = profiles["all"]["recordCopies"]
        prediction = 16*total if shape=="balanced" else sum((min(i+1,N-1))*v for i,v in enumerate(counts))
        check(paid==prediction and len(work)==N-1,"depth check")
        answer[shape] = dict(**common,firstChoices=N//2 if shape=="balanced" else 1,profiles=profiles)
    return dict(experiment=1,method="prefix counts and active heap",outcomes=answer)


if __name__=="__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--inputs",type=Path,required=True)
    p.add_argument("--check",type=Path)
    p.add_argument("--compare",type=Path,nargs="+")
    args = p.parse_args()
    report = prices(args.inputs)
    if args.check:
        check(report==read(args.check),"archived prices")
    for path in args.compare or []:
        sdk = read(path)
        check(sdk["outcomes"]==report["outcomes"][sdk["shape"]],str(path))
    print(json.dumps(report,indent=2))
