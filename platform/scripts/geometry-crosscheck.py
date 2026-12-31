"""Recompute the billion-user placement census using an independent C++17 executable.

Usage from platform/: python3 scripts/geometry-crosscheck.py [geometry.mjs report]
The extra cases assign synthetic request weights, without sending any requests.
"""
from array import array
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys
import tempfile

HERE = Path(__file__).resolve().parent
EVIDENCE = HERE.parent / "docs/sdk/v1/evidence"
if not EVIDENCE.is_dir():
    EVIDENCE = HERE.parent / "architecture/evidence"
if len(sys.argv) > 2 or sys.argv[1:] == ["--help"]:
    print("Usage: python3 geometry-crosscheck.py [placement.json from a --billion run]")
    sys.exit(0 if len(sys.argv) == 2 else 2)
REPORT = json.loads((Path(sys.argv[1]) if len(sys.argv) > 1 else EVIDENCE/"geometry-linux-x64.json").read_text())
if REPORT.get("experiment") != 1 or REPORT.get("homeBits") != 24 or REPORT.get("split") != "0" * 12:
    raise SystemExit("Use an Admetos geometry v1 placement report")
FULL = next((r for r in REPORT["rows"] if r["users"] == 1_000_000_000 and r["mode"] == "team"), None)
SMALL = next((r for r in REPORT["rows"] if r["users"] == 1_000_000 and r["mode"] == "team"), None)
if FULL is None or SMALL is None or "homes" not in FULL:
    raise SystemExit("Generate the complete placement report with --billion first")


def census():
    if sys.byteorder != "little" or array("I").itemsize != 4:
        raise SystemExit("This experiment requires a little-endian uint32 array")
    with tempfile.TemporaryDirectory() as temp:
        exe = Path(temp) / "census"
        subprocess.run(["g++", "-O3", "-std=c++17", str(HERE / "geometry-crosscheck.cpp"), "-o", str(exe)], check=True)
        counts, popular = array("I"), array("I")
        with subprocess.Popen([str(exe)], stdout=subprocess.PIPE) as proc:
            counts.fromfile(proc.stdout, 2**24)
            popular.fromfile(proc.stdout, 2**24)
            if proc.stdout.read() or proc.wait() != 0:
                raise SystemExit("Failed to read both histograms")
        return counts, popular


def check(values, expected):
    observed = sha256(values).hexdigest()
    if observed != expected["digest"] or sum(values) != expected["sum"]:
        raise SystemExit(f"Census mismatch at {len(values)} buckets")
    return observed


def group(values, n):
    width = len(values) // n
    return array("I", (sum(values[i:i + width]) for i in range(0, len(values), width)))


def peaks(all_users, popular, depth):
    # A popular account has 8991 units for every other account's single unit.
    # 1M * 8991 / (1M * 8991 + 999M) = 0.9.
    n = 1 << depth
    total = 9_990_000_000
    users = group(all_users, n) if depth < 24 else all_users
    hot = group(popular, n) if depth < 24 else popular
    maximum = max(users)
    busiest = max(u + 8990 * p for u, p in zip(users, hot))
    return dict(depth=depth, groups=n, maxUsers=maximum, uniformPeakShare=maximum / FULL["users"],
                maxWeight=busiest, popularPeakShare=busiest / total)


if __name__ == "__main__":
    all_users, popular = census()
    cells = group(all_users, 4096)
    matches = {
        "billionHomes": check(all_users, FULL["homes"]),
        "billionGroups": check(cells, FULL["before"]),
        "millionGroups": check(group(popular, 4096), SMALL["before"]),
    }
    if cells[0] != FULL["prefixChanges"]:
        raise SystemExit("Wrong membership of the split group")
    report = {
        "version": 1, "matches": matches,
        "requestModel": {"standardUsers": 999_000_000, "popularUsers": 1_000_000, "relativeWeight": 8991},
        "splitChildren": [sum(all_users[:2048]), sum(all_users[2048:4096])],
        "concentration": [peaks(all_users, popular, d) for d in (0, 4, 8, 10, 12, 16, 20, 24)],
    }
    if json.loads((EVIDENCE/"geometry-crosscheck.json").read_text()) != report:
        raise SystemExit("Independent counts or weighted loads differ from the retained results")
    print(json.dumps(report, indent=2))
