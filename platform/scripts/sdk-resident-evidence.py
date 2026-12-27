"""Check the retained local app, resident and storage observations without network or secrets."""
import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
PACKED = ROOT.name == "checks"
BASE = (ROOT.parent / ("architecture" if PACKED else "docs/sdk/v1")) / "evidence"


def check(test, cause):
    if not test:
        raise ValueError(cause)


def load(name):
    return json.loads((BASE / (name + ".json")).read_bytes())


def controls():
    for case in ("decline", "no-calls-left", "not-offered", "mixed", "unknown", "malformed", "old-step",
                 "change-target", "host-denied", "paused", "revoked", "gateway-denied", "held", "missing",
                 "wrong-record", "lost", "unreadable"):
        offered = case not in {"not-offered", "no-calls-left"}
        reads = case in {"missing", "wrong-record", "lost", "unreadable"}
        checked = reads or case in {"held", "gateway-denied"}
        sent = checked or case == "revoked"
        permit = sent or case == "host-denied"
        marked = permit or case in {"malformed", "old-step", "change-target"}
        unknown = case in {"held", "wrong-record", "lost", "unreadable"}
        state = "indeterminate" if unknown else "fenced" if case == "paused" else "completed"
        replies = 0 if state != "completed" or case in {"mixed", "decline"} else 1 + int(case == "old-step")
        yield dict(control=case, state=state, offered=int(offered),
                   descriptions=int(offered) + int(case in {"old-step", "unknown"}), permitChecks=int(permit),
                   requests=int(sent), policy=int(checked), productCalls=int(reads), reads=int(reads),
                   comparisons=int(case == "wrong-record"),
                   effects=["indeterminate" if unknown else "failed"] if marked else [],
                   providerReplies=replies, providerRecords=0, sensitive=0)


def recovery(stop, before=False):
    late = int(before)
    charged = int(before or stop != "model")
    winners = 1 + int(before and stop == "two successors")
    seen = int(stop != "model")
    return dict(stop=stop, reads=int(stop in {"reply", "two successors", "transport", "recorded"}),
                charges=charged, releases=winners + late, winners=winners, modelResults=0,
                state="fenced" if before else "indeterminate",
                terminal=["indeterminate"] * winners + ["fenced"] * late, turns=winners + late,
                steps=charged, cost=2 * charged, recorded=2 * (seen * winners + late),
                effects=(["done"] if stop == "recorded" else ["indeterminate"]) * seen)


def review(observations=None):
    def current(name):
        path = observations / (name + ".json")
        return json.loads(path.read_bytes())

    # The published control runs stay fixed. Compare a fresh workspace run, if supplied.
    if observations:
        for name in ("visible-general", "visible-projected", "visible-per-request"):
            check(load("resident-" + name) == current(name), "fresh " + name)
        for mode in ("handshake", "per-request"):
            for family in ("after-", "transport-", "controls-"):
                key = mode if family == "after-" else family + mode
                check(load("resident-" + family + mode) == current(key), "fresh " + key)

    for mode in ("general", "projected", "per-request"):
        narrow = mode != "general"
        check(load("resident-visible-" + mode) == dict(
            mode=mode, fields=[["step"], []] if narrow else [["urn"], ["urn"]],
            shown=["state"] if narrow else ["urn", "state", "version"],
            descriptions=int(narrow), requests=1, reads=1, permitChecks=int(narrow), comparisons=int(narrow),
            effectAtProduct="sending", effectAtClose="done", sourceMarked=True, charges=2, releases=1,
            terminal=["completed"]), "visibility " + mode)

    negative = list(controls())
    installed = []
    stops = ("model", "claim", "reply", "two successors")
    extra = ("transport", "recorded")
    for protocol in ("handshake", "per-request"):
        check(load("resident-controls-" + protocol) == negative, "controls " + protocol)
        for stage in ("before", "after", "transport"):
            expected = [recovery(s, before=stage == "before") for s in (extra if stage == "transport" else stops)]
            check(load("resident-" + stage + "-" + protocol) == expected, stage + " " + protocol)
        for case in ("ordinary", "bound", "projected", "stopped", "wrong-record", "switched"):
            send = int(case not in {"stopped", "switched"})
            installed.append(dict(revision=protocol, test=case, catalogs=1, permits=send, calls=send, reads=send,
                                  matches=send if case != "ordinary" else 0,
                                  providerFields=["state"] if case == "projected" else []))
    check(load("agent-read") == dict(version=1, observations=installed), "public package")

    durable = [load("resident-durable-node" + node) for node in ("22", "24")]
    if observations:
        durable.append(current("durable"))
    for runs in durable:
        check([(r["pairs"], r["contenders"]) for r in runs] == [(0, 1), (64, 1), (2048, 1), (64, 8)], "durable cases")
        for run in runs:
            n = run["contenders"]
            r = run["result"]
            check(r["releases"] == r["ended"] == r["winners"] == 1, "durable decision")
            c = r["counts"]
            check(c["lists"] == 0 and c["writes"] >= 3 and c["reads"] >= 5 and 1 <= c["transactions"] <= n, "cost")
            if n == 1:
                check(c == dict(lists=0, reads=5, writes=3, transactions=1), "uncontested reads and writes")

    return dict(installed=len(installed), controls=2 * len(negative), controlsWithRead=2 * sum(r["reads"] for r in negative),
                takeovers=2 * (len(stops) + len(extra)), before=2 * len(stops), durable=8)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--observations", type=Path, help="Also compare fresh ADMETOS_RESIDENT_REPORTS")
    args = parser.parse_args()
    counts = review(args.observations)
    if args.observations:
        counts["freshReports"] = 10
    print(json.dumps(counts, sort_keys=True))
