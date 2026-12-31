"""Reproduce the offline contact census and check an optimal pairing certificate.
Python standard library. One C++ program independently builds the raw tables.
A separate one supplies a permutation with prices. No service or solver package.
"""
import argparse
from array import array
from hashlib import sha256
from itertools import product, permutations
import json
from math import isqrt
from pathlib import Path
import struct
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
SIZES = {"five":5,"million":10**6,"billion":10**9}
CUTS = (12,9,6,2,0)


def require(condition, detail):
    if not condition:
        raise ValueError(detail)


def build(source, folder):
    out = Path(folder)/source
    subprocess.run(["c++","-std=c++17","-O3",str(HERE/(source+".cpp")),"-o",str(out)],check=True)
    return out


def stages(assignment):
    """Move one group at a time through a free position and replay the schedule."""
    n=len(assignment)
    # group i starts at i and wants position assignment[i]
    slots=list(range(n))+[-1]
    incoming=[-1]*n
    for group, target in enumerate(assignment):
        incoming[target]=group
    steps=cycles=moved=0

    def move(left,right):
        require(slots[left]!=-1 and slots[right]==-1,"occupied slot")
        slots[right],slots[left]=slots[left],-1

    for i,target in enumerate(assignment):
        if slots[target]==i:
            continue
        cycles+=1
        move(i,n)
        pos=i
        while incoming[pos]!=i:
            prev=incoming[pos]
            move(prev,pos)
            pos=prev
            steps+=1
            moved+=1
        move(n,pos)
        steps+=2
        moved+=1
    require(slots==incoming+[-1] and steps==moved+cycles,"destination")
    return dict(moved=moved,cycles=cycles,steps=steps)


def certificate(a, rows):
    """Prices bound the value of every permutation. Equality proves optimality."""
    n=isqrt(len(a))
    require(n*n==len(a) and n==len(rows) and all(len(row)==3 for row in rows),"dimensions")
    p,u,v=zip(*rows)
    require(sorted(p)==list(range(n)),"assignment is not a permutation")
    lift=n+1
    score=0
    diagonal=greedy=matched=0
    unused=bytearray([1])*n
    for i in range(n):
        values=a[n*i:n*(i+1)]
        chosen=-1
        best=-1
        for j,x in enumerate(values):
            weight=lift*x+(i==j)
            if unused[j] and weight>best:
                best=weight
                chosen=j
            if u[i]+v[j]<weight:
                raise ValueError("infeasible dual prices")
        require(chosen>=0,"greedy placement")
        greedy+=values[chosen]
        unused[chosen]=0
        diagonal+=values[i]
        matched+=values[p[i]]
        score+=lift*values[p[i]]+(i==p[i])
    move=stages(p)
    require(score==sum(u)+sum(v)==lift*matched+n-move["moved"],"assignment bound differs")
    require(matched>=max(diagonal,greedy),"control")
    if n<=6:
        require((matched,-move["moved"])==max((sum(a[i*n+j] for i,j in enumerate(q)),
                -sum(i!=j for i,j in enumerate(q))) for q in permutations(range(n))),"permutations")
    wire=b"".join(struct.pack("<Iqq",*row) for row in rows)
    return dict(greedy=greedy,identity=diagonal,optimum=matched,score=score,**move,proof=sha256(wire).hexdigest())


def solve(exe, examples):
    with TemporaryDirectory() as d:
        path=Path(d)/"matrices"
        with path.open("wb") as f:
            for data in examples:
                f.write(struct.pack("<I",isqrt(len(data))))
                data.tofile(f)
        with path.open("rb") as f:
            output=subprocess.check_output([exe],stdin=f)
    rows=[tuple(map(int,s.split())) for s in output.splitlines()]
    offset=0
    for data in examples:
        n=isqrt(len(data))
        yield rows[offset:offset+n]
        offset+=n
    require(len(rows)==offset,"incomplete pairing output")


def exhaustive(exe):
    examples=[array("I",p) for n in (2,3) for p in product(range(2),repeat=n*n)]
    examples.extend([array("I",[2_000_000_000]),array("I",[999_999_999,1_000_000_000,0,0]),
                     array("I",[10**6]*16),array("I",range(25)),array("I",[0]*36)])
    wins=changed=0
    for i,(a,answer) in enumerate(zip(examples,solve(exe,examples),strict=True)):
        result=certificate(a,answer)
        if i<528:
            wins+=result["greedy"]<result["optimum"]
            changed+=result["identity"]<result["optimum"]
    require((wins,changed)==(142,335),"independent controls")
    for bad in [[(0,0,0),(0,0,0)],[(0,1,0),(1,1,0)],[(1,50,5),(0,50,5)]]:
        try:
            certificate(array("I",[3,0,0,4]),bad)
        except ValueError:
            continue
        raise ValueError("incorrect price or assignment accepted")
    return dict(cases=len(examples),binary=528,beatsGreedy=wins,beatsIdentity=changed,invalid=3)


