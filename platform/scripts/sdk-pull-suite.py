"""Compare local pull implementations. See docs/sdk/v1/pull-checks.md.
Use only trusted source trees and an already installed example.
"""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
CONTROLS = {
    "app.ts": "e504f954523621ca011c92ab5de2f1b60dd7bcbdddd95e70a677ccaceb9bd43f",
    "consumers.ts": "23f612f579b8e7c89930225bed270ec29c2882545668cac005c1d2a8fc83935b",
    "receipts.ts": "468ec17adfc4568c8d8897741aa7c6a0e6f5777fba51b2ca9e090e123339cfda",
}
CASES = {
    "current": (),
    "noActive": ("--noActive",),
    "noIndex": ("--noIndex",),
    "catalog": ("--guard", "catalog"),
    "catalogWithoutIndex": ("--guard", "catalog", "--noIndex"),
    "unguardedWithoutIndex": ("--guard", "unguarded", "--noIndex"),
}


def run(script, *options):
    return json.loads(subprocess.check_output(["node", HERE / ("sdk-pull-" + script + ".mjs"), *options],
                                              cwd=HERE.parent))


def measure(options):
    original = ()
    if options.controls:
        for filename, expected in CONTROLS.items():
            if sha256((options.controls / filename).read_bytes()).hexdigest() != expected:
                raise ValueError("Unexpected historical source " + filename)
        original = ("--control", options.controls.resolve())
    runtime = subprocess.check_output(["node", "-v"], text=True).strip()
    cases = ({"original": original} if original else {}) | CASES
    if options.reverse:
        cases = dict(reversed(list(cases.items())))
    example = options.example.resolve()
    report = dict(protocol=1, runtime=runtime, controls=CONTROLS if original else {},
                  order=list(cases), runs=options.runs, fresh=run("worker", example), variants={})
    if original:
        report["upgrade"] = run("worker", example, *original)
    for label, args in cases.items():
        print("Checking", label, file=sys.stderr, flush=True)
        data = run("check", "--worker", "--runs", str(options.runs), *args)
        if data["runtime"] != runtime or not data["workerd"]:
            raise ValueError("Unexpected execution context")
        report["variants"][label] = data
    return report


def compare(report, reference):
    # Performance, plans and allocations can differ. Compare actual decisions.
    for label in ("fresh", "upgrade"):
        if label in report:
            for key, value in reference[label].items():
                if key != "versions" and report[label][key] != value:
                    raise ValueError("Service result differs for " + label)
    for label, data in report["variants"].items():
        def facts(d):
            return [(r["name"], r["digest"], r["receipts"]) for r in d["report"]]
        if facts(reference["variants"][label]) != facts(data):
            raise ValueError("Queue results differ for " + label)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("example", type=Path)
    parser.add_argument("--controls", type=Path)
    parser.add_argument("--reverse", action="store_true")
    parser.add_argument("--runs", type=int, default=7)
    parser.add_argument("--compare", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.output and args.output.exists():
        parser.error("--output must name a new file")
    if not 1 <= args.runs <= 100:
        parser.error("Choose 1 to 100 paired repeats")
    report = measure(args)
    if args.compare:
        compare(report, json.loads(args.compare.read_bytes()))
    output = json.dumps(report, indent=2) + "\n"
    if args.output:
        with args.output.open("x") as out:
            out.write(output)
    else:
        sys.stdout.write(output)


if __name__ == "__main__":
    main()
