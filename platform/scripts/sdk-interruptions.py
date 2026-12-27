"""Compare the Field Notes service runs. Only a common table of counts and public outcomes is retained."""
import argparse
from collections import Counter
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"
POINTS = ["command", "directory", "exchange", "list", "save", "receipt", "grant", "event"]
ROLES = ("person", "agent")
MODES = ("handshake", "modern")
COPIES = ("command", "save", "receipt", "event")


def require(ok, why):
    if not ok:
        raise ValueError(why)


def cases():
    yield "command", "ok"
    for key in POINTS:
        for fault in ("down", "503", "slow", "lost"):
            yield key, fault
        if key in COPIES:
            yield key, "duplicate"
    yield "command", "late"


def verify_row(row):
    key, mode = row["point"], row["fault"]
    label = f"{key} {mode}"
    # Distinguish the request a host made, what actually reached its destination
    # and whether an answer got back. No command retry. One publish retry if due.
    called, executed = {}, {}

    def through(stage, n):
        test = key == stage
        require(not test or n > 0, label + " unreachable")
        before = int(test and mode in ("down", "503"))
        copy = int(test and mode == "duplicate")
        lost = int(test and mode == "lost")
        called[stage] = n
        executed[stage] = n - before + copy
        return n - before - lost

    through("command", 1)
    listed = through("directory", executed["command"])
    # Cold gateway. The first grant is used for listing. A successful list
    # precedes the second grant used for the change.
    opened = through("exchange", listed)
    visible = through("list", opened)
    called["exchange"] += visible
    executed["exchange"] += visible
    through("save", visible)
    changed = int(executed["save"] > 0)
    # Compare answers independently of whether the caller saw a reply.
    first = row["first"]
    receipt = row["evidence"]
    checked = row["check"]
    require(first in ("result", "tool_error", "refused", "reconciliation"), label + " verdict")
    observing = first == "reconciliation"
    through("receipt", 2 + int(observing))
    if observing:
        unavailable = key == "receipt" and mode in ("down", "503", "lost")
        expected = "match" if changed and mode != "late" else "missing"
        require(checked in ("tool_error", "indeterminate", "refused") if unavailable else checked == "result",
                label + " first check")
        require(receipt == (None if unavailable else expected), label + " first evidence")
    else:
        require(receipt is None and checked is None and (first == "result") == bool(changed), label + " first result")
    if key == "receipt" or (key in ("command", "save") and mode in ("late", "lost")):
        require(observing, label + " first recovery")
    pending = key in ("grant", "event") and mode in ("down", "503", "lost")
    allowed = through("grant", changed + int(pending))
    through("event", allowed)
    require(row["final"] == ("match" if changed else "missing") and row["pending"] is pending,
            label + " recovered")
    require(row["called"] == [called[k] for k in POINTS], (label, "calls", row["called"], called))
    require(row["executed"] == [executed[k] for k in POINTS], (label, "executions", row["executed"], executed))
    require(row["accepted"] == executed["event"] and row["fanouts"] == changed, label + " bus")


def verify(report, major):
    require(set(report) == {"format", "node", "order", "matrices", "observations"} and
            report["format"] == 1 and report["node"].startswith(f"v{major}.") and
            report["order"] == POINTS, "host and point order")
    controls = list(cases())
    table = report["observations"]
    require([(r["point"], r["fault"]) for r in table] == controls, "case coverage")
    for row in table:
        require(set(row) == {"point", "fault", "first", "check", "evidence", "final", "pending",
                             "called", "executed", "accepted", "fanouts"}, "public fields")
        verify_row(row)
    matrices = report["matrices"]
    require([(m["mode"], m["caller"]) for m in matrices] == [(a,b) for a in MODES for b in ROLES], "crossing")
    for matrix in matrices:
        require(set(matrix) == {"mode","caller","extraDelayMs"} and
                len(matrix["extraDelayMs"]) == len(POINTS) and
                all(type(n) is int and n >= 3000 for n in matrix["extraDelayMs"]), "delay")
    return table


def capture(folder):
    rows, matrices = [], []
    version = None
    for mode in MODES:
        run = json.loads((folder / (mode + ".json")).read_text())
        require(run["modern"] == (mode=="modern") and run["delay"] == 3000, "full delay required")
        require(not version or run["node"] == version, "runtime changed")
        version = run["node"]
        require(len(run["rows"]) == 76, "row count")
        for role in ROLES:
            table, delays = [], []
            for raw in run["rows"]:
                if raw["kind"] != role:
                    continue
                r = dict(raw)
                r.pop("kind")
                delay = r.pop("delayMs")
                if r["fault"] == "slow":
                    delays.append(delay)
                else:
                    require(delay == 0, "unexpected delay")
                for k in ("called", "executed"):
                    require(set(r[k]) == set(POINTS), "unknown point")
                    r[k] = [r[k][name] for name in POINTS]
                table.append(r)
            require(not rows or rows == table, "results differ between callers or revisions")
            rows = table
            matrices.append(dict(mode=mode, caller=role, extraDelayMs=delays))
    report = dict(format=1, node=version, order=POINTS, matrices=matrices, observations=rows)
    major = int(version[1:].split(".")[0])
    require(major in (22,24), "expected Node 22 or 24")
    verify(report, major)
    return report


def review():
    runs = [verify(json.loads((BASE / f"interruptions-node{v}.json").read_text()), v) for v in (22,24)]
    require(runs[0] == runs[1], "outcomes changed across runtimes")
    rows = runs[0]
    return dict(crossings=8, perCrossing=dict(
        cases=len(rows), first=dict(Counter(r["first"] for r in rows)),
        recovered=dict(Counter(r["final"] for r in rows)),
        pending=sum(int(r["pending"]) for r in rows),
        called={k:sum(r["called"][i] for r in rows) for i,k in enumerate(POINTS)},
        executed={k:sum(r["executed"][i] for r in rows) for i,k in enumerate(POINTS)},
        accepted=sum(r["accepted"] for r in rows), fanouts=sum(r["fanouts"] for r in rows)))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--capture", type=Path, help="Read reports from a complete local E2E run")
    args = parser.parse_args()
    if args.capture:
        # Keep the tables compact. Every row has the same point order.
        result = capture(args.capture)
        lines = [json.dumps(row) for row in result.pop("observations")]
        print(json.dumps(result,indent=2)[:-2] + ',\n  "observations": [\n    ' + ',\n    '.join(lines) + '\n  ]\n}')
    else:
        print(json.dumps(review(),indent=2))
