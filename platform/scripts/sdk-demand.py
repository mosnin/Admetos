"""Count reachable batches by adding occupied single gates. Compare the installed integer assignments."""
import argparse
from collections import Counter
from hashlib import sha256
from itertools import combinations_with_replacement, product
import json
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"
home = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]
population = runpy.run_path(str(HERE / "sdk-demand-population.py"))


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def load(name):
    return json.loads((BASE / (name + ".json")).read_text())


def minima(size):
    # The exponents of seven formal variables describe multiplicities of ?, A, B, A0, A1, B0, B1.
    # A product of two monomials concatenates their contents. Truncate by total degree at size <= 7.
    # A 3-bit field for each exponent therefore cannot carry into a neighbour.
    terms = []
    for n in range(size + 1):
        for word in combinations_with_replacement(range(7), n):
            p = tuple(word.count(i) for i in range(7))
            key = sum(d << (3*i) for i, d in enumerate(p))
            terms.append((p, key, n))
    terms.sort()
    answers = {}
    columns = [(t, w, c) for t, w, c in product(range(1,5), range(1,4), range(1,4))]
    for t, w, c in columns:
        single = [set() for _ in range(t+1)]
        for p, key, degree in terms:
            if (0 < degree <= t and p[1]+p[3]+p[4] <= w and p[2]+p[5]+p[6] <= w and
                    p[3]+p[5] <= c and p[4]+p[6] <= c):
                single[degree].add(key)
        # Keep the first power of the polynomial to contain each possible batch.
        first = {0: 0}
        power = [{0}] + [set() for _ in range(size)]
        for n in range(1, size + 1):
            extra = [set() for _ in power]
            for used, prior in enumerate(power):
                for more in range(1, min(t, size-used)+1):
                    for code in prior:
                        for slot in single[more]:
                            value = code + slot
                            if value not in first:
                                first[value] = n
                                extra[used+more].add(value)
            power = extra
        require(len(first) == len(terms), "unreachable term")
        answers[t,w,c] = first
    values = bytes(answers[column][key] for _, key, _ in terms for column in columns)
    return dict(size=size, batches=len(terms), tested=len(values), slots=sum(n for _, _, n in terms)*len(columns),
                byMinimum=[values.count(i) for i in range(size+1)], digest=sha256(values).hexdigest())


def review_case(rows, peak, limits, available, replay=True):
    def fields(values):
        return dict(zip(("total", "perWorkspace", "perCell"), values))
    required = [(n+cap-1)//cap for n, cap in zip(peak, limits)]
    minimum = max(required)
    require(minimum <= available, "capacity of example")
    return dict(rows=rows, used=min(available,peak[0]), slots=peak[0] if replay else 0, review=dict(
        kind="fits", available=available, peak=fields(peak), required=fields(required), minimum=minimum))


def examples(small):
    outcomes = dict(five=review_case(5, [5,5,5], [8,8,8], 1),
                    greedy=review_case(3, [6,4,4], [3,2,2], 2))
    if not small:
        def peak(n, amount, split):
            orgs = Counter()
            cells = Counter()
            for i in range(n):
                org = f"org_test{i%1024:06d}"
                address = home(org, f"urn:admetos:demo:profile:{i}")
                depth = 13 if split and address < 4096 else 12
                orgs[org] += amount
                cells[depth,address >> (24-depth)] += amount
            return n*amount, max(orgs.values()), max(cells.values())
        outcomes.update(
            burst=review_case(12500, peak(12500,12,True), [512,64,4], 293),
            cycle=review_case(65536, [65536,2,2], [32768,1,1], 2, False),
            billion=review_case(100, peak(100,10_000_000,False), [1_000_000,10_000,100_000], 1000, False))
    return outcomes


def verify(report, search, cases):
    require(set(report) == {"experiment","node","all","scenarios","observed","concentration"} and report["experiment"] == 1,
            "demand report")
    bins = load("workload-ranges")["population"]
    peak = max(x+y for x,y in zip(bins[::2], bins[1::2]))
    require(len(bins)==8192 and sum(bins)==10**9 and peak == 245818, "one workspace census")
    controls = [dict(kind="shortfall",available=1000,minimum=max(10**6,(n+243)//244),
                     peak=dict(total=10**9,perWorkspace=10**9,perCell=n),
                     required=dict(total=1000,perWorkspace=10**6,perCell=(n+243)//244)) for n in (peak,10**9)]
    require(report["concentration"] == controls, "single workspace and hot record")
    require(report["all"] == search and report["scenarios"] == cases, "minimum or assignment differs")
    require(min(report["observed"][k] for k in ("checkedMs", "casesMs", "rssKiB")) > 0, "trial observations")


def review():
    search, cases = minima(7), examples(False)
    for version in (22,24):
        report = load(f"gate-demand-node{version}")
        require(report["node"].startswith(f"v{version}."), "assignment version")
        verify(report, search, cases)
    measurements = {}
    for label, n in (("million",10**6), ("billion",10**9)):
        control = load(f"gate-demand-{label}-independent")
        data = control["outcome"]
        lo, hi = data["smallest"], data["largest"]
        require(0 < lo <= n/4096 <= hi and len(bytes.fromhex(data["histogram"])) == 32, "cell observations")
        require(control == population["expected"](n,lo,hi,0,data["histogram"]), "reference")
        for version in (22,24):
            node = population["compare"](load(f"gate-demand-{label}-node{version}"),control)
            require(node.startswith(f"v{version}."), "population version")
        measurements[label] = data["review"]
    return dict(search=search, scenarios=cases, concentration=report["concentration"], distinctWorkspaces=measurements)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", type=Path, help="review a fresh assignment report instead of the archived results")
    args = parser.parse_args()
    if args.check:
        report = json.loads(args.check.read_text())
        size = report["all"]["size"]
        require(size in (3,7), "size")
        verify(report, minima(size), examples(size == 3))
        print("Verified", report["all"]["tested"], "batch minima and", len(report["scenarios"]), "examples")
    else:
        print(json.dumps(review(), indent=2))
