"""Reconstruct setup, recovery, capacity and storage observations from the trial inputs."""
import argparse
import json
from pathlib import Path

HERE = Path(__file__).resolve().parent
BASE = (HERE.parent / ("architecture" if HERE.name == "checks" else "docs/sdk/v1")) / "evidence"
SIZES = (1, 2, 8, 32, 50)
STEPS = ("lost_initial", "normal", "request", "reply", "retired", "expired", "local", "reinstall", "narrow")
CODE = {"app", "queue", "installations", "forget"}
ADDED = {"webhook-registration", "webhook-store", "webhook-selection", "quiet", "secrets", "schema"}


def check(ok, label):
    if not ok:
        raise ValueError("webhook registration: " + label)


def equal(data, expected, label):
    # Keep booleans, counters and literals distinct.
    def wire(value):
        return json.dumps(value, sort_keys=True, allow_nan=False)
    check(wire(data) == wire(expected), label)


def legacy(timing):
    arrived = timing == "after"
    recovered = timing == "before"
    attempts = [arrived] + ([True] if recovered else [])
    return dict(timing=timing, active=1, answers=[204 if ready else 401 for ready in attempts],
                initialFailures=int(not arrived), lookups=len(attempts),
                entered=sum(attempts), committed=sum(attempts))


def phase(kind):
    # The harness offers one event during prepare and one before activate.
    # Only an activated subscription gets a delivery. Each trial ends with
    # an inactive preparation or retirement, even after a rejected grant.
    messages = ["prepare"]
    observed = {}
    deliver = False
    if kind == "lost_initial":
        pass
    elif kind in ("retired", "expired"):
        if kind == "retired":
            messages += ["retire"]
        messages += ["activate", "inspect"]
    elif kind == "local":
        messages += ["retire"]
    elif kind in ("narrow", "reinstall"):
        messages += ["activate", "retire"]
    else:
        if kind in ("request", "reply"):
            messages += ["activate", "inspect"]
            observed["observed"] = "prepared" if kind == "request" else "active"
        messages += ["activate", "activate", "retire", "activate"]
        deliver = True
    return dict(kind=kind, contact=2, active=0, pending=int(kind == "lost_initial"),
                attempts=len(messages), replies=[204] if deliver else [], committed=int(deliver), **observed)


def replay(report, sdk):
    current = report["experiment"] == 2
    check(current or report["experiment"] == 1, "unknown setup")
    check(report["version"] == sdk, "installed version")
    check(set(report["code"]) == (CODE | ADDED if current else CODE), "measured files")
    equal(report["legacy"], [legacy(t) for t in ("before", "lost", "after")], "immediate delivery")
    kinds = [("register", "register"), ("register", "enable"), ("enable", "enable")]
    if current:
        kinds.extend(("activate", other) for other in ("register", "enable", "activate"))
    allowed = min(50 - 49, 2) if current else 2
    pairs = [dict(kinds=k, ok=allowed, conflict=2-allowed, count=49+allowed) for k in kinds]
    if current:
        pairs[-1]["recovered"] = True
    equal(report["limits"], pairs, "last position")
    if not current:
        return "upgrade" if "schema" in report else "before"
    equal(report["preparations"], dict(statuses=[201,409], pending=50, active=0), "preparation limit")
    equal(report["staged"], [phase(name) for name in STEPS], "recovery")
    # Each address selects one key. Replaying one event enters one transaction
    # per delivery, but the exact event identity gets one effect across all keys.
    overlap = [dict(n=n, selectors=n, reads=n, verified=n, legacyVerified=1, transactions=n,
                    newWork=1, committed=1) for n in SIZES]
    equal(report["overlap"], overlap, "overlap")
    return "current"


def cost(read, writes=0, statements=1):
    return dict(calls=1, statements=statements, read=read, written=writes)


