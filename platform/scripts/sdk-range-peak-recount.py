"""Independent recount of the peak workload and each binding.
Enumerate all decimal profile identifiers in lexical order with C++17, derive
the exact ranks of the popular subset and use a sparse inverse of the weight
function in Python. No SDK, no run index and no proposed cuts as input.
"""
import argparse
from array import array
from bisect import bisect_left, bisect_right
from hashlib import sha256
from itertools import accumulate
import json
from pathlib import Path
import runpy
from struct import iter_unpack
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
COMMON = runpy.run_path(str(HERE / "sdk-ranges-recount.py"))
WIDTH, ORG, URN = (COMMON[k] for k in ("WIDTH", "ORG", "URN"))
require, encode, describe, moved, ceil = (COMMON[k] for k in ("require", "encode", "describe", "moved", "ceil"))
JOBS = [(1,False), (5,True), (4096,False), (4097,False), (4096,True), (4097,True)]
EXTRA = 8990


def recompute(n, commands, saved):
    hot = n // 1000
    hits, popular, by_id = (array("I") for _ in range(3))
    if saved:
        with open(saved, "rb") as f:
            hits.fromfile(f, WIDTH)
            popular.fromfile(f, WIDTH)
            require(not f.read(), "trailing data")
    else:
        with subprocess.Popen(commands, stdout=subprocess.PIPE) as run:
            hits.fromfile(run.stdout, WIDTH)
            popular.fromfile(run.stdout, WIDTH)
            require(not run.stdout.read() and run.wait() == 0, "census")
    require(sum(hits) == n and sum(popular) == hot, "population")
    positions = subprocess.run([*commands, "--order"], input=memoryview(hits).cast("B"), stdout=subprocess.PIPE, check=True)
    by_id.frombytes(positions.stdout)
    ranks = array("I", sorted(by_id))
    require(len(ranks) == hot and ranks[-1] < n and all(x<y for x,y in zip(ranks,ranks[1:])), "order")
    starts = array("I", accumulate(hits, initial=0))

    def home(rank):
        return bisect_right(starts, rank)-1

    for r in ranks:
        h = home(r)
        require(popular[h] > 0, "recount mismatch")
        popular[h] -= 1
    require(not any(popular), "incomplete recount")
    # W(x) = x + EXTRA * number of popular ranks below x. Its inverse is
    # piecewise linear, flat over each of the intervening weight gaps.
    complete = array("Q", (r+1+(j+1)*EXTRA for j,r in enumerate(ranks)))

    def demand(x):
        return x + EXTRA*bisect_left(ranks,x)

    def inverse(budget):
        count = bisect_right(complete, budget)
        return min(budget - count*EXTRA, ranks[count] if count < hot else n)

    def plan(k, weighted):
        total = demand(n) if weighted else n
        weight = demand if weighted else int

        def trace(limit):
            cuts = [0]
            for _ in range(k):
                b = limit + weight(cuts[-1])
                end = inverse(b) if weighted else min(n,b)
                require(weight(end) <= b and (end == n or weight(end+1)>b), "inverse")
                if end == cuts[-1]:
                    break
                cuts.append(end)
                if end == n:
                    break
            return cuts

        # Start with the entire interval of possible weights. No SDK bound.
        below, finish = 0, total
        while finish-below > 1:
            pivot = (finish+below)//2
            if trace(pivot)[-1] < n:
                below = pivot
            else:
                finish = pivot
        chosen, rejected = trace(finish), trace(below)
        r = rejected[-1]
        require(chosen[-1] == n and r < n and finish == below+1, "threshold")
        counts = [b-a for a,b in zip(chosen,chosen[1:])]
        work = [demand(b)-demand(a) for a,b in zip(chosen,chosen[1:])]
        require(finish == max(work if weighted else counts), "observed maximum")
        runs = 1
        if weighted:
            runs += (ranks[0]>0) + (ranks[-1]<n-1) + 2*sum(a+1<b for a,b in zip(ranks,ranks[1:]))
        return chosen[1:-1], counts, dict(
            groups=k, weighted=weighted, runs=runs, positions=len(counts),
            lowerBound=max(EXTRA+1 if weighted else 1, ceil(total,k)), peak=finish,
            rejected=dict(limit=below, positions=len(rejected)-1, covered=dict(records=r,units=weight(r)),
                          nextWeight=weight(r+1)-weight(r)),
            counts=describe(counts), demand=describe(work))

    trials = [plan(*job) for job in JOBS]
    selected = bytearray(WIDTH)
    rows = {}
    for cuts,_,_ in trials:
        for rank in cuts:
            for r in (rank-1,rank):
                h = home(r)
                selected[h] = 1
                rows[h] = []
    detail = subprocess.run([*commands, "--detail"], input=selected, stdout=subprocess.PIPE, check=True)
    last = -1
    for h,i in iter_unpack("<II", detail.stdout):
        require(last < i < n, "incomplete selection")
        last = i
        rows[h].append(i)
    for h,values in rows.items():
        require(len(values) == hits[h], "selected counts")
        values.sort(key=str)
        for j,i in enumerate(values):
            rank = starts[h]+j
            require(demand(rank+1)-demand(rank) == (EXTRA+1 if i<hot else 1), "rank weight")
            if i < hot:
                require(by_id[i] == rank, "popular rank")

    for cuts,_,result in trials:
        marks = []
        for rank in cuts:
            h = home(rank)
            entry = dict(home=h)
            if home(rank-1) == h:
                entry.update(orgId=ORG, subject=URN+str(rows[h][rank-starts[h]]))
            marks.append(entry)
        partition = dict(rangeVersion=1,appId="demo",prefix="",boundaries=marks)
        result.update(internal=sum(len(b)>1 for b in marks),
                      boundaryDigest=sha256(encode([list(b.values()) for b in marks])).hexdigest(),
                      privateBytes=len(encode(partition)))
    groups = [counts for _,counts,_ in trials]
    return dict(histogram=sha256(hits).hexdigest(), hotRankDigestById=sha256(by_id).hexdigest(),
                hotRankDigest=sha256(ranks).hexdigest(),
                selected=dict(homes=len(rows),records=sum(map(len,rows.values()))),
                plans=[result for _,_,result in trials],
                movement=dict(byOrderedPosition=moved(groups[2],groups[3]),
                              weightedByOrderedPosition=moved(groups[4],groups[5]),
                              changeToDemand=moved(groups[2],groups[4])))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("report", type=Path, nargs="*")
    parser.add_argument("--billion", action="store_true")
    parser.add_argument("--histograms", type=Path, help="Reuse raw output of the same C++ census")
    args = parser.parse_args()
    require(sys.byteorder == "little" and array("I").itemsize == 4, "little-endian uint32 required")
    n = 1_000_000_000 if args.billion else 1_000_000
    with tempfile.TemporaryDirectory() as folder:
        exe = Path(folder) / "census"
        subprocess.run(["g++", "-O3", "-std=c++17", str(HERE/"geometry-crosscheck.cpp"), "-o", str(exe)], check=True)
        outcomes = recompute(n, [str(exe)] + ([] if args.billion else ["--million"]), args.histograms)
    for path in args.report:
        actual = json.loads(path.read_text())
        require(actual["records"] == n and actual["outcomes"] == outcomes, "mismatch " + str(path))
    print(json.dumps(dict(experiment=1, records=n, method="cpp17-python",
                          digest=sha256(encode(outcomes, True)).hexdigest(), outcomes=outcomes), indent=2))


if __name__ == "__main__":
    main()