def census(hist, n):
    require(sum(hist)==n,"population")
    return dict(total=n,smallest=min(hist),largest=max(hist),empty=hist.count(0),digest=sha256(hist).hexdigest())


def coarser(a,old,new):
    ratio=old//new
    b=array("I",[0])*(new*new)
    for i in range(old):
        start=(i//ratio)*new
        for j in range(new):
            left=i*old+j*ratio
            b[start+j]+=sum(a[left:left+ratio])
    return b


def sizes(a,width,total):
    out_count=[]
    in_count=[0]*width
    in_best=[0]*width
    row_bound=0
    for i in range(width):
        row=a[i*width:i*width+width]
        out_count.append(sum(row))
        row_bound+=max(row)
        for j,x in enumerate(row):
            in_count[j]+=x
            if x>in_best[j]:
                in_best[j]=x
    require(sum(in_count)==sum(out_count)==total,"paired population")
    data=dict(links=len(a)-a.count(0),peak=max(a),maxTo=max(in_count),maxFrom=max(out_count),
              diagonal=sum(a[::width+1]),rowBound=row_bound,columnBound=sum(in_best),bound=min(row_bound,sum(in_best)))
    return data,array("I",in_count)


def inspect(source, n, solver):
    raw=[]
    with source.open("rb") as f:
        for _ in range(4):
            entry=array("I")
            entry.fromfile(f,1<<24)
            raw.append(entry)
        require(f.read(1)==b"","trailing histogram data")
    people,agents,x,y=raw
    result=dict(people=census(people,n), agents=census(agents,(n+99)//100), personal=census(x,n), delegated=census(y,n))
    result["sharedHomes"]=sum(bool(a and b) for a,b in zip(people,agents))
    result["peak"]=max(a+b for a,b in zip(people,agents))
    del raw,people,agents
    cuts=[]
    optimal=[]
    width=4096
    for d in CUTS:
        size=2**d
        if size!=width:
            x,y=coarser(x,width,size),coarser(y,width,size)
        width=size
        mine,cols=sizes(x,size,n)
        delegated,other=sizes(y,size,n)
        require(cols==other,"profile disagreement")
        if size==4096:
            result["profiles"]=census(cols,n)
        combined=array("I",(a+b for a,b in zip(x,y)))
        total,double=sizes(combined,size,2*n)
        require(all(2*a==b for a,b in zip(cols,double)),"total demand")
        cuts.append(dict(depth=d,personal=mine,delegated=delegated,total=total))
        answer,=solve(solver,[combined])
        sol=certificate(combined,answer)
        require(sol["identity"]==total["diagonal"] and sol["optimum"]<=total["bound"],"bound")
        optimal.append(dict(depth=d,**sol))
        del combined
    result["cuts"]=cuts
    return dict(experiment=1,profiles=n,result=result,assignments=optimal)


def reproduce(label,counts=None):
    require(sys.byteorder=="little" and array("I").itemsize==4,"little endian uint32")
    with TemporaryDirectory() as folder:
        solver=build("sdk-locality-assignment",folder)
        controls=exhaustive(solver)
        if counts is None:
            exe=build("geometry-crosscheck",folder)
            counts=Path(folder)/"directory"
            with counts.open("wb") as f:
                subprocess.run([exe,"--locality",*([] if label=="billion" else ["--"+label])],stdout=f,check=True)
        return dict(controls=controls,**inspect(counts,SIZES[label],solver))


if __name__=="__main__":
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument("label", choices=SIZES)
    parser.add_argument("--counts",type=Path,help="Use an existing raw --locality file instead of repeating placement")
    parser.add_argument("--installed",type=Path,action="append",default=[])
    parser.add_argument("--check",type=Path)
    args=parser.parse_args()
    outcome=reproduce(args.label,args.counts)
    for report in args.installed:
        doc=json.loads(report.read_text())
        require(all(outcome[k]==doc[k] for k in ("experiment","profiles","result")),"SDK differs")
    if args.check:
        require(outcome==json.loads(args.check.read_text()),"archived comparison differs")
        print("Reproduced directory pairing for",args.label)
    else:
        print(json.dumps(outcome,sort_keys=True,indent=2))
