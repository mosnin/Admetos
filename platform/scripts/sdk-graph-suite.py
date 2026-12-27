"""Collect local Graph comparisons from a built, installed repository.

A control directory is optional. It contains three previously reviewed source
files specified in graph-checks.md. No remote service or account is used.
"""
import argparse
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
CONTROLS = {
    "node.ts": "54ff053cdaaba05c0830b31fbe0dc07ce2edb0f39ff5194a9da22dd39e9c60af",
    "brief.ts": "263a83fdf9a43b4d0f76b5aaf0f5ef17239f8ca0fdb73fb1ca31b2eb9cb50a39",
    "graph.ts": "db537c93e642bee0217bd3b360bff5ec27cbe798a98cf8e01fc7aa85e5de0307",
}


def run(name, *options):
    command = ["node", str(HERE / ("sdk-" + name + ".mjs")), *options]
    print("+", *command, file=sys.stderr, flush=True)
    return json.loads(subprocess.check_output(command, cwd=HERE.parent, env={
        **os.environ, "WRANGLER_SEND_METRICS": "false", "DO_NOT_TRACK": "1",
    }))


def measure(controls):
    if controls:
        controls = controls.resolve()
        for name, expected in CONTROLS.items():
            if sha256((controls / name).read_bytes()).hexdigest() != expected:
                raise ValueError("Unexpected control source " + name)

    def control(name):
        return "--control=" + str(controls / (name + ".ts"))

    common = ("--worker", "--wide", "--runs=5", "--plan")
    matrix = run("graph-matrix")
    report = dict(protocol=1, runtime=matrix["runtime"], matrix=matrix, events=run("view-worker"))
    if controls:
        report.update(controls=CONTROLS, original=run("graph-check", *common, control("node")),
                      originalPages=run("link-check", "--worker", control("graph")))
    measurements = dict(unindexed=run("graph-check", *common, "--noIndex"),
                        current=run("graph-check", *common),
                        pages=run("link-check", "--worker"),
                        briefs=run("graph-transfer", "--runs=9", *([control("brief")] if controls else [])))
    report.update(measurements)
    # Keep the plan details without repeating entire SQL templates.
    for variant in ("original", "unindexed", "current"):
        if variant not in report:
            continue
        entry = report[variant]
        entry["plans"] = [dict(sql=sha256(sql.encode()).hexdigest(), details=plans)
                          for sql, plans in entry["plans"]]
    return report


def compare(report, reference):
    # New SQLite / workerd builds can have different plans, costs and timings.
    # Check the actual answer bytes independently of that instrumentation.
    for key in ("original", "unindexed", "current", "originalPages", "pages", "briefs"):
        if key not in report:
            continue
        observed = [r["digest"] for r in report[key]["report"]]
        expected = [r["digest"] for r in reference[key]["report"]]
        if observed != expected or report[key].get("large", {}).get("expected") != reference[key].get("large", {}).get("expected"):
            raise ValueError("Different Graph result for " + key)
    for key in ("graphs", "walks", "nodes", "rankings", "searches", "absent"):
        if report["matrix"][key] != reference["matrix"][key]:
            raise ValueError("Different sample " + key)
    for key in ("accepted", "finalRevision"):
        if report["events"][key] != reference["events"][key]:
            raise ValueError("Different publication result " + key)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--controls", type=Path)
    parser.add_argument("--compare", type=Path)
    parser.add_argument("--output", type=Path)
    args = parser.parse_args()
    if args.output and args.output.exists():
        parser.error("--output must name a new file")
    report = measure(args.controls)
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
