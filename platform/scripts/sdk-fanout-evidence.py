"""Reconstruct the expected webhook outcomes independently of the event handler."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy

ROOT = Path(__file__).resolve().parent
BASE = (ROOT.parent / ("architecture" if ROOT.name == "checks" else "docs/sdk/v1")) / "evidence"
SQL = runpy.run_path(str(ROOT / "sdk-fanout-sql.py"))
# Name, total subscriptions in this workspace, original candidates, v1 matches
# before audience and grant checks, successful database calls.
FIXTURES = [
    ("empty", 0, 0, 0, 2), ("only other", 1, 1, 0, 2), ("only target", 1, 1, 1, 6),
    ("dozens", 33, 33, 1, 6), ("none", 4096, 4096, 0, 2), ("sparse", 4097, 4097, 1, 6),
    ("mixed", 4108, 4107, 9, 32), ("unavailable", 34, 34, 2, 2), ("gone", 33, 0, 0, 1),
    ("broadcast", 32, 32, 32, 130), ("private", 4098, 4098, 2, 6), ("final", 4103, 4101, 4, 6),
    ("other history", 4097, 1, 1, 6), ("unrelated history", 4097, 4097, 1, 2),
    ("matching history", 4097, 4097, 4097, 2), ("approval", 33, 33, 1, 6), ("old shape", 34, 34, 2, 10),
]


def check(condition, message):
    if not condition:
        raise ValueError("webhook comparison: " + message)


def load(part):
    return json.loads((BASE / ("webhooks-" + part + ".json")).read_bytes())


def outcome(index, name):
    org = f"org_sample{index:03d}"
    holder = org + "-"
    normal, installed, due, timers, disabled = [], [], [], [], []
    removal = name.endswith("history") or name == "final"
    publisher = "accounts" if removal else "govern" if name == "approval" else "notes"
    if name in ("only target", "dozens", "sparse", "mixed"):
        installed.append("desk")
        normal.append("exact")
        timers.append([holder+"exact", 120, 1999800])
    if name == "mixed":
        installed += ["usage", "owner", "reader", "alert", "feed", "narrowed", "missing"]
        normal += ["duplicate", "app", "global", "cross", "cross-all"]
        disabled = [[holder+"missing", "uninstalled"], [holder+"narrowed", "not_granted"]]
    elif name == "unavailable":
        installed = ["outage", "desk"]
    elif name == "broadcast":
        installed = ["group-"+str(i) for i in range(4)]
        normal = ["all-"+str(i) for i in range(32)]
    elif name == "private":
        normal, installed = ["permitted"], ["stored"]
    elif removal:
        if name in ("final", "other history"):
            normal, installed = ["control"], ["console"]
        if name != "other history":
            installed.append("removed")
            due = ["current", "recent"] if name == "final" else ["current"]
    elif name == "approval":
        normal, installed = ["accepted"], ["review"]
    elif name == "old shape":
        normal, installed = ["prefix", "global"], ["reader", "viewer"]

    queue = ["normal "+holder+k for k in normal] + ["final "+holder+k for k in due]
    if name == "approval":
        queue.append("approval")
    held = [[holder+k, True] for k in normal]
    if name == "mixed":
        held.append([holder+"prefix", False])
    realtime = [] if name in ("private","unavailable","gone") else [f"org:{org}:events", f"org:{org}:app:{publisher}"]
    settle = "retry 30" if name == "unavailable" else "ack"
    event = dict(grants=sorted(installed), finals=["removed"] if due else [], queue=sorted(queue), timers=timers,
                 realtime=realtime, settle=[settle], disabled=disabled, held=sorted(held))
    return dict(signature=sha256(json.dumps(event, separators=(",", ":")).encode()).hexdigest(), granted=len(installed),
                queued=len(queue), timers=len(timers), result=settle, held=len(held))


def handler(report, layout, worker, strict=True):
    old = layout == "before"
    active = layout in ("current","rolling")
    complete = layout == "current"
    check(report["experiment"] == 1 and report["index"] is active and bool(report["runtime"]) == worker, "environment")
    check(report.get("finalIndex", False) is complete, "second index")
    for label in ("normal","final"):
        forced = active if label == "normal" else complete
        statement, args = SQL["sql"]("before" if old else "forced" if forced else "fallback", label=="final")
        capture = report["statements"][label]
        check((statement,len(args)) == (capture["sql"],capture["bind"]), "statement " + label)
        if forced:
            plan = " ".join(capture["plan"])
            check("INDEX subscription_filter (orgid=? AND filter=?)" in plan, "active filter")
            if label == "final":
                check("INDEX subscription_filter_final (orgid=? AND app=? AND filter=?)" in plan, "final filter")
    unknown = report["statements"]["legacy"]
    check(unknown["bind"] == 1 and "filter IN" not in unknown["sql"], "unknown type")
    rows = report["rows"]
    check(len(rows) == len(FIXTURES), "incomplete run")
    for i, (name, total, original, relevant, calls) in enumerate(FIXTURES):
        row = rows[i]
        seen = original if old or name == "old shape" else relevant
        decision = outcome(i,name)
        if "admission" in report:
            # Read the event and candidates. At most one page can take the
            # initial fan-out here. The mixed case also disables two filters,
            # offers the paused destination and checks its send window.
            calls = 1 if name=="gone" else 2 + int(decision["held"]>0) + (4 if name=="mixed" else 0)
        expected = dict(name=name, subscriptions=total, candidates=seen, relevant=relevant, calls=calls, **decision)
        if not old:
            final = name == "final" or name.endswith("history")
            missing = not active or (final and not complete)
            expected.update(attempts=0 if name=="gone" else 2 if name!="old shape" and missing else 1)
        check({k:row[k] for k in expected} == expected, f"{layout} {name}")
        check((row["bytes"]==0 if name=="gone" else row["bytes"]==2 if seen==0 else row["bytes"]>2), "transfer")
        if worker and name != "gone":
            check(row["rowsRead"] >= seen, "reported reads")
            if strict and complete:
                check(row["rowsRead"] <= seen+15, "candidate overhead")
        else:
            check(row["rowsRead"] is None, "unexpected read count")
    return {r["name"]:r for r in rows}


def sql_review():
    expected = [(kind,n,False) for n in (1,32,4096,65536) for kind in ("none","one","dense")]
    expected += [(kind,4096,True) for kind in ("none","off","other","past","uniform","owed","dense")]
    observations = {}
    membership = {}
    for report in (load("sql"),load("sql-346")):
        version = report["sqlite"]
        check(version not in observations and report["experiment"] == 1, "SQLite profile")
        check([(r["kind"],r["n"],r["final"]) for r in report["cases"]] == expected, "SQL coverage")
        costs = {}
        for case in report["cases"]:
            n, kind, final = case["n"], case["kind"], case["final"]
            label = (kind, n, final)
            count = int(final) + (n if kind in ("dense","owed") else int(kind=="one"))
            check(case["matched"] == count and membership.setdefault(label,case["digest"]) == case["digest"], "candidate set")
            size = case["bytes"]
            check(size["absent"]==0 and all(size[x]>0 and size[x]%4096==0 for x in ("split","combined")), "index pages")
            old = int(final) + (0 if kind in ("off","other") else n)
            entries = case["methods"]
            check(set(entries) == {"before","combined","fallback","automatic","ordered","forced"}, "SQL comparison")
            for method, run in entries.items():
                check(run["instructions"] > 0 and run["rows"] == (old if method=="before" else count), "query result")
                plan = report["plans"][run["plan"]]
                if method == "forced":
                    check(sum("INDEX subscription_filter" in line for line in plan) == 1+int(final), "SQLite plan")
                    check(not any("TEMP B-TREE" in line for line in plan), "sort")
            if n == 65536 or kind == "uniform":
                costs[kind] = {key:entry["instructions"] for key,entry in entries.items()}
        observations[version] = costs
    return dict(fixtures=len(expected), queries=len(expected)*len(observations)*6, costs=observations)


def review():
    keys = load("keys")
    boundary = 185 * 184 // 2
    check(keys == dict(experiment=1, events=27, filters=17657, comparisons=17657*27, matched=27*6,
                       useful=52, frequency=[[1,27],[3,18],[9,6],[27,1]], subsets=27*64, complete=27,
                       singleOmissions=27*6, boundary=boundary, overLimit=boundary, outside=20), "SDK grammar")
    seen, code, reads = {}, {}, {}
    layouts = ("before", "fallback", "rolling", "current")
    for layout in layouts:
        for major in (22,24):
            for worker in (True,False):
                report = load(layout+("-d1" if worker else "")+"-node"+str(major))
                check(report["node"].startswith(f"v{major}."), "Node runtime")
                for part in ("implementation",) if layout=="before" else ("implementation","selection","contract"):
                    key = (layout=="before", part)
                    digest = report[part]
                    check(len(bytes.fromhex(digest))==32 and code.setdefault(key,digest)==digest, "implementation identity")
                rows = handler(report,layout,worker)
                counters = {k:r["rowsRead"] for k,r in rows.items()} if worker else None
                if worker:
                    check(reads.setdefault(layout,counters)==counters, "D1 runtime comparison")
                shared = [{k:v for k,v in row.items() if k!="rowsRead"} for row in rows.values()]
                check(seen.setdefault(layout,shared)==shared, "worker parity")
    check(code[True,"implementation"] != code[False,"implementation"], "control identity")
    SQL["compare_statements"]()
    sample = next(i for i, r in enumerate(seen["before"]) if r["name"]=="sparse")
    sparse = {layout:dict(rows=seen[layout][sample]["candidates"], bytes=seen[layout][sample]["bytes"],
                          d1Reads=reads[layout]["sparse"]) for layout in layouts}
    check(sparse["before"] == dict(rows=4097,bytes=681503,d1Reads=4098), "before selection")
    check(sparse["current"] == dict(rows=1,bytes=172,d1Reads=8), "after selection")
    return dict(comparisons=keys["comparisons"], handlers=len(layouts)*4*len(FIXTURES), sparse=sparse,
                reads=reads, sql=sql_review())


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--observe", nargs=2, action="append", default=[], metavar=("LAYOUT","PATH"),
                        help="check a new worker report for before, fallback, rolling or current")
    result = review()
    for layout, path in parser.parse_args().observe:
        check(layout in result["reads"], "layout")
        data = json.loads(Path(path).read_bytes())
        handler(data, layout, bool(data["runtime"]), strict=False)
    print(json.dumps(result, indent=2))
