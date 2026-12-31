"""Check archived queue answers and measurements without Node, SQLite or a service."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
from statistics import median

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"

SIZES = dict(empty=0, sparse=30010, many=12500, large=500, one=500, hidden=500,
             mixed=1500, four=12500, five=12500, six=12500, sixteen=12500, seventeen=12500, broad=13010)
FAN = dict(four=4, five=5, six=6, sixteen=16, seventeen=17)
ORDER = ["original", "current", "noActive", "noIndex", "catalog", "catalogWithoutIndex", "unguardedWithoutIndex"]
NAMES = """empty absent exact app entity cross anyVerb later capped delayed full middle
large ten hundred stalled expired hot blocked hidden mixed back waiting oneDense four five six sixteen seventeen broad""".split()


def check(ok, detail):
    if not ok:
        raise ValueError(detail)


def wire(value):
    return json.dumps(value, separators=(",", ":")).encode()


def subject(group, n):
    if group == "mixed" and not n % 3:
        return None
    key = "one" if group == "one" else n % 25 if group == "mixed" else n
    return "urn:admetos:notes:note:" + str(key)


def envelope_size(group, n):
    app = "drive" if group == "hidden" else "notes"
    kind = "memory.remembered" if app == "drive" else "note.changed"
    if group in FAN:
        kind = "note.verb" + str(n % FAN[group])
    message = dict(id=f"event-{n:06}", orgid="org_sample_" + group, type=f"com.admetos.{app}.{kind}",
                   time="2026-01-01T00:00:00Z", specversion="1.0", source="adm://" + app,
                   actortype="system", actorid=app, datacontenttype="application/json", data=dict(text=""))
    if subject(group, n) is not None:
        message["subject"] = subject(group, n)
    return len(wire(message)) + (65536 - 11 if group == "large" else 0)


def answer(group, *, start=1, back=0, maximum=10, delayed=0, dead=0, hidden=0):
    # Compute the selected sequence numbers arithmetically. All fixture
    # filters reduce to a contiguous suffix of the group's log. The two
    # replay fixtures have an additional prefix below the settled floor.
    before = sum(size for key, size in list(SIZES.items())[:list(SIZES).index(group)])
    suffix = range(start, SIZES[group] + 1)
    replay = range(1, back + 1)
    old = list(replay[:500]) + list(suffix[:500]) * (1 + int(bool(dead or hidden)))
    selectable = list(replay[:500]) if back > 500 else list(replay) + list(suffix[:500])
    full = delayed >= 1000
    chosen = []
    occupied = {subject(group, n) for n in range(1, delayed + 1)}
    if full:
        old = []
    else:
        for n in selectable:
            if n <= delayed + dead + hidden:
                continue
            key = subject(group, n)
            if key is not None:
                if key in occupied:
                    continue
                occupied.add(key)
            chosen.append(n)
            if len(chosen) == maximum:
                break
    size = 65536 - 11 if group == "large" else 0
    items = [[before + n, 1, f"event-{n:06}", size] for n in chosen]
    pending = len(suffix) - dead - hidden
    oldest = 1 if back else suffix[dead + hidden] if pending else None
    lag = dict(pending=min(pending, 10000) + back, capped=pending > 10000, inFlight=len(chosen), delayed=delayed,
               oldestPendingAgeMs=2000000 - oldest if oldest is not None else None, deadLettered=dead)
    digest = sha256(wire(dict(lag=lag, full=full, dead=dead, items=items))).hexdigest()
    counts = dict(grants=len(chosen), dead=dead, receipts=sum(subject(group, n) is not None for n in chosen), digest=digest)

    def cost(rows):
        return dict(envelopes=len(rows), envelopeBytes=sum(envelope_size(group, n) for n in rows))
    return counts, cost(old), cost(chosen)


def fixtures():
    values = dict(empty=answer("empty"), absent=answer("sparse", start=30011))
    for name in ("exact", "app", "entity", "cross", "anyVerb"):
        values[name] = answer("sparse", start=30001)
    values.update(later=answer("sparse", start=30006), capped=answer("many"),
                  delayed=answer("many", delayed=500), full=answer("many", delayed=1000),
                  middle=answer("many", start=8501), large=answer("large", maximum=1),
                  ten=answer("large"), hundred=answer("large", maximum=100),
                  stalled=answer("large", delayed=500), expired=answer("large", dead=250),
                  hot=answer("one", maximum=100), blocked=answer("one", delayed=1),
                  hidden=answer("hidden", maximum=100, hidden=500), mixed=answer("mixed", maximum=100),
                  back=answer("mixed", start=1001, back=500, maximum=100),
                  waiting=answer("many", start=12001, back=12000), oneDense=answer("many"))
    for group in FAN:
        values[group] = answer(group)
    values["broad"] = answer("broad", start=13001)
    check(list(values) == NAMES and len(values) == 30, "workloads")
    return values


def verify_rows(data, expected, label, runs):
    check(data["workerd"] is True and data["control"] == (label == "original"), label)
    present = label in ("current", "catalog", "noActive")
    active = label in ("current", "catalog")
    expected_guard = ("original" if label == "original" else "catalog" if label.startswith("catalog")
                      else "unguarded" if label.startswith("unguarded") else "required")
    check(data["topics"] == present and data["active"] == active and data["guard"] == expected_guard, "index " + label)
    stats = data["allocation"]
    check(stats["events"] == sum(SIZES.values()) == 121020, "population")
    check(0 < stats["empty"] < stats["withLog"] < stats["withFull"] < stats["withWaiting"] and
          stats["seedNs"] > 0 and stats["rowsWritten"] > 0, "allocation")
    for name, installed in (("pull_topic", present), ("pull_active", active)):
        check(any(("INDEX " + name + " ") in plan for plan in data["plans"]) == installed, "plan " + name)
    check([row["name"] for row in data["report"]] == NAMES, "missing observations")
    observations = {}
    for row in data["report"]:
        name = row["name"]
        info, original, candidate = expected[name]
        facts = {**info, **(original if data["control"] else candidate)}
        check(all(row[k] == v for k, v in facts.items()), label + " " + name + " disagrees with independent reconstruction")
        check(len(row["ns"]) == runs and all(type(n) is int and n > 0 for n in row["ns"]), "durations " + name)
        check(0 < row["calls"] <= row["statements"] + 2 and row["rowsRead"] > 0 and
              row["rowsWritten"] >= row["grants"] and row["rows"] >= row["envelopes"], "work " + name)
        observations[name] = {k: v for k, v in row.items() if k != "ns"}
    return observations, {k: v for k, v in stats.items() if k != "seedNs"}


def check_report(data, expected, major):
    check(data["protocol"] == 1 and data["runs"] == 7 and data["runtime"].startswith(f"v{major}."), "trial settings")
    check(data["order"] == (ORDER if major == 22 else ORDER[::-1]) and
          list(data["variants"]) == data["order"], "trial order")
    check(set(data["controls"]) == {"app.ts", "consumers.ts", "receipts.ts"} and
          all(len(bytes.fromhex(v)) == 32 for v in data["controls"].values()), "control inputs")
    for label in ("fresh", "upgrade"):
        event = data[label]
        check(all(event["versions"][key] for key in ("wrangler", "miniflare", "workerd")), "test environment")
        check(event == dict(versions=event["versions"], workerd=True, mixedUpgrade=label == "upgrade", events=105,
                            racedPulls=4, coalescedReceipts=102, deadLettersReplayed=1, audits=1, pending=0), label)
    cases, storage = {}, {}
    for label, records in data["variants"].items():
        check(records["runtime"] == data["runtime"] and records["sqlite"], "runtime mismatch")
        cases[label], storage[label] = verify_rows(records, expected, label, data["runs"])
    return cases, storage


def timings(data):
    rows = {}
    for label, trial in data["variants"].items():
        samples = {x["name"]: x["ns"] for x in trial["report"]}
        rows[label] = {name: round(median(raw) / 1e6, 3) for name, raw in samples.items()}
    return rows


def review():
    expected = fixtures()
    node22, node24 = [json.loads((BASE / f"pull-node{v}.json").read_bytes()) for v in (22, 24)]
    check(all(node22[k] == node24[k] for k in ("controls", "fresh", "upgrade")), "input or service comparison")
    cases, storage = check_report(node22, expected, 22)
    check(check_report(node24, expected, 24) == (cases, storage), "different results or query work between trials")
    before, after = cases["original"], cases["current"]
    for name in NAMES:
        check(after[name]["grants"] == after[name]["envelopes"], "unselected payload")
        check(cases["catalog"][name]["rowsRead"] >= after[name]["rowsRead"], "catalog cost")
    for name in ("exact", "app", "entity", "cross", "anyVerb", "absent"):
        check(after[name]["rowsRead"] * 100 < before[name]["rowsRead"], "indexed candidate reads")
    check(storage["current"]["rowsWritten"] - storage["original"]["rowsWritten"] == sum(SIZES.values()), "log writes")
    check(storage["current"]["withLog"] > storage["noActive"]["withLog"] > storage["original"]["withLog"], "log space")
    check(cases["noIndex"]["broad"]["rowsRead"] * 100 < cases["unguardedWithoutIndex"]["broad"]["rowsRead"], "walk")
    check(cases["noActive"]["waiting"]["rowsRead"] > after["waiting"]["rowsRead"], "active")
    check(after["hundred"]["statements"] < before["hundred"]["statements"], "grant batching")
    # Preserve the observed costs alongside the reductions.
    check(after["hundred"]["rowsWritten"] > before["hundred"]["rowsWritten"] and
          after["later"]["rowsRead"] > before["later"]["rowsRead"], "tradeoffs")
    return dict(workloads=len(NAMES), variants=len(ORDER), runtimes=2, events=sum(SIZES.values()), upgrades=2,
                logAndLeaseIndexBytes=storage["current"]["withLog"] - storage["original"]["withLog"],
                writesPerNewEvent=1, bytesForOne=[x["large"]["envelopeBytes"] for x in (before, after)],
                readsForSparse=[x["exact"]["rowsRead"] for x in (before, after)],
                readsIfMissingIndexes=[cases[k]["broad"]["rowsRead"] for k in ("unguardedWithoutIndex", "noIndex")],
                statementsForHundred=[x["hundred"]["statements"] for x in (before, after)])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--timings", action="store_true", help="Also print local SQLite medians in milliseconds")
    output = review()
    if parser.parse_args().timings:
        output["medianMs"] = {v: timings(json.loads((BASE / f"pull-node{v}.json").read_bytes())) for v in (22, 24)}
    print(json.dumps(output, indent=2))
