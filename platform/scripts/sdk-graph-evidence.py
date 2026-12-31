"""Review the retained SDK Graph reports. This does not contact a service."""
import json
from math import isfinite
from pathlib import Path
from itertools import product

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"


def load(name):
    return json.loads((BASE / (name + ".json")).read_bytes())


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def comparison(report):
    runtime = report["runtime"]
    check(report["protocol"] == 1 and set(report["controls"]) == {"node.ts", "brief.ts", "graph.ts"}, "source comparison")
    matrix = report["matrix"]
    check(matrix["runtime"] == runtime and matrix["graphs"] == 2**6 * 2**4 == matrix["rankings"] == matrix["searches"]
          and matrix["nodes"] == 4*matrix["graphs"] == 2*matrix["absent"] and matrix["walks"] == 3*matrix["nodes"],
          "visible graphs")
    events = report["events"]
    check(events["engine"] == "local workerd" and events["accepted"] == events["finalRevision"] == 6, "published views")
    by_group = {}
    costs = {}
    for variant in ("original", "unindexed", "current"):
        run = report[variant]
        check(run["runtime"] == runtime and run["control"] == (variant == "original") and
              run["sqlite"] == matrix["sqlite"] and run["workerd"] and run["wide"] and run["runs"] == 5 and
              run["objects"] == 33454 and run["links"] == 35140, "graph sample")
        check(run["statements"] == events["statements"] - (variant != "current"), "migration delta")
        check(all(len(plan["sql"]) == 64 and plan["details"] for plan in run["plans"]), "missing plans")
        indexes = {row["name"]: row["bytes"] for row in run["indexes"]}
        costs[variant] = indexes.pop("links_same_as_reverse", 0)
        check((costs[variant] > 0) == (variant == "current"), "reverse lookup index")
        rows = {}
        for item in run["report"]:
            row = item.copy()
            ms = row.pop("sqliteMedianMs")
            check(ms > 0 and isfinite(ms) and 0 < row["maxParams"] <= 100 and
                  0 < row["maxRows"] <= row["rows"] and row["sql"] > 0 and row["visited"] > 0, "observation")
            rows[(row["org"], row["mode"])] = row
        check(len(rows) == len(run["report"]) == 24, "walk fixtures")
        by_group[variant] = rows
    before, unindexed, after = (by_group[k] for k in ("original", "unindexed", "current"))
    check(before.keys() == unindexed.keys() == after.keys(), "paired inputs")
    changed = {k for k in before if before[k]["digest"] != after[k]["digest"]}
    check(changed == {("hiddenBridge", "node"), ("hiddenFan", "node")}, "visibility differences")
    check(after["hiddenBridge", "node"]["names"] == 1 and after["hiddenFan", "node"]["names"] == 2
          and not after["hiddenFan", "node"]["truncated"], "filter before reachability")
    for key in before:
        lookups = [dict(r[key], visited=None) for r in (unindexed, after)]
        check(lookups[0] == lookups[1], "changed answer under index rollout")
    for name, given in (("star59", 182), ("star199", 602), ("star5000", 602)):
        key = (name, "walk")
        check(before[key]["sql"] == given and after[key]["sql"] == 4, "fan statements")
    for size, pattern in product((59, 199), ("fan", "line")):
        row = after[pattern + str(size), "walk"]
        check(row["nodes"] == size+1 and row["names"] == size*32+1 and not row["truncated"], "large walk")
    check(all(after[k]["truncated"] for k in [("chain33","node"), ("dense33","node"), ("star5000","walk")]), "bounds")
    check(all(after[(org, "node")]["visited"] < before[(org, "node")]["visited"] for org in ("sparse", "interleaved")), "arrival index")
    check(after["dense33", "node"]["visited"] > before["dense33", "node"]["visited"], "dense example")
    check(after["star5000", "walk"]["visited"] < unindexed["star5000", "walk"]["visited"], "reverse index benefit")
    return by_group, costs


