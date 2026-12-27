"""Independently count the private samples. Use --generate to replay the large census."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
HOME = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"
PATTERNS = ("distinct", "same", "mixed")
DEPTHS = (0, 3, 12)


def check(ok, message):
    if not ok:
        raise ValueError(message)


def wire(obj):
    return json.dumps(obj, separators=(",", ":")).encode()


def histories():
    # Model only the allowed live set. One charge per letter can be outstanding.
    digest = sha256()
    count = 0

    def visit(word, live, accepted, refused, peak, reserved):
        nonlocal count
        n = len(live)
        leaves = [[accepted.count(k), refused.count(k), int(k in live), int(k in accepted)] for k in "AB"]
        root = [len(accepted), len(refused), n, peak]
        digest.update(wire([word, word.count("?"), reserved, root, leaves]) + b"\n")
        count += 1
        if len(word) == 7:
            return
        high = max(reserved, n + 1)
        visit(word + "?", live, accepted, refused, peak, high)
        for k in "AB":
            if k in live:
                visit(word + k.lower(), live - {k}, accepted, refused, peak, reserved)
                visit(word + k, live, accepted, refused + k, peak, high)
            else:
                visit(word + k, live | {k}, accepted + k, refused, max(peak, n + 1), high)

    visit("", set(), "", "", 0, 0)
    check(count == 16878, "incomplete history")
    return dict(count=count, digest=digest.hexdigest())


def samples(sizes):
    # Compute independent occupancies and a closed-form result for the pinned cell.
    def table():
        return {d: [0] * (1 << d) for d in DEPTHS}

    distinct, mixed = table(), table()
    first = HOME("org_example1", "urn:admetos:demo:profile:0")
    focus = {d: first >> (24 - d) for d in DEPTHS}
    results = []
    for i in range(max(sizes)):
        home = HOME("org_example1", f"urn:admetos:demo:profile:{i}")
        for d in DEPTHS:
            cell = home >> (24 - d)
            distinct[d][cell] += 1
            mixed[d][focus[d] if i % 4 == 0 else cell] += 1
        n = i + 1
        if n not in sizes:
            continue
        same = table()
        for d in DEPTHS:
            same[d][focus[d]] = n
        for pattern, counts in zip(PATTERNS, (distinct, same, mixed)):
            totals = []
            for d in DEPTHS:
                rows = []
                for j, offered in enumerate(counts[d]):
                    refused = 0
                    if pattern == "mixed":
                        if d == 0:
                            refused = mixed[3][focus[3]] - 1
                        elif j >> (d - 3) == focus[3]:
                            refused = offered - int(j == focus[d])
                    placed = offered - refused
                    peak = int(placed > 0) + int(pattern == "mixed" and d == 0 and placed > 1)
                    rows.append([placed, refused, 0, peak])
                totals.append(dict(depth=d, accepted=sum(r[0] for r in rows), refused=sum(r[1] for r in rows),
                                   peakOffered=max(counts[d]), peakHeld=max(r[3] for r in rows),
                                   occupied=sum(1 for k in counts[d] if k), digest=sha256(wire(rows)).hexdigest()))
            results.append(dict(pattern=pattern, n=n, results=totals))
    return results


def generate():
    return dict(experiment=1, samples=samples((5, 1_000_000)), histories=histories())


def verify(data, reference, small=False):
    check(data["experiment"] == reference["experiment"] == 1, "pressure version")
    check(data["histories"] == reference["histories"], "release histories")
    sizes = [5] if small else [5, 1_000_000]
    check(data["samples"] == [x for x in reference["samples"] if x["n"] in sizes], "placement mismatch")
    check([r["n"] for r in data["attempts"]] == sizes, "attempts")
    for row in data["attempts"]:
        check(row["series"] == 2 and 1000 <= row["bytes"] <= 1200, "client cardinality")


def review():
    reference = json.loads((BASE / "pressure-independent.json").read_text())
    check(reference["histories"] == histories(), "independent history")
    check(reference["samples"][:3] == samples((5,)), "small samples")
    check(len(reference["samples"]) == 6, "missing census")
    for sample, pattern in zip(reference["samples"][3:], PATTERNS):
        check((sample["pattern"], sample["n"]) == (pattern, 1_000_000), "large sample")
        check([r["depth"] for r in sample["results"]] == list(DEPTHS), "prefix depths")
        for r in sample["results"]:
            check(r["accepted"] + r["refused"] == sample["n"], "placed totals")
    for major in (22, 24):
        data = json.loads((BASE / f"pressure-node{major}.json").read_text())
        check(data["node"].startswith(f"v{major}."), "node version")
        verify(data, reference)
    return dict(histories=reference["histories"]["count"], million=[
        {k: s["results"][-1][k] for k in ("accepted", "refused", "peakOffered", "occupied")}
        for s in reference["samples"][3:]])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--generate", action="store_true", help="write independent history and population report to stdout")
    parser.add_argument("--check", type=Path, help="compare a fresh Node report to the independent reference")
    args = parser.parse_args()
    if args.generate:
        print(json.dumps(generate(), indent=2))
    else:
        if args.check:
            report = json.loads(args.check.read_text())
            baseline = json.loads((BASE / "pressure-independent.json").read_text())
            verify(report, baseline, small=len(report["samples"]) == 3)
        print(json.dumps(review(), indent=2))
