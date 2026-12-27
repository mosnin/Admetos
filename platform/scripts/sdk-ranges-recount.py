"""Rebuild the two-pass range trial without the SDK. Compile the earlier C++17
census, locate each quantile by binary search, enumerate the possible nearer
prefixes within that home and compare every recorded static outcome.
"""
import argparse
from array import array
from bisect import bisect_left
from hashlib import sha256
from itertools import accumulate
import json
from pathlib import Path
from struct import iter_unpack
import subprocess
import sys
import tempfile


HERE = Path(__file__).resolve().parent
WIDTH = 1 << 24
ORG = "org_example1"
URN = "urn:admetos:demo:profile:"
JOBS = [(4096, False), (4097, False), (4096, True)]


def require(ok, msg):
    if not ok:
        raise ValueError(msg)


def encode(data, canonical=False):
    return json.dumps(data, sort_keys=canonical, separators=(",", ":"), ensure_ascii=False).encode()


def describe(items):
    return dict(min=min(items), max=max(items), total=sum(items), digest=sha256(encode(items)).hexdigest())


def moved(before, after):
    a = list(accumulate(before, initial=0))
    b = list(accumulate(after, initial=0))
    require(a[-1] == b[-1], "destination totals")
    return a[-1] - sum(max(0, min(z,w) - max(x,y)) for x,z,y,w in zip(a,a[1:],b,b[1:]))


def ceil(a, b):
    return -(-a // b)


def targets(series, k):
    # target j/k is reached at the end of the first such home
    for j in range(1, k):
        numerator = j * series[-1]
        h = bisect_left(series, ceil(numerator, k)) - 1
        require(k*series[h] < numerator <= k*series[h+1], "crossing")
        yield h, numerator


def details(series, counts, k):
    return {h for h,t in targets(series, k) if t != k*series[h+1] and counts[h] > 1}


def recalculate(n, commands, aggregate=None):
    hot = n // 1000
    hits = array("I")
    first = array("I")
    if aggregate:
        with open(aggregate, "rb") as fh:
            hits.fromfile(fh, WIDTH)
            first.fromfile(fh, WIDTH)
            require(not fh.read(), "trailing bytes")
    else:
        with subprocess.Popen(commands, stdout=subprocess.PIPE) as child:
            hits.fromfile(child.stdout, WIDTH)
            first.fromfile(child.stdout, WIDTH)
            require(not child.stdout.read() and child.wait() == 0, "histogram")

    counts = array("Q", accumulate(hits, initial=0))
    work = array("Q", accumulate((c + 8990*p for c,p in zip(hits,first)), initial=0))
    require(counts[-1] == n and work[-1] == n + 8990*hot and sum(first) == hot, "population")
    maximum = hits.index(max(hits))
    choice = {(k,w): details(work if w else counts, hits, k) for k,w in JOBS}
    homes = {maximum}.union(*choice.values())
    selected = bytearray(WIDTH)
    rows = {h: [] for h in homes}
    for h in homes:
        selected[h] = 1
    raw = subprocess.run([*commands, "--detail"], input=selected, stdout=subprocess.PIPE, check=True)
    last = -1
    for h, i in iter_unpack("<II", raw.stdout):
        require(last < i < n, "id order")
        last = i
        rows[h].append(i)
    for h, ids in rows.items():
        require(hits[h] == len(ids) and first[h] == sum(i < hot for i in ids), "incomplete detail")
        ids.sort(key=lambda i: URN + str(i))

    def prefix(series):
        return [b-a for a,b in zip(series[::4096], series[4096::4096])]

    original, cost = prefix(counts), prefix(work)
    active = WIDTH - hits.count(0)
    biggest = max(hits)
    popular = max(c + 8990*p for c,p in zip(hits,first))
    # A second lower bound on one hidden record, before seeing its detail.
    concentration = max(ceil(c + 8990*p, c) for c,p in zip(hits, first) if p)

    def plan(k, weighted, split):
        series = work if weighted else counts
        by_home = popular if weighted else biggest
        record_bound = concentration if weighted else 1
        if weighted and any(first[h] for h in choice.get((k,weighted), ())):
            record_bound = 8991
        lower = max(ceil(series[-1], k), record_bound if split else by_home)
        marks = []
        points = [(0,0)]
        max_error = 0
        for h,t in targets(series, k):
            options = [
                (counts[h], work[h], dict(home=h)),
                (counts[h+1], work[h+1], dict(home=h+1)),
            ]
            if split and t < k*series[h+1] and hits[h] > 1:
                total = work[h]
                for j,i in enumerate(rows[h]):
                    if j:
                        bound = dict(home=h, orgId=ORG, subject=URN + str(i))
                        options.append((counts[h]+j, total, bound))
                    total += 8991 if i < hot else 1

            def distance(o):
                return abs(k * o[int(weighted)] - t), o[0]

            x,y,bound = min(options, key=distance)
            max_error = max(max_error, distance((x,y))[0])
            if x == n or x == points[-1][0]:
                continue
            require(x > points[-1][0] and y > points[-1][1], "order")
            marks.append(bound)
            points.append((x,y))
        points.append((n,work[-1]))
        size = [b[0]-a[0] for a,b in zip(points, points[1:])]
        load = [b[1]-a[1] for a,b in zip(points, points[1:])]
        partition = dict(rangeVersion=1,appId="demo",prefix="",boundaries=marks)
        out = dict(positions=len(size), internal=sum(len(b)>1 for b in marks),
                   peakLowerBound=lower, maximumError=ceil(max_error,k),
                   counts=describe(size), demand=describe(load),
                   boundaryDigest=sha256(encode([list(b.values()) for b in marks])).hexdigest(),
                   privateBytes=len(encode(partition)), fromDepth12=moved(original,size))
        return out, size

    trials, ordered = [], []
    for k,w in [(1,False), *JOBS]:
        full, _ = plan(k,w,False)
        exact, files = plan(k,w,True)
        detailed = choice.get((k,w), ())
        trials.append(dict(groups=k, weighted=w, inspectedHomes=len(detailed), inspectedRecords=sum(hits[h] for h in detailed),
                           whole=full, exact=exact))
        ordered.append(files)

    m = min(8,biggest)
    cuts = sorted(set((2*biggest*i + m - 1)//(2*m) for i in range(m+1)))
    sizes = [b-a for a,b in zip(cuts,cuts[1:])]
    split = max(ordered[1])
    return dict(histogram=sha256(hits).hexdigest(), popularHistogram=sha256(first).hexdigest(), active=active,
                prefix=dict(counts=describe(original), demand=describe(cost)),
                selected=dict(homes=len(homes), records=sum(map(len, rows.values()))),
                mostPopulated=dict(home=maximum, records=biggest, ids=rows[maximum], oldPeak=biggest, sizes=sizes),
                plans=trials, movement=dict(byOrderedPosition=moved(ordered[1],ordered[2]),
                    changeToDemand=moved(ordered[1],ordered[3]), oneRetiredWriter=split, oneNewPosition=ceil(split,2)))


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
        results = recalculate(n, [str(exe)] + ([] if args.billion else ["--million"]), args.histograms)
    for path in args.report:
        actual = json.loads(path.read_text())
        require(actual["records"] == n and actual["outcomes"] == results, "mismatch " + str(path))
    print(json.dumps(dict(experiment=1, records=n, method="cpp17-python",
                          digest=sha256(encode(results, True)).hexdigest(), outcomes=results), indent=2))


if __name__ == "__main__":
    main()