def links(report):
    original, pages = report["originalPages"], report["pages"]
    for page in (original, pages):
        check(page["runtime"] == report["runtime"] and page["workerd"] and len(page["report"]) == 12, "page sample")
    check(original["control"] and not pages["control"], "page control")
    samples = {}
    for before, after in zip(original["report"], pages["report"]):
        check(dict(before, visited=None) == dict(after, visited=None), "page or cursor changed")
        check(before["sql"] == after["sql"] == 2 and 0 < after["visited"] <= before["visited"], "page visits")
        samples[after["direction"],after["n"]] = [before["visited"], after["visited"]]
    for direction in ("outgoing", "incoming"):
        check(samples[direction, 10999] == [11013,14] and samples[direction,8998] == [12012,3014], "cursor seek")
    large = pages["large"]
    check(original["large"]["full"] == large["full"] and large["projected"]["digest"] == large["expected"] ==
          original["large"]["expected"] and large["accepted"] == [False, True] and
          large["projected"]["bytes"] <= 2**20 < large["full"]["bytes"], "transfer projection")
    return samples


def briefs(report):
    brief = report["briefs"]
    limits = brief["limits"]
    check(brief["runtime"] == report["runtime"] and brief["runs"] == 9 and brief["control"] and
          limits["graphBytes"] == 2**20 and limits["briefNodes"] == 60 and limits["briefChars"] == 16000 and
          brief["paddedBytes"] <= limits["graphBytes"], "brief limits")
    size_rows = {}
    for item in brief["report"]:
        row = item.copy()
        medians = row.pop("medians")
        check(len(medians) == 2 and all(t > 0 and isfinite(t) for t in medians), "assembly timings")
        cap = limits["graphBytes"]
        check(0 < row["nodeBytes"] <= cap and 0 < row["compactBytes"] < row["fullBytes"] and row["compactBytes"] <= cap and
              row["accepted"] == [row["fullBytes"] <= cap, True] and row["chars"] <= limits["briefChars"] and
              row["truncated"] == (row["kept"] < limits["briefNodes"]-1), "brief observation")
        size_rows[row["style"],row["long"],row["width"]] = row
    check(set(size_rows) == set(product(("plain", "title", "multibyte", "large"), (False, True), (1,32))) and
          len(brief["report"]) == 16, "transfer fixtures")
    return size_rows


def review():
    events = load("record-views")
    verified = events["verified"]
    check(events["viewVersion"] == 1 and events["synthetic"] and verified["orders"] == 34992 and
          verified["orders"] * events["inputs"]["decisions"] == verified["prefixes"] == verified["repeats"], "view order")
    a, b = (load("graph-node" + version) for version in ("22", "24"))
    check(a["runtime"].startswith("v22.") and b["runtime"].startswith("v24.") and
          a["controls"] == b["controls"] and a["events"] == b["events"], "runtime agreement")
    groups, costs = comparison(a)
    check(comparison(b) == (groups, costs) and links(a) == links(b), "Graph observations differ between runtimes")
    check(dict(a["pages"], runtime=None) == dict(b["pages"], runtime=None), "page statistics")
    transfers = briefs(a)
    check(transfers == briefs(b), "brief bytes")
    limit = a["briefs"]["limits"]["graphBytes"]
    return dict(orders=verified["orders"], prefixes=verified["prefixes"], repeated=verified["repeats"],
                graphs=a["matrix"]["graphs"], walks=a["matrix"]["walks"], pairedReads=len(groups["current"]),
                reverseIndexBytes=costs["current"], visibilityChanges=2, linkPages=len(a["pages"]["report"]),
                transferCases=len(transfers), ceiling=limit, formerlyTooLarge=sum(r["fullBytes"] > limit for r in transfers.values()),
                maxRegularBytes=max(v["fullBytes"] for v in transfers.values()),
                maxProjectedBytes=max(v["compactBytes"] for v in transfers.values()))


if __name__ == "__main__":
    print(json.dumps(review(), indent=2))
