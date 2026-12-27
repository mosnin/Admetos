"""Dense activity at every ordered rank. Generate a byte per profile and
check selected cuts using a short prefix table and local linear scans.
The inputs directory must be new. No proposed planning result is read.
"""
import argparse
from array import array
from bisect import bisect_right
from functools import lru_cache
from hashlib import sha256
from itertools import accumulate
import json
from mmap import ACCESS_READ, mmap
from pathlib import Path
import runpy
import subprocess
import sys
import tempfile

HERE=Path(__file__).resolve().parent
LIB=runpy.run_path(str(HERE/"sdk-growth-recount.py"))
WIDTH,DEPLOYED,bind_trials,projected,require=(LIB[k] for k in
    ("WIDTH","DEPLOYED","bind_trials","projected","require"))


def compute(values,original):
    n=len(values)
    # Different granularity from every measured SDK index. Scan a short
    # suffix starting at a sampled prefix. No run grouping or file cache.
    step=250
    sums=array("Q",accumulate((sum(values[i:i+step]) for i in range(0,n,step)),initial=0))
    total=sums[-1]
    require(n%step==0 and values.find(bytes([254]))!=-1 and values.find(bytes([0]))==-1,"byte range")
    print("population and units",n,total,file=sys.stderr)

    @lru_cache(maxsize=250_000)
    def weight(rank):
        i=rank//step
        return sums[i]+sum(values[i*step:rank])

    def advance(rank,limit):
        target=weight(rank)+limit
        block=bisect_right(sums,target)-1
        available=target-sums[block]
        pos=block*step
        while pos<n and available>=values[pos]:
            available-=values[pos]
            pos+=1
        return pos

    def free(k):
        def cover(limit):
            points=[0]
            while len(points)<=k and points[-1]<n:
                last=advance(points[-1],limit)
                if last==points[-1]:
                    break
                points.append(last)
            return points

        # A feasible assignment supplies an upper bound. Derive it from
        # fixed cardinalities, independent of the SDK's weighted bound.
        lower=0
        upper=max(weight((i+1)*n//k)-weight(i*n//k) for i in range(k))
        while upper-lower>1:
            p=(lower+upper)//2
            if cover(p)[-1]==n:
                upper=p
            else:
                lower=p
        good=cover(upper)
        bad=cover(lower)
        require(good[-1]==n and bad[-1]<n,"free optimum")
        loads=[[0,b-a,weight(b)-weight(a)] for a,b in zip(good,good[1:])]
        marks=[[0,x,weight(x),values[x-1],values[x]] for x in good[1:-1]]
        fail=[lower,len(bad)-1,bad[-1],weight(bad[-1]),values[bad[-1]]]
        return dict(weighted=True,runs=n,maxPositions=k,peak=upper,positions=len(loads)),loads,marks,fail

    plans=[free(k) for k in (4096,4097)]
    print("free",[(p[0]["maxPositions"],p[0]["peak"]) for p in plans],file=sys.stderr)
    plans.extend(projected(original,weight,advance,254,n,True,(4096,4097,4608)))
    return total,plans


def run(args,work):
    n=1_000_000_000 if args.billion else 1_000_000
    dest=args.inputs
    dest.mkdir()
    for source,exe in (("geometry-crosscheck","census"),("sdk-dense","dense")):
        subprocess.run(["g++","-std=c++17","-O3",str(HERE/(source+".cpp")),"-o",str(work/exe)],check=True)
    commands=[str(work/"census")]+([] if args.billion else ["--million"])
    raw=args.homes
    if raw is None:
        raw=work/"hist.bin"
        with raw.open("xb") as f:
            subprocess.run(commands,stdout=f,check=True)
    counts=array("I")
    with raw.open("rb") as f:
        counts.fromfile(f,WIDTH)
    require(sum(counts)==n,"wrong population")
    with (dest/"homes.bin").open("xb") as f:
        counts.tofile(f)
    offsets=array("I",accumulate(counts,initial=0))
    original=offsets[::WIDTH//DEPLOYED]
    path=dest/"weights.bin"
    with path.open("xb") as f:
        subprocess.run([str(work/"dense")]+(["--billion"] if args.billion else []),stdout=f,check=True)
    with path.open("rb") as f, mmap(f.fileno(),0,access=ACCESS_READ) as values:
        require(len(values)==n,"missing activity")
        units,trials=compute(values,original)
        digest=sha256(values).hexdigest()
    reports=bind_trials(trials,offsets,counts,commands,dest,saved=args.detail)
    return dict(experiment=1,records=n,method="cpp17-python-heap",
                outcomes=dict(histogram=sha256(counts).hexdigest(),weights=digest,units=units,**reports))


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("--inputs",type=Path,required=True)
    p.add_argument("--homes",type=Path,help="Optional earlier census of the same population")
    p.add_argument("--detail",type=Path,help="Optional earlier detail.bin for these decisions")
    p.add_argument("--billion",action="store_true")
    p.add_argument("--check",nargs="+",type=Path)
    args=p.parse_args()
    require(sys.byteorder=="little" and array("I").itemsize==4,"little-endian uint32 required")
    with tempfile.TemporaryDirectory() as tmp:
        result=run(args,Path(tmp))
    for file in args.check or []:
        other=json.loads(file.read_text())
        require(other["records"]==result["records"] and other["outcomes"]==result["outcomes"],str(file))
    print(json.dumps(result,indent=2))