def account(history=0, other=0, foreign=0, expired=0, live=0):
    # Pinned local D1 counters. A following tenant contributes one extra
    # index visit in these fixtures. The limit stops a full cleanup page.
    active = 49 + int(bool(foreign))
    cleaned = min(expired, 500)
    cleanup = 2 if not expired else cleaned * 4 + int(bool(live) and cleaned < 500)
    before = dict(count=cost(history + active), register=cost(0, 5), retire=cost(1, 2))
    after = dict(count=cost(active), register=cost(active+1, 6), retire=cost(1, 2),
                 prepare=cost(max(1, live)+1, 4), prepared=cost(1), activate=cost(active+5, 7, 3),
                 active=cost(1), retireStaged=cost(1, 2, 2), prune=cost(cleanup, cleaned))
    return dict(history=history, other=other, foreign=foreign, expired=expired, open=live, before=before, after=after)


def measure(report):
    check(report["experiment"] == 2, "cost variant")
    series = [account()]
    for n in (100, 1_000, 10_000, 50_000):
        series.extend((account(history=n), account(other=n), account(foreign=n), account(history=n, other=n),
                       account(expired=n), account(expired=n, live=49)))
    for i, row in enumerate(series):
        equal(report["cases"][i], row, f"local D1 population {i}")
    check(len(report["cases"]) == len(series), "population count")
    # Start full, with r predecessors of this same installation. The D1
    # trial also counts index visits, including the last not-found probe.
    expected = []
    for history in (0, 50_000):
        for r in (0, 1, 2, 8, 25, 49, 50):
            activate = int(r > 0)
            expected.append(dict(history=history, replacing=r, promotion=cost(106+r, 2*r+7*activate, 4),
                                 state="active" if activate else "prepared", live=50-r+activate,
                                 erased=r, pending=1-activate))
    equal(report["replacements"], expected, "replacement cost and capacity")
    return "cost"


def validate(data, sdk="0.9.0"):
    for key in ("wrangler", "miniflare", "workerd"):
        check(bool(data["runtime"][key]), key)
    for value in data.get("code", {}).values():
        check(len(value) == 64 and bytes.fromhex(value).hex() == value, "source digest")
    return measure(data) if "cases" in data else replay(data, sdk)


def review():
    modes = {}
    for mode in ("before", "upgrade", "current", "cost"):
        for node in ("22.24.0", "24.22.3"):
            path = BASE / f"registration-{mode}-node{node[:2]}.json"
            data = json.loads(path.read_bytes())
            check(data.pop("node") == "v" + node, "runtime")
            check(validate(data) == mode, "trial")
            equal(data, modes.setdefault(mode, data), mode + " runtime agreement")
    before, current, physical = (modes[key] for key in ("before", "current", "cost"))
    check(all(run["runtime"] == current["runtime"] for run in modes.values()), "engine")
    equal(modes["upgrade"], dict(before, schema=current["code"]["schema"]), "expand first")
    check(physical["schema"] == current["code"]["schema"] and
          physical["store"] == current["code"]["webhook-store"], "registration store")
    row = next(r for r in physical["cases"] if r["history"] == 50_000 and r["other"] == 0)
    return dict(immediate=len(before["legacy"])*6, staged=len(STEPS)*2, lastPosition=2*sum(
                len(modes[name]["limits"]) for name in ("before", "upgrade", "current")),
                overlapping=sum(SIZES)*2, work=2*len(SIZES), storage=len(physical["cases"])*2,
                replacements=len(physical["replacements"])*2, reclaim=physical["replacements"][-1]["promotion"],
                history=row["history"], countReads=[row[k]["count"]["read"] for k in ("before", "after")])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--observe", type=Path, action="append", default=[], help="check a fresh replay or D1 cost trial")
    options = parser.parse_args()
    result = review()
    for path in options.observe:
        validate(json.loads(path.read_bytes()), json.loads((BASE.parent / "api.json").read_bytes())["packages"]["@admetos/sdk"]["version"])
    print(json.dumps(result, indent=2))
