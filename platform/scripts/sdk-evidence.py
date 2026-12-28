"""Check retained v1 evidence for internal consistency. Does not rerun a census or benchmark."""
import argparse
from collections import Counter
from hashlib import sha256
from itertools import product
import struct
import json
from pathlib import Path
import runpy
from statistics import median

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
verify_receipt = runpy.run_path(str(HERE / "receipt-vectors.py"))["verify_report"]
home = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]


def check(ok, message):
    if not ok:
        raise ValueError(message)


def load(name):
    return json.loads((BASE / (name + ".json")).read_text())


def placement():
    original = load("geometry-linux-x64")
    repeated = load("geometry-placement-v1")
    offline = load("geometry-offline-node22")
    cpp = load("geometry-crosscheck")
    catalog = []
    for run in (original, repeated, offline):
        check(run["homeBits"] == 24 and run["layout"]["depth"] == 12 and run["split"] == "0" * 12, "geometry")
        rows = []
        for row in run["rows"]:
            check(row["elapsedMs"] >= 0 and row["peakRssKiB"] > 0, "timing")
            rows.append({k: v for k, v in row.items() if k not in ("elapsedMs", "peakRssKiB")})
            b = row["before"]
            check(b["sum"] == row["users"] and b["sum"] / b["buckets"] == b["mean"], "group census")
            if b["mean"] >= 1000 and row["mode"] == "team":
                check(b["max"] < 2 * b["mean"], "uniform population regression")
        catalog.append(rows)
    check(catalog[0] == catalog[1] == catalog[2], "population changed between SDK passes")
    check(offline["node"].startswith("v22.") and repeated["node"].startswith("v24."), "cross-runtime comparison")
    rows = catalog[0]
    million = [r for r in rows if r["users"] == 10**6 and r["mode"] == "team"]
    check([r["parts"] for r in million] == [1, 3], "missing partition comparison")
    check(million[0]["before"] == million[1]["before"], "partitioned sum")
    hot, big = rows[-2:]
    check(hot["mode"] == "hot" and hot["before"]["max"] == hot["users"] == 100_000, "lost hotspot")
    check(big["mode"] == "team" and big["users"] == big["workspaceOnlyPeak"] == 10**9, "billion")
    check(big["homes"]["buckets"] == 2**24 and big["homes"]["sum"] == 10**9, "home census")
    check(big["before"]["buckets"] == 4096 and big["before"]["empty"] == 0, "missing group")
    check(cpp["matches"] == dict(billionHomes=big["homes"]["digest"], billionGroups=big["before"]["digest"],
                                 millionGroups=million[0]["before"]["digest"]), "independent implementation differs")
    check(big["prefixChanges"] == sum(cpp["splitChildren"]) < big["moduloChanges"], "movement mismatch")
    model = cpp["requestModel"]
    uniform = model["standardUsers"]
    popular = model["popularUsers"] * model["relativeWeight"]
    check(uniform + model["popularUsers"] == 10**9 and popular == 9 * uniform, "weighting")
    by_depth = {r["depth"]: r for r in cpp["concentration"]}
    check(by_depth[12]["maxUsers"] == big["before"]["max"], "uniform concentration")
    survey = load("capacity-linux-x64")
    check(survey["population"] == big["homes"]["digest"], "unrelated capacity inputs")
    check(survey["controls"]["small"]["kind"] == "fits" and
          survey["controls"]["hot"]["reason"] == "overloaded_home", "capacity controls")
    plain, weighted, limited = survey["results"]
    for case in (plain, weighted):
        stats = case["stats"]
        check(case["kind"] == "review" and stats["peakAfter"] <= case["capacity"] < stats["peakBefore"], "invalid proposal")
        check(case["groups"] == case["startingGroups"] + stats["requiredSplits"] == 2**case["base"] + case["extra"],
              "split totals")
    check(plain["groups"] == 4096 and plain["stats"]["peakAfter"] == big["before"]["max"], "unweighted")
    check(weighted["stats"]["peakBefore"] == by_depth[12]["maxWeight"] and
          weighted["stats"]["units"] == uniform + popular, "weighted")
    check(limited["kind"] == "hold" and limited["reason"] == "change_limit" and
          limited["stats"] == weighted["stats"], "change limit")
    return {
        "profiles": big["users"], "homes": big["homes"]["buckets"], "groups": big["before"]["buckets"],
        "groupMin": big["before"]["min"], "groupMax": big["before"]["max"],
        "groupMean": big["before"]["mean"], "excessPercent": round((big["before"]["max"] / big["before"]["mean"] - 1) * 100, 6),
        "prefixChanges": big["prefixChanges"], "moduloChanges": big["moduloChanges"],
        "weightedPeakBefore": weighted["stats"]["peakBefore"], "weightedPeakAfter": weighted["stats"]["peakAfter"],
        "weightedGroups": weighted["groups"], "sdkCensuses": len(catalog),
    }


def owners():
    series = load("owners-paired-linux-x64")["trials"]
    check(len(series) == 4, "four trials required")
    calls = writes = replays = rejections = 0
    stats = {}
    for i, trial in enumerate(series):
        check(trial["workers"] == 4 and trial["full"], "owner trial")
        check(trial["settings"]["synchronous"] == "FULL" and trial["settings"]["journal"] == "wal", "durability")
        order = [4, 1] if i % 2 else [1, 4]
        expected = [(mode, count) for mode in ("independent", "duplicates", "race") for count in order]
        check([(row["round"], row["files"]) for row in trial["results"]] == expected, "trial pairing")
        for row in trial["results"]:
            mode, n, durable = row["round"], row["files"], row["durable"]
            independent = mode == "independent"
            expected_writes = 20000 if independent else 1000
            check(durable["record"] == durable["operation"] == durable["event"] == expected_writes, "atomic owner")
            check(len(durable["distribution"]) == n and sum(durable["distribution"]) == expected_writes, "physical counts")
            check(row["calls"] == row["receipts"] + row["preconditionFailed"] == (20000 if independent else 4000),
                  "accounting")
            check(row["preconditionFailed"] == (3000 if mode == "race" else 0), "conflicting writers")
            check(row["receipts"] - expected_writes == (3000 if mode == "duplicates" else 0), "repeat calls")
            check(abs(row["callsPerSecond"] - 1000 * row["calls"] / row["elapsedMs"]) < .01, "throughput")
            lags = row["latencyMs"]
            check(0 < lags["p50"] <= lags["p95"] <= lags["p99"] <= lags["max"], "latency percentiles")
            calls += row["calls"]
            writes += expected_writes
            replays += row["receipts"] - expected_writes
            rejections += row["preconditionFailed"]
            if independent:
                for k in ("callsPerSecond", "p50", "p95", "p99"):
                    stats.setdefault(n, {}).setdefault(k, []).append(row.get(k, lags.get(k)))
    earlier = load("owners-before-intent")
    bound = [load("owners-linux-x64"), load("owners-indexed-linux-x64"), *series]
    for r in [earlier, *bound]:
        for key, n in (("during", 0), ("after", 1), ("afterReconciliationAndRegrant", 1)):
            check(all(r["interrupted"][key][s] == n for s in ("record", "event", "operation")), "lost atomicity")
    for r in bound:
        witness = r["interrupted"]["witness"]
        receipt = witness["receipt"]
        check(home(receipt["orgId"], receipt["subject"]) == witness["home"], "receipt home")
    check("requestHash" not in earlier["interrupted"]["witness"]["receipt"], "lost control")
    check(len({verify_receipt(r) for r in bound}) == 1, "inconsistent request binding")
    def describe(xs):
        return {"low": min(xs), "median": round(median(xs), 4), "high": max(xs)}
    return dict(trials=len(series), calls=calls, writes=writes, replays=replays, rejections=rejections,
                independent={str(n): {k: describe(v) for k, v in data.items()} for n, data in stats.items()})


def access():
    r = load("directory-linux-x64")
    check(r["members"] == r["people"] + r["agents"] == r["rosterRows"], "membership invariant")
    check(r["regular"]["lookups"] == r["members"] * r["visits"], "missing private check")
    check(r["membershipRowsAtRecordOwners"] == 0 and r["fullReplicaRowsCalculated"] == r["members"] * r["recordPartitions"],
          "replication control")
    check(r["counterexample"]["peakHome"] == r["counterexample"]["repeated"] == 1000, "hot actor")
    return dict(lookups=r["regular"]["lookups"], memberships=r["rosterRows"], fullReplicas=r["fullReplicaRowsCalculated"])


def handoff():
    r = load("handoff-linux-x64")
    check((r["journal"], r["synchronous"], r["initialRecords"], r["owners"]) == ("DELETE", "FULL", 5, 4),
          "physical settings")
    ids = [*range(4101), 6899]
    positions = {i: home("org_example1", f"urn:admetos:demo:profile:{i}") for i in ids}
    check(positions[3642] == positions[6899], "missing coordinate collision")
    owners = [sum(1 for n in positions.values() if n >> 22 == j) for j in range(4)]
    shared = 5
    expected = [3*count + shared + (2 if j == positions[2] >> 22 else 0) for j, count in enumerate(owners)]
    check(r["documentsByOwner"] == owners and r["rowsByOwner"] == expected, "physical distribution")
    check(r["counts"] == dict(record=len(ids), operation=len(ids)+1, event=len(ids)+1), "local rows")
    check(r["accessBefore"] == shared and r["accessAfter"] == shared * 4, "access copy accounting")
    original = sum(expected) - 3*shared
    check(r["unchangedRows"] == original, "comparison coverage")
    before, after = r["interruption"]["before"], r["interruption"]["after"]
    check(before == dict(source=original, children=[0, 0], decided=False), "rollback after interruption")
    check(after == dict(source=0, children=[sum(expected[:2])-shared, sum(expected[2:])-shared], decided=True),
          "split after lost result")
    check(r["readable"] == len(ids)-1 and r["erasedReceipts"] == 1, "erasure after move")
    check(r["replayed"] == sum(i != 4100 and (i % 97 == 0 or i in (2, 3642, 6899)) for i in ids), "replay")
    check(r["firstCollisionVersion"] == r["tombstoneVersion"] == 2 and r["secondCollisionVersion"] == 1,
          "independent records")
    check(r["published"] == len(ids)+2 and r["redriven"] == 1, "post-move delivery")
    check(set(r["refused"]) == {"active_claim", "access_copy_limit", "retired_writer", "erased_member", "revoked_agent"},
          "handoff controls")
    return dict(records=len(ids), compared=original, owners=owners, accessCopies=r["accessAfter"], replayed=r["replayed"])


def delivery():
    r = load("delivery-linux-x64")
    n, cap = r["events"], r["limit"]
    check((n, cap) == (4096, 100), "delivery fixture")
    counts = [0] * 8
    for i in range(n):
        counts[home("org_example1", f"urn:admetos:demo:profile:{i}") >> 21] += 1
    cases = [("local", [n], 1), ("dispersed", counts, 1), ("alternating", [n], 2)]
    check([case["name"] for case in r["cases"]] == [name for name, _, _ in cases], "publisher workloads")
    calls = {}
    for case, (name, expected, domains) in zip(r["cases"], cases):
        check(case["owners"] == len(expected) and case["workspaces"] == domains, "publisher boundary")
        check(case["rows"] == expected, "owner distribution")
        sweeps = [min(cap, count - start) for count in expected for start in range(0, count, cap)]
        check([trial["batchSize"] for trial in case["trials"]] == [1, 16, 100], "test widths")
        calls[name] = {}
        for trial in case["trials"]:
            width = trial["batchSize"] if domains == 1 else 1
            batches = Counter(min(width, size - start) for size in sweeps for start in range(0, size, width))
            check({str(k): v for k, v in batches.items()} == trial["sizes"], "publisher sequence")
            check(trial["largest"] == max(batches) and 0 < trial["peakBytes"] <= 256*1024, "request bound")
            check(trial["sweeps"] == len(sweeps) and trial["tokens"] == trial["posts"] == sum(batches.values()),
                  "request accounting")
            check(trial["accepted"] == n and trial["checks"] == 2*n, "missing authorization or event")
            calls[name][str(trial["batchSize"])] = trial["tokens"] + trial["posts"]
    return dict(eventsPerTrial=n, calls=calls)


def workload():
    """Reconstruct every ordered packet and the candidate layout from the two child histograms."""
    data = load("workload-ranges")
    r = load("workload-joint")
    h = load("geometry-crosscheck")["matches"]
    check(r["population"] == h["billionHomes"] and r["experiment"] == 1, "workload input")
    w = r["window"]
    groups, width = 4096, 4096
    caps = [244_300, 2_500_000]
    totals = [1_000_000_000, 9_990_000_000]
    expected = [dict(name=k, capacity=c, expectedUnits=n) for k, c, n in zip(("profiles", "activity"), caps, totals)]
    check(w["metrics"] == expected and w["expectedHomes"] == width*groups and w["maxNewSplits"] == groups and
          w["layout"] == dict(geometryVersion=1, revision=2, depth=12, splits=[]), "workload limits")

    def wire(value):
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode()

    def binding(value):
        return "sha256:" + sha256(wire(value)).hexdigest()

    check(r["windowHash"] == binding(dict(protocol="admetos.workload.window.v1", window=w)), "review binding")
    for name, key in (("population", "billionGroups"), ("popular", "millionGroups")):
        counts = data[name]
        check(len(counts) == 2*groups and all(isinstance(n, int) and n >= 0 for n in counts), name)
        parents = [a+b for a, b in zip(counts[::2], counts[1::2])]
        check(sha256(struct.pack("<4096I", *parents)).hexdigest() == h[key], "group census " + name)
    children = [[p, p+8990*q] for p, q in zip(data["population"], data["popular"])]
    check([sum(values) for values in zip(*children)] == totals, "simulation totals")
    check(all(max(values) <= cap for cap, values in zip(caps, zip(*children))), "need grandchildren for recount")
    lanes = [[], [], []]
    parents, splits, sizes = [], [], []
    stream = sha256()

    def packet(prefix, n, units, old, new, changes):
        return dict(reportVersion=1, windowHash=r["windowHash"], prefix=prefix, homes=n, units=units, peakBefore=old,
                    peakAfter=new, overloadedHomes=0, examples=[], requiredSplits=len(changes), splits=changes)

    def peaks(rows):
        return [max(values) for values in zip(*rows)]

    for i in range(groups):
        pair = children[2*i:2*i+2]
        units = [sum(values) for values in zip(*pair)]
        parents.append(units)
        over = [a > b for a, b in zip(units, caps)]
        for lane, test in zip(lanes, [*over, any(over)]):
            lane.extend(pair if test else [units])
        prefix = f"{i:012b}"
        changes = [prefix] if any(over) else []
        splits.extend(changes)
        body = wire(packet(prefix, width, units, units, peaks(pair) if changes else units, changes))
        sizes.append(len(body))
        stream.update(body + b"\n")
    root = packet("", groups*width, totals, peaks(parents), peaks(lanes[-1]), splits)
    proposed = dict(geometryVersion=1, revision=3, depth=12, splits=splits)
    check(r["reports"] == dict(count=groups, homesPerReport=width, bytes=sum(sizes), largestBytes=max(sizes),
                               orderedLinesSha256=stream.hexdigest(), rootHash=binding(root),
                               proposedHash=binding(proposed)), "partial and full reports")
    metrics = [dict(name=m["name"], capacity=m["capacity"], units=m["expectedUnits"],
                    peakBefore=root["peakBefore"][i], peakAfter=root["peakAfter"][i]) for i, m in enumerate(expected)]
    check(r["jointStats"] == dict(metrics=metrics, homes=groups*width, requiredSplits=len(splits),
                                  overloadedHomes=0, examples=[]), "joint peak accounting")
    plans = []
    for name, lane in zip(("profiles", "activity", "joint"), lanes):
        bad = [sum(row[j] > cap for row in lane) for j, cap in enumerate(caps)]
        plans.append(dict(name=name, groups=len(lane), additional=len(lane)-groups, peaks=peaks(lane), violations=bad))
    check(r["plans"] == plans and plans[-1]["violations"] == [0,0], "independent joint recount")
    check(r["controls"]["small"]["kind"] == "fits" and r["controls"]["hot"]["reason"] == "overloaded_home",
          "small and concentrated workloads")
    return dict(reports=groups, bytes=sum(sizes), plans=plans)


def connectors():
    checks = {}
    for version, library, http in (("1.30.0", "httpx", "0.29.0"), ("2.4.1", "httpx2", "2.18.2")):
        row = load("mcp-python-" + version)
        check((row["mcp"], row["transport"], row["httpVersion"]) == (version, library, http), "MCP client")
        check(row["calls"] == dict(get=3, receipt=2, save=4), "connector calls")
        check(row["methods"] == {"initialize": 5, "notifications/initialized": 4, "tools/list": 4, "tools/call": 9},
              "connector messages")
        check(row["protocols"] == {"2025-11-25": 4}, "negotiated protocol")
        check(row["lost"] == row["events"] == row["version"] == 1 and row["withdrawal"] == 403, "connector effects")
        check(row["controls"] == ["replay", "conflict", "precondition_failed", "personal_receipt", "read_only",
                                  "withdrawal"], "connector controls")
        checks[version] = row["requestHash"]
    check(set(checks.values()) == {"sha256:b857340be269b54bea41e00e8ab7758735cd55dc32bb9dacd33b805d335ac6bd"},
          "connector receipt binding")
    return dict(clients=list(checks), callsPerClient=9, acceptedPerClient=1, eventsPerClient=1)


def local_clients():
    # Recompute the request from the independently known actor and intent.
    def ref(value):
        wire = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
        return "sha256:" + sha256(wire.encode()).hexdigest()

    subject = "urn:admetos:field-notes:note:welcome"
    args = dict(urn=subject, requestId="local-1", version=0, value=dict(text="Αθήνα · 東京 · 📝\nsecond line"))
    fields = dict(orgId="org_test0001", subject=subject, tool="save",
                  principal=dict(kind="agent", id="agt_test0001"), argumentsHash=ref(args), version=1)
    expected = ref(dict(**fields, idempotencyKey=args["requestId"], ifMatch=None,
                        protocol="admetos.record.request.v1"))
    sessions = calls = 0
    for name, language, choices in (
        ("stdio-typescript", "typescript", [("1.32.2", "default"), ("2.3.1", "default"), ("2.3.1", "auto")]),
        ("stdio-python-1.30.0", "python", [("1.30.0", "default")]),
        ("stdio-python-2.4.1", "python", [("2.4.1", "default"), ("2.4.1", "legacy")]),
        ("stdio-typescript-modern", "typescript", [("1.32.2", "default"), ("2.3.1", "default"),
                                                   ("2.3.1", "auto"), ("2.3.1", "2026-07-28")]),
        ("stdio-python-1.30.0-modern", "python", [("1.30.0", "default")]),
        ("stdio-python-2.4.1-modern", "python", [("2.4.1", "default"), ("2.4.1", "legacy"), ("2.4.1", "2026-07-28")]),
    ):
        row = load(name)
        modern = name.endswith("-modern")
        check((row["experiment"], row["app"], row["language"]) == (2 if modern else 1, "field-notes", language), "local client")
        check(row["fields"] == fields and row["requestHash"] == expected, "local intent")
        check([(v["version"], v["mode"]) for v in row["results"]] == choices, "local versions")
        for v in row["results"]:
            protocol = None if v["version"] == "1.32.2" else "2025-11-25"
            if modern and (v["mode"] in ("auto", "2026-07-28") or (v["version"], v["mode"]) == ("2.4.1", "default")):
                protocol = "2026-07-28"
            check(v["sessions"] == [
                dict(stage=stage, tools=["get", "receipt"] + ["save"] * edit, protocol=protocol, calls=2 + 6*edit)
                for stage, edit in [("default", 0), ("edit", 1), ("restart", 0)]], "local sessions")
            sessions += len(v["sessions"])
            calls += sum(s["calls"] for s in v["sessions"])

    matrix = load("result-matrix")
    check(matrix["experiment"] == 1 and set(matrix["clients"]) == {"1.32.2", "2.3.1"}, "tool validators")
    outcomes = 0
    for client, rows in matrix["clients"].items():
        check(set(rows) == {"initial", "omit", "union", "metadata"}, "result formats")
        for mode, row in rows.items():
            valid = "accepted"
            bad = valid if mode == "omit" else "schema_error"
            mixed = valid if mode in ("omit", "union") else bad
            err = "schema_error" if mode == "initial" and client == "1.32.2" else "tool_error"
            check(row["outcomes"] == dict(success=valid, invalid=bad, conflict=err, approval=err, uncertain=err,
                                           falseSuccess=mixed, falseApproval=mixed), "result classification")
            check(row["toolBytes"] == dict(initial=191, omit=50, union=472, metadata=191)[mode] and
                  row["totalBytes"] == (925 if mode == "metadata" else 900), "result bytes")
            outcomes += len(row["outcomes"])
    return dict(sessions=sessions, calls=calls, requestHash=expected, validatorCases=outcomes,
                transcripts=wire_costs(subject))


def wire_costs(urn):
    report = load("mcp-wire")
    check((report["experiment"], report["app"], report["legacy"], report["modern"]) ==
          (1, "field-notes", "2025-11-25", "2026-07-28"), "transcript versions")
    headers = {"io.modelcontextprotocol/protocolVersion": report["modern"],
               "io.modelcontextprotocol/clientCapabilities": {},
               "io.modelcontextprotocol/clientInfo": dict(name="fixture", version="1")}
    catalog = list(report["trials"])
    check(len(catalog) == 6 and catalog[0]["results"] == catalog[1]["results"], "older client byte cost")
    pairs = [("initialize", False, True), ("initialize", True, True), ("fallback", False, True),
             ("discover", True, True), ("initialize", True, False), ("direct", True, False)]
    sizes = []
    for trial, flags in zip(catalog, pairs):
        start, enabled, listing = flags
        check((trial["start"], trial["enabled"], trial["list"]) == flags, "client workflow")
        per_request = start in ("direct", "discover")
        setup = dict(initialize=2, fallback=3, discover=1, direct=0)[start] + int(listing)
        controls = dict(name="get", arguments=dict(urn=urn))
        state = dict(version=0, value=None)
        meta = {"com.admetos/etag": '"admetos-v1-0"'}
        body = dict(content=[dict(type="text", text='{"version":0,"value":null}')], structuredContent=state, _meta=meta)
        if per_request:
            controls["_meta"] = headers
            meta["io.modelcontextprotocol/serverInfo"] = dict(name="field-notes", version="0.9.0")
            body["resultType"] = "complete"
        def length(value):
            return len(json.dumps(value, separators=(",", ":")).encode()) + 1
        readings = trial["results"]
        check([r["calls"] for r in readings] == [1, 8, 64], "read prefixes")
        overhead = None
        for row in readings:
            n = row["calls"]
            sent = setup + n
            check(row["sent"] == sent and row["received"] == sent - int(not per_request), "read frame counts")
            ids = range(setup + 1, sent + 1)
            incoming = sum(length(dict(jsonrpc="2.0", id=i, method="tools/call", params=controls)) for i in ids)
            outgoing = sum(length(dict(jsonrpc="2.0", id=i, result=body)) for i in ids)
            setup_bytes = row["requestBytes"] - incoming, row["responseBytes"] - outgoing
            check(min(setup_bytes) >= 0 and (overhead is None or overhead == setup_bytes), "per-message bytes")
            overhead = setup_bytes
        if start == "direct":
            check(overhead == (0, 0), "direct request")
        sizes.append([r["requestBytes"] + r["responseBytes"] for r in readings])
    check(sizes[5][0] < sizes[4][0] and sizes[5][-1] > sizes[4][-1], "metadata break-even")
    return dict(reads=64 * len(catalog), totals=sizes)


def retirement():
    """Recreate all retained payload lengths and the exact ordered record bytes."""
    n, subjects, hold, step = 8192, 32, 1024, 128
    start = 1_800_000_000_000
    org, app = "org_example1", "demo"
    grant = dict(installationId="00000000-1111-4222-8333-444444444444", revision=7)

    def wire(value):
        return json.dumps(value, separators=(",", ":"))

    def key(*parts):
        return wire(["admetos", 1, *parts])

    def subject(i):
        return "urn:admetos:demo:profile:" + str(i % subjects)

    records = [dict(k=key("record", org, subject(i), grant["installationId"]),
                    v=wire(dict(schemaVersion=1, version=n//subjects, value=dict(n=i)))) for i in range(n-subjects, n)]
    records.sort(key=lambda item: item["k"])
    base = sum(len(item["k"])+len(item["v"]) for item in records)
    digest = sha256(wire(records).encode()).hexdigest()
    # Fixed-length synthetic identifiers suffice for byte accounting.
    sha, receipt_id = "sha256:" + "0"*64, "rec_" + "A"*26
    permanent, backlog, rolling = base, base, base
    for i in range(n):
        name = subject(i)
        who = dict(kind="agent", id="agt_test0001") if (i//subjects)%2 else dict(kind="person", id="usr_test0001")
        path = (org, name, who["kind"], who["id"])
        receipt = dict(receiptVersion=1, id=receipt_id, orgId=org, subject=name, tool="save", principal=who,
                       argumentsHash=sha, requestHash=sha, version=i//subjects+1, committedAt="2027-01-15T08:00:00.000Z")
        operation = dict(grant=grant, intent=sha, receipt=receipt)
        person = who["kind"] == "person"
        who_queue = key("person-receipts", app, org, who["id"]) if person else ""
        permanent += len(key("operation", *path, "a"*32)) + len(wire(operation)) + len(who_queue)
        item = len(key("operation", *path, "a"*104)) + len(wire(dict(operation, retireAt=start+i+hold)))
        item += len(who_queue) + len(key("receipt-retirements", app))
        if person:
            item += len(key("receipt-retirement", *path, "a"*104)) + len(wire(dict(id=receipt_id, at=start+i+hold)))
        backlog += item
        if i >= n-hold:
            rolling += item
    payloads = dict(ordinary=permanent, prepared=permanent + n*(104-32), backlog=backlog, rolling=rolling)
    results = {}
    for version in ("v22.24.0", "v24.22.3"):
        r = load("retirement-node" + version[1:3])
        check((r["experiment"], r["sdk"], r["node"], r["platform"], r["arch"]) ==
              (1, "0.9.0", version, "linux", "x64"), "retention toolchain")
        check((r["count"], r["subjects"], r["hold"], r["interval"], r["limit"], r["start"]) ==
              (n, subjects, hold, step, step, start), "receipt population")
        check([t["policy"] for t in r["results"]] == list(payloads), "retention policies")
        sizes = {}
        for trial in r["results"]:
            policy = trial["policy"]
            timed, active = policy in ("backlog", "rolling"), policy == "rolling"
            expected = hold if active else n
            samples = len(set(range(0, n, 257)) | {n-1})
            pages = ([0]*(hold//step) if active else []) + ([step]*(n//step) if timed else [0])
            check(trial["pages"] == pages and trial["total"] == sum(pages) and
                  trial["retained"] == expected and trial["peak"] == (hold+step if active else n), "sweep counts")
            check((trial["rejected"], trial["replayed"]) == ((2*samples, 0) if timed else (0, samples)),
                  "late reuse controls")
            for stage in ("end", "after", "compact"):
                measured = trial[stage]
                cleared = timed and stage != "end"
                counts = dict(record=subjects)
                if not cleared:
                    counts["operation"] = expected
                    if timed:
                        counts["receipt-retirement"] = expected//2
                check(measured["items"] == counts and measured["rows"] == sum(counts.values()), "retained receipts")
                check(measured["recordsHash"] == digest and measured["payloadBytes"] ==
                      (base if cleared else payloads[policy]), "independent retention accounting")
                check(measured["pageBytes"] == 4096 and 0 <= measured["unused"] < measured["pages"] and
                      measured["bytes"] == 4096*measured["pages"], "SQLite accounting")
            sizes[policy] = [trial[stage]["bytes"] for stage in ("end", "after", "compact")]
        results[version] = sizes
    return dict(changes=n, records=subjects, finalRecordsHash=digest, recordBytes=base,
                beforePayloadBytes=payloads, fileBytesBeforeAfterCompact=results)


def routing():
    """Cross-check all router shapes and replay each timed access sequence independently."""
    before, after = load("workload-joint"), load("workload-compact")
    times = [r.pop("timings") for r in (before, after)]
    check(before == after and all(n > 0 for t in times for n in t.values()), "joint recount changed")
    data = load("workload-ranges")
    depths = []
    for start in range(0, 8192, 2):
        n = sum(data["population"][start:start+2])
        w = n + 8990*sum(data["popular"][start:start+2])
        depths.append(13 if n > 244_300 or w > 2_500_000 else 12)
    groups = len(depths) + depths.count(13)
    space = 1 << 24
    spec = {
        # initial depth, refinements, tested addresses, total path length
        "root": (0, 0, 1, 0),
        "uniform": (12, 0, space, space*12),
        "joint": (12, groups-4096, space, sum(depths)*4096),
        "singleton": (24, 0, space, space*24),
        "chain": (0, 24, space, sum(n*2**(24-n) for n in range(1, 25))+24),
    }
    draws, rounds = 2**18, 8
    hashes = {}

    def replay(shape, start, stride):
        key = (shape, start, stride)
        if key not in hashes:
            home, checksum = start, 0
            for _ in range(draws):
                depth = depths[home >> 12] if shape == "joint" else spec[shape][0]
                if shape == "chain":
                    depth = min(24, 25-home.bit_length())
                last = 48 + ((home >> (24-depth)) & 1) if depth else 0
                checksum = (checksum*257 + 5*depth + last) & 0xffffffff
                home = (home + stride) & 0xffffff
            hashes[key] = checksum if checksum < 2**31 else checksum - 2**32
        return hashes[key]

    cases = [("root", "dispersed"), ("uniform", "dispersed"), ("joint", "sequential"),
             ("joint", "dispersed"), ("joint", "concentrated"), ("singleton", "dispersed"),
             ("chain", "concentrated")]
    sources = None
    results = {}
    for version in ("v22.24.0", "v24.22.3"):
        r = load("router-node" + version[1:3])
        check((r["experiment"], r["node"], r["platform"], r["arch"], r["draws"], r["rounds"]) ==
              (1, version, "linux", "x64", draws, rounds), "router toolchain")
        old, new = r["sources"]
        check(old["placement"] == new["placement"] and old["geometry"] != new["geometry"] and
              all(len(bytes.fromhex(v)) == 32 for row in r["sources"] for v in row.values()), "router builds")
        check(sources is None or r["sources"] == sources, "runtime build differences")
        sources = r["sources"]
        for name, (depth, splits, count, bits) in spec.items():
            config = r["configurations"][name]
            check(r["comparisons"][name] == dict(count=count, bits=bits, leaves=2**depth + splits),
                  "router address coverage " + name)
            check((config["depth"], config["splits"], config["copies"]) ==
                  (depth, splits, 96 if name == "joint" else 4096), "router creation " + name)
            check(len(config["firstNs"]) == 2 and min(config["firstNs"]) > 0 and
                  all(len(config[k]) == 2 and all(len(t) == 3 and median(t) > 0 for t in config[k])
                      for k in ("buildNs", "retained")), "router cost observations")
        check([(t["shape"], t["mode"]) for t in r["trials"]] == cases, "router workload")
        ratios = {}
        for trial in r["trials"]:
            shape, mode = trial["shape"], trial["mode"]
            stride = {"sequential": 1, "dispersed": 7777777, "concentrated": 0}[mode]
            rows = trial["rows"]
            check(len(rows) == rounds and stride == trial["stride"], "trial count")
            for i, row in enumerate(rows):
                offset = (0x600000 + i*0x200000) % space if stride else 0
                check(row["first"] == i%2 and row["offset"] == offset and
                      len(row["ns"]) == 2 and min(row["ns"]) > 0, "trial ordering or time")
                check(row["checksum"] == replay(shape, offset, stride), "router result checksum")
            pair = [median(row["ns"][side] for row in rows)/draws for side in (0, 1)]
            ratio = pair[0]/pair[1]
            check(trial["nsPerLookup"] == pair and trial["ratio"] == ratio, "router medians")
            ratios[shape + "/" + mode] = round(ratio, 3)
        results[version] = ratios
    return dict(lookupRatios=results, comparisonsPerRuntime=sum(v[2] for v in spec.values()),
                recountMs=[t["recountThreeRoutersMs"] for t in times])


def alarms():
    """Recover the address histograms, page counts and port calls from the trace inputs."""
    page, pause, recovery, lease = 32, 10, 30000, 90000
    slots = [home("org_example1", f"urn:admetos:demo:profile:{i}") for i in range(65536)]
    rows = []
    for profiles, submissions in [(5, 5), (65536, 65536), (32, 65536), (1, 65536)]:
        for depth in (0, 12, 24):
            histogram = Counter(p >> (24 - depth) for p in slots[:profiles])
            jobs = [count * (submissions // profiles) for count in histogram.values()]
            passes = [(n + page - 1) // page for n in jobs]
            owners, pages = len(jobs), sum(passes)
            rows.append(dict(profiles=profiles, submissions=submissions, depth=depth, possible=2**depth,
                             owners=owners, peakJobs=max(jobs), peakPages=max(passes),
                             reads=2*(submissions + pages), sets=owners + 2*pages, deletes=owners,
                             pages=pages, handled=sum(jobs)))

    def snapshot(at, alarm, delivered, due, submissions):
        return dict(at=at, alarm=alarm, delivered=delivered, due=due, version=1,
                    submissions=submissions, uniqueEvents=int(submissions > 0))

    expiry = recovery + lease
    stops = dict(committed=snapshot(0, recovery, False, 0, 0),
                 dequeued=snapshot(recovery, None, True, 0, 0),
                 submitted=snapshot(recovery, 2*recovery, True, expiry, 1),
                 settled=snapshot(expiry, expiry+recovery, True, None, 2),
                 recovered=snapshot(expiry, None, False, None, 2),
                 unprotected=snapshot(0, None, False, 0, 0),
                 repaired=snapshot(pause, None, False, None, 1))
    for node in ("22.24.0", "24.22.3"):
        evidence = load("alarms-node" + node[:2])
        check(evidence == dict(experiment=1, sdk="0.9.0", node="v"+node, sqlite="3.54.1",
                               recovery=recovery, lease=lease, pause=pause, page=page,
                               journal="WAL", synchronous="FULL", signal="SIGKILL",
                               stops=stops, bursts=rows), "alarm coverage and counts")
    return dict(runtimes=2, stopsPerRuntime=5, burstsPerRuntime=len(rows),
                submissions=sum(r["handled"] for r in rows), page=page, distributed=rows[3:6])


def application_review():
    """Independent finite object oracle, without SDK code or inferred schema relations."""
    alphabet = (None, "a", "b")  # None represents a missing property in this finite test
    domain = tuple(product(alphabet, repeat=2))
    fields = ((None,), (None, "a"), (None, "b"), alphabet, ("a",), ("b",), ("a", "b"))
    accepted = [{item for item in domain if item[0] in x and item[1] in y} for x, y in product(fields, repeat=2)]
    check(len(set(map(frozenset, accepted))) == 49, "wire test coverage")
    matrix = ["".join("=" if a == b else ">" if a < b else "<" if b < a else "!" for b in accepted) for a in accepted]
    counts = Counter("".join(matrix))
    check(counts == {"=": 49, ">": 312, "<": 312, "!": 1728}, "reader relationships")
    expected = None
    for node in ("22.24.0", "24.22.3"):
        run = load("app-review-node" + node[:2])
        check((run["node"], run["sdk"], run["experiment"]) == ("v"+node, "0.9.0", 1), "review environment")
        check(run["commands"] == [0, 1, 2] and run["matrix"] == matrix, "installed comparison")
        report = run["change"]
        check((report["appId"], report["reviewVersion"], report["status"]) == ("field-notes", 1, "changed"),
              "generated change status")
        old, new = report["baseline"], report["candidate"]
        check(old["toolsDigest"] == new["toolsDigest"] and old["contractDigest"] != new["contractDigest"],
              "declaration and tool identities")
        check(report["changes"] == [
            dict(area="tool", tool="save", field=field, kind=kind)
            for field, kind in (("agents", "disabled"), ("acceptsIfMatch", "disabled"), ("keyArgument", "removed"))
        ], "same-pin changes")
        check(expected is None or report == expected, "different application review")
        expected = report
    release = load("web-registration")
    change, history = release["change"], release["registration"]
    check(history["beforeWeb"] == expected, "retained pre-web baseline")
    check(change["changes"] == expected["changes"], "current agent, conditional and key decisions")
    old = expected["baseline"]
    fresh = change["baseline"]
    examples = [report[k] for report in (expected, change) for k in ("baseline", "candidate")]
    check(len({record["contractDigest"] for record in examples}) == 4 and
          len({record["toolsDigest"] for record in examples}) == 1, "four builds, one tool policy")
    for key, a, b, action in (("upgrade", old, fresh, "added"), ("rollback", fresh, old, "removed")):
        check(history[key] == dict(reviewVersion=1, appId="field-notes", status="changed",
            baseline=a, candidate=b,
            changes=[dict(area="manifest", field="auth.backchannelLogoutUri", kind=action)]),
            "registration " + key)
    prior, current = load("python-pre-web"), load("python")
    check(prior["vectors"]["contract"] == old["contractDigest"] and
          current["vectors"]["contract"] == fresh["contractDigest"], "Python application pins")
    prior["vectors"]["contract"] = fresh["contractDigest"]
    check(prior == current, "Python mixed-runtime trial apart from the registration")
    return dict(registrationChanges=1, readerPairs=sum(counts.values()), equivalent=counts["="], upgradeOnly=counts[">"],
                rollbackOnly=counts["<"], neither=counts["!"], samePinChanges=3)


def fleet():
    # Independently enumerate every legal set of occupied homes for the
    # tiny instance. Each controller has three total slots and one per cell.
    homes = ("00", "01", "10", "11")
    cuts = (("",), ("0", "1"), ("00", "01", "1"), ("0", "10", "11"), homes)
    possible = {}
    for i, leaves in enumerate(cuts):
        for b in set().union(*cuts):
            rows = []
            for occupied in product((0, 1), repeat=4):
                used = [h for h, active in zip(homes, occupied) if active]
                if len(used) <= 3 and all(sum(h.startswith(c) for h in used) <= 1 for c in leaves):
                    rows.append(sum(h.startswith(b) for h in used))
            possible[i, b] = max(rows)
    table = sha256()
    windows = comparisons = larger = missed = 0
    for cut, a, b, x, y in product(cuts, range(5), range(5), range(5), range(5)):
        for mode in range(4):
            def peak(roles):
                n = len(roles[0])
                cells = [max(sum(possible[k, c] for k in row) for row in roles) for c in cut]
                highest = max(cells)
                return [3*n, 2*n, highest, cut[cells.index(highest)], sum(q > 3 for q in cells)]
            schedules = [u + v for u, v in product(
                [(a, x)] if mode & 1 else [(a,), (x,)], [(b, y)] if mode & 2 else [(b,), (y,)])]
            old, rolling, new = peak([(a, b)]), peak(schedules), peak([(x, y)])
            record = json.dumps([old, rolling, new], separators=(",", ":")) + "\n"
            table.update(record.encode("ascii"))
            if mode == 0:
                larger += rolling[2] > max(old[2], new[2])
                missed += old[4] == new[4] == 0 and rolling[4] > 0
            windows += 1
            comparisons += len(cut)
    check((windows, comparisons) == (12_500, 32_500) and 0 < missed <= larger, "finite fleet")
    finite = dict(windows=windows, comparisons=comparisons, excessDuringExclusive=missed,
                  largerMixtures=larger, overlap=9_375, hash=table.hexdigest())

    # Recover the exact parent prefixes from the independently checked
    # two-column demand evidence. The rollout test exchanges their two halves.
    ranges = load("workload-ranges")
    selected = []
    for i in range(4096):
        p, h = (sum(ranges[k][2*i:2*i+2]) for k in ("population", "popular"))
        if p > 244_300 or p+8990*h > 2_500_000:
            selected.append(format(i, "012b"))
    check(len(selected) == 2405, "qualified prefixes")
    a, b = ([p for p in selected if p.startswith(c)] for c in "01")
    phases = ("before", "rolling", "after")
    prefixes = [format(i, "012b") for i in range(4096)]
    kinds = ("total", "perWorkspace", "perCell")
    def score(t, w, c, p, over=0, bad=()):
        return dict(total=t, perWorkspace=w, perCell=c, prefix=p, excessCells=over, exceeded=list(bad))

    def profile(depth, s, rev, total, org, cell):
        return dict(layout=dict(geometryVersion=1, depth=depth, splits=s, revision=rev),
                    limits=dict(total=total, perWorkspace=org, perCell=cell))

    def group(name, n, old, new, mode="exclusive"):
        return dict(name=name, copies=n, handoff=mode, before=old, after=new)

    cases = {}
    def add(name, before, after, budget, groups, outcomes):
        window = dict(fleetVersion=1, appId="demo", domain="simulation", reference=name,
                      expected=dict(before=before, after=after), budget=budget, groups=groups)
        wire = dict(protocol="admetos.fleet.window.v1", window=window)
        payload = json.dumps(wire, sort_keys=True, separators=(",", ":")).encode()
        review = dict(zip(phases, outcomes))
        cases[name] = (len(json.dumps(window, separators=(",", ":")).encode()),
                       dict(kind="hold" if review["rolling"]["exceeded"] else "fits",
                            cells=2 ** budget["layout"]["depth"], windowHash="sha256:"+sha256(payload).hexdigest(),
                            **review))
    one = profile(0, [], 1, 8, 3, 2)
    add("single", 0, 1, one, [group("front", 1, None, one)],
        [score(0, 0, 0, ""), score(8, 3, 2, ""), score(8, 3, 2, "")])
    budget = profile(12, [], 1, 524_288, 131_072, 6144)
    def member(s, rev):
        return profile(12, s, rev, 128, 32, 1)
    for name in ("exclusive", "overlap", "first", "second"):
        mode = "overlap" if name == "overlap" else "exclusive"
        groups = [group(key, 2048, member([], 2) if name == "second" else member(start, 1),
                        member([], 2) if name == "first" else member(end, 3), mode)
                  for key, start, end in (("east", a, b), ("west", b, a))]
        # Explicitly evaluate the possible live sets. At most four local
        # configurations are present. The maximum at each prefix is separate.
        live = [set(g[side]["layout"]["splits"]) for side in ("before", "after") for g in groups]
        orders = [(0, 1, 2, 3)] if name == "overlap" else list(product((0, 2), (1, 3)))
        outcomes = []
        for options in ([(0, 1)], orders, [(2, 3)]):
            k = len(options[0]) * 2048
            loads = [2048 * max(sum(1+(p in live[g]) for g in order) for order in options) for p in prefixes]
            highest = max(loads)
            over = sum(n > 6144 for n in loads)
            bad = kinds if k > 4096 else (["perCell"] if over else [])
            outcomes.append(score(128*k, 32*k, highest, prefixes[loads.index(highest)], over, bad))
        add(name, 4096, 4096, budget, groups, outcomes)
    amount, billion = 2 * 10**15, 10**9
    huge = profile(24, [], 2, billion, billion, billion)
    old = profile(0, [], 1, billion, billion, billion)
    limit = profile(24, [], 1, amount, amount, amount-1)
    full = score(10**15, 10**15, 10**15, "0"*24)
    add("million", 10**6, 10**6, limit, [group("max", 10**6, old, huge, "overlap")],
        [full, score(amount, amount, amount, "0"*24, 2**24, ["perCell"]), full])
    def block(k, rev):
        return profile(16, [format(i, "016b") for i in range(4096*k, 4096*(k+1))], rev, 4, 2, 1)
    add("sparse", 8, 8, profile(16, [], 1, 32, 16, 8),
        [group("pair-"+str(i), 1, block(2*i, 1), block(2*i+1, 2)) for i in range(8)],
        [score(32, 16, 9, format(first, "016b"), over, ["perCell"])
         for first, over in ((0, 32768), (0, 65536), (4096, 32768))])
    for run in ("v22.24.0", "v24.22.3"):
        r = load("fleet-node"+run[1:3])
        check((r["experiment"], r["sdk"], r["node"]) == (1, "0.9.0", run), "fleet tools")
        check(r["groups"] == [len(a), len(b)] and r["processMaxRssKiB"] > 0, "fleet sample")
        check(r["finite"].pop("elapsedMs") > 0 and r["finite"] == finite, "fleet enumeration")
        check(r["states"] == [dict(phase=state, revision=1, active=n, cells=int(n == 3), workspaces=int(n > 1))
                              for state, n in zip(["live"]+["draining"]*3+["retired"], [3, 3, 2, 1, 0])],
              "fleet retirement")
        check([row["name"] for row in r["rows"]] == list(cases), "fleet controls")
        for row in r["rows"]:
            check(row["elapsedMs"] > 0 and (row["bytes"], row["review"]) == cases[row["name"]],
                  "fleet " + row["name"])
    return dict(windows=windows, leaves=comparisons, higherExclusive=larger, missed=missed,
                excess={k: v[1]["rolling"]["excessCells"] for k, v in cases.items()})


def discovery():
    sizes = (1, 63, 64, 65, 99, 100, 101, 256)
    routes = ("all", "installed", "search", "describe", "compare", "page")
    for control in (True, False):
        suffix = "-control" if control else ""
        directory = load("directory" + suffix)
        check([r["size"] for r in directory["samples"]] == list(sizes), "directory samples")
        for row in directory["samples"]:
            n = row["size"]
            count = min(n, 100) if control else n
            full = dict(many=1, one=2 * count) if control else dict(many=n // 64 + 1 + (n+63) // 64, one=0)
            check(row == dict(size=n, returned=count, includesLast=n == count, full=full, direct=dict(one=2, many=0)),
                  "catalog database reads")
        plans = directory["plans"]
        check("appInstallation_organizationId_appId_uidx" in plans["grants"][0], "installation index")
        check(("SCAN oauthClient" if control else "oauthClient_softwareId_applicationType_idx") in plans["clients"][0],
              "registration lookup")
        gateway = load("discovery" + suffix)
        observations = gateway.pop("observations")
        check(gateway == dict(experiment=1, core=9, page=100, toolsPerProduct=8), "gateway discovery inputs")
        check([(o["size"], o["route"]) for o in observations] == list(product([1, 32, 256], routes)), "route coverage")
        for o in observations:
            route, n = o["route"], o["size"]
            pages = (9 + 8*n + 99) // 100
            requests = pages if route == "all" else 2 if route == "compare" else 1
            returned = n if control or route in ("all", "installed") else 1
            for visit in ("first", "repeat"):
                apps = 0 if visit == "repeat" or route == "installed" else n if route == "all" else 1
                check(o[visit] == dict(requests=requests, catalogs=requests, catalogEntries=returned*requests,
                                       exchanges=apps, initializations=apps, notifications=apps, lists=apps,
                                       calls=0, products=apps), "discovery " + visit + " " + route)
    final = directory["samples"][-1]
    return dict(installed=final["size"], fullListAdapterReads=sum(final["full"].values()),
                directAdapterReads=sum(final["direct"].values()),
                first={o["route"]: {key: o["first"][key] for key in ("requests", "catalogEntries", "products")}
                       for o in observations if o["size"] == final["size"]})


def registration():
    sizes = (1, 63, 64, 65, 99, 100, 101, 256, 4096, 256)
    results = {}
    for control in (True, False):
        samples = load("registration-control" if control else "registration")
        rows = samples["observations"]
        check(samples["experiment"] == 1 and tuple(r["size"] for r in rows) == sizes, "release fixtures")
        for index, (n, row) in enumerate(zip(sizes, rows)):
            notices = min(n, 100) if control else n
            distinct = n if index == len(rows)-1 else min(6, n)
            work = 18 + notices if control else 41 if distinct == 256 else 21
            check(row == dict(size=n, policies=distinct, statements=work, unchanged=17, notices=notices,
                              missing=n-notices, extra=0, duplicate=0, wrong=0), "registration audit")
        results["control" if control else "current"] = dict(shared=rows[-2], diverse=rows[-1])
    return results


def publication():
    sizes = dict(empty=0, one=1, oneOther=1, six=4096, common=65536, commonOther=65536,
                 wide=4096, skew=4096, unique256=256, unique1024=1024, unique4096=4096, uniqueWide=4096)
    cases = [(name, auto) for name in sizes for auto in
             ((True, False) if name == "wide" or name.startswith("unique") else (True,))]
    named = dict(sort="bab1146", distinct="74e96b4", keyed="3e8a7c2", reuse="c76528e")
    data = load("publication")
    rows = data.pop("observations")
    check(data.pop("order") == [list(named), list(reversed(named))] and data.pop("versions") == named,
          "publication orders")
    check(data == dict(experiment=1, sqlite="3.53.1", architecture="x86_64", database="DELETE/FULL",
                       tempStore="memory", cacheKiB=4096), "capture environment")
    check([(r["case"], r["automaticIndex"]) for r in rows] == cases, "capture cases")
    old = load("publication-control")
    controls = old.pop("observations")
    check(data == old and len(controls) == 15, "early publication control")
    selected = {}
    for row in rows:
        name, auto = row["case"], row["automaticIndex"]
        n = sizes[name]
        check(row["pageSize"] == 4096 and row["active"] == row["checked"] == n and row["removed"] == 1
              and row["unrelated"] == (65536 if name.endswith("Other") else 0), "audience")
        weights = Counter(i if name.startswith("unique") else i % 6 if name == "six"
                          else (1 + i // 8 % 31 if i % 8 == 0 else 0) if name == "skew" else 0 for i in range(n))
        bins = Counter()
        for count in weights.values():
            full, rest = divmod(count, 256)
            if full:
                bins["256"] += full
            if rest:
                bins[str(rest)] += 1
        check(len(weights) == row["distinct"] and row["groupSizes"] == bins and
              row["memberBytes"] == 32 * n + sum(bins.values()) and
              0 <= row["capturedPinBytes"] <= row["sourcePinBytes"] < max(1, n * 65536), "group coverage")
        trials = row.pop("measurements")
        check(list(trials) == list(named), "capture variants")
        if name != "uniqueWide":
            early = controls.pop(0)
            check(all(early[field] == value for field, value in row.items()), "unchanged capture controls")
        for edition, pair in trials.items():
            check(len(pair) == 2, "capture repetitions")
            for t in pair:
                check(all(type(v) is int and v >= 0 for v in t.values()) and t["peakKiB"] >= t["beforeKiB"] > 0
                      and t["wallNs"] and t["cpuNs"] and t["stepsRoundedDown"] % 1000 == 0
                      and 0 <= t["freedBytes"] < t["databaseBytesAfter"]
                      and 0 < t["databaseBytesBefore"] <= t["databaseBytesAfter"], "SQLite measurements")
        if name.startswith("unique"):
            check(max(t["stepsRoundedDown"] for t in trials["reuse"]) <= 200 * n, "distinct pin scaling")
        if name in ("wide", "uniqueWide"):
            check(min(t["peakKiB"] for t in trials["sort"]) > 450 * 1024
                  and max(t["peakKiB"] for t in trials["reuse"]) < 24 * 1024, "wide capture RSS")
        if name == "uniqueWide":
            check(row["capturedPinBytes"] == row["sourcePinBytes"] and
                  max(t["databaseBytesAfter"] for t in trials["reuse"]) <=
                  min(t["databaseBytesAfter"] for t in trials["sort"]) + 4 * 1048576,
                  "wide distinct database allocation")
        if auto and name in ("common", "wide", "uniqueWide"):
            selected[name] = dict(sourceBytes=row["sourcePinBytes"], capturedBytes=row["capturedPinBytes"],
                                  groups=sum(bins.values()), **{key: {measure: max(t[measure] for t in trials[key])
                                  for measure in ("peakKiB", "databaseBytesAfter", "stepsRoundedDown")}
                                  for key in ("sort", "reuse")})
    return dict(registration=registration(), engineRuns=len(cases)*len(named)*2, capture=selected)


def layout_history():
    # Use large integers as explicit membership sets for the census examples.
    # This check deliberately does not use the SDK's per-level gap calculation.
    def fold(values):
        union = 0
        for value in values:
            union |= value
        return union

    def alternatives(frames, prices):
        cell, split, merge = prices
        width = (split + merge + cell - 1) // cell
        last = (merge + cell - 1) // cell
        end = len(frames) - 1
        growing, delayed, hindsight = [], [], []
        seen = frames[0]
        for t in range(1, end + 1):
            seen |= frames[t]
            growing.append(seen)
            delayed.append(fold(frames[max(0, t-width+1):t+1]))
            best = frames[t]
            for a in range(max(0, t-width+1), t):
                if end-a < last:
                    best |= frames[a]
                for b in range(t+1, min(end, a+width)+1):
                    best |= frames[a] & frames[b]
            hindsight.append(best)
        return dict(immediate=frames[1:], growOnly=growing, delayed=delayed, hindsight=hindsight)

    def measure(start, actions):
        previous = start
        added = retired = peak = changes = intervals = unencodable = 0
        for current in actions:
            plus, minus = (current & ~previous).bit_count(), (previous & ~current).bit_count()
            added += plus
            retired += minus
            changes = max(changes, plus + minus)
            peak = max(peak, current.bit_count()+1)
            intervals += current.bit_count()
            lowest_missing = ((~current) & (current + 1)).bit_length() - 1
            depth = (lowest_missing + 1).bit_length() - 1
            exception_count = (current >> (2**depth-1)).bit_count()
            if exception_count > 4096:
                unencodable += 1
                while exception_count > 4096:
                    depth += 1
                    exception_count = (current >> (2**depth-1)).bit_count()
            previous = current
        cells = previous.bit_count()+1
        return dict(splits=added, merges=retired, totalCost=intervals+added*5+retired*3,
                    extraCellIntervals=intervals, peakCells=peak, peakChanges=changes,
                    unencodableIntervals=unencodable, finalCells=cells, finalDepth=depth,
                    extraCells=2**depth + exception_count - cells)

    def policies(frames):
        return {name: measure(frames[0], cuts) for name, cuts in alternatives(frames, (1, 5, 3)).items()}

    hist = load("workload-ranges")
    population, popular = hist["population"], hist["popular"]
    base = 2**4095-1

    def floor(shift, weight):
        mask = base
        for i in range(4096):
            profiles = population[2*i]+population[2*i+1]
            first = 2*((i+shift) % 4096)
            effort = profiles + weight*(popular[first]+popular[first+1])
            if profiles > 244300 or effort > 2500000:
                mask |= 1 << (4095+i)
        return mask

    hot, cold = floor(0, 8990), floor(0, 0)
    day = range(96)
    windows = dict(steady=[hot]*96, alternating=[hot, cold]*48, rotating=[floor(257*i, 8990) for i in day],
                   short=[hot if i == 3 else cold for i in day], gap=[hot if i%9 == 0 else cold for i in day],
                   expansion=[0]*8 + [hot]*64 + [0]*24)
    observations = {}
    for name, samples in windows.items():
        start = 0 if name == "expansion" else base
        observations[name] = dict(intervals=96, initialCells=start.bit_count()+1,
            explicit=sum((k >> 4095).bit_count() for k in samples), policies=policies([start, *samples]))

    area = 2**14 - 1
    full, part = 2**area-1, 2**4096-1
    overflow = policies([full, full | (part << area), full | (part << (area+8192))])
    one = 2**24 - 1

    def totals(opened, closed, live, final):
        return dict(totalCost=one*(opened*5+closed*3+live), splits=one*opened, merges=one*closed,
                    extraCellIntervals=one*live, peakCells=2**24, peakChanges=one, unencodableIntervals=0,
                    finalCells=2**final, finalDepth=final, extraCells=0)

    maximum = dict(intervals=4096, policies=dict(immediate=totals(512, 512, 512, 0), growOnly=totals(1, 0, 4096, 24),
                   delayed=totals(1, 0, 4096, 24), hindsight=totals(1, 1, 4089, 0)))
    cases = [dict(height=h, intervals=n, everyStart=every, cuts=k, runs=r, better=b, worse=w, initialNeeded=x)
             for h, n, every, k, r, b, w, x in [(1, 6, True, 2, 512, 240, 100, 3),
                (2, 4, True, 5, 12500, 5919, 2336, 11), (3, 3, False, 26, 70304, 27805, 11381, 0)]]
    for row in cases:
        check(row["runs"] == 4 * row["cuts"] ** (row["intervals"]+row["everyStart"]), "cut count")
    for node, version in [(22, "v22.24.0"), (24, "v24.22.3")]:
        item = load("history-node" + str(node))
        light = load("history-light" + str(node))
        for other in [light["full"], *light["replays"].values()]:
            check(0 < other.pop("ms") < 3600000, "portable replay duration")
        check(item["node"] == version and item["experiment"] == 1 and item["sdk"] == "0.9.0", "history versions")
        check(item["exhaustive"] == cases and item["source"] == load("workload-joint")["population"] and
              item["prices"] == dict(cell=1, split=5, merge=3) and item["intervalMs"] == 900000, "history input")
        check((item["busy"], item["quiet"]) == (hot.bit_count()-4095, cold.bit_count()-4095), "capacity floors")
        for case in [item["full"], *item["replays"].values()]:
            check(0 < case.pop("ms") < 3600000, "history clock")
        check(item == light, "portable history drift")
        check(item["full"] == maximum and item["overflow"] == overflow, "depth and format limits")
        check(item["replays"] == observations, "capacity histories")
    return dict(histories=sum(c["runs"] for c in cases), scenarios=len(observations), fullIntervals=4096,
                alternating={k: v["totalCost"] for k, v in observations["alternating"]["policies"].items()})


def compatibility(name="compatibility-history-light", additions=29, canonical=10, paths=38):
    r = load(name)
    trio = ["@admetos/" + name for name in ("contracts", "sdk", "conformance")]
    check(r["experiment"] == 1 and (r["compiler"], r["node"]) == ("5.9.3", "v22.24.0"), "comparison tools")
    deps = dict(jose="6.3.0", zod="4.6.7")
    check(r["from"] == {**dict(zip(trio, ["0.1.0", "0.1.0", "0.8.0"])), **deps}, "previous versions")
    check(r["to"] == {**dict.fromkeys(trio, "0.9.0"), **deps}, "compared versions")
    for side in ("before", "after"):
        hashes = r["fingerprints"][side]
        check(set(hashes) == set(trio) and all(len(h) == 64 and h == bytes.fromhex(h).hex()
                                                 for h in hashes.values()), "package fingerprints")
    entries, prior, total = r["entries"], r["previous"], r["total"]
    added = set(entries["added"])
    check(entries["old"] == len(prior) == 20 and len(added) == len(entries["added"]) == paths - 20, "compared paths")
    check(not set(prior).intersection(added) and len(prior) + len(added) == entries["current"] == paths, "new paths")
    check(set(prior).issuperset(trio), "missing package")
    check(total == dict(runtime=1122, declarations=1373, values=1122, types=498, generic=19, any=0, added=additions),
          "original interface")
    for field in total:
        check(total[field] == sum(row[field] for row in prior.values()), "comparison total " + field)
    check(all(item["runtime"] == item["values"] and item["declarations"] <= item["values"] + item["types"]
              for item in prior.values()), "comparison counts")
    generics = r["generics"]
    check(len({(entry, name) for entry, name, mode in generics}) == total["generic"] and
          Counter(mode for entry, name, mode in generics) == dict(quantified=10, callable=9), "generic controls")
    check(r["failureControls"] == ["missing", "return", "input and output type", "generic result"] and
          r["failures"] == [], "compatibility controls")
    identities = {"CURRENT_TRACEPARENT", "TokenBuckets", "RateLimitCounter", "TripTracker", "DedupeLedger",
                  "Coalescer", "FanInBarrier", "FlapGuard", "SubjectSequencer"}
    check(len(r["controls"]) == len(identities) and
          {name for entry, name, issues in r["controls"] if entry in prior and issues} == identities,
          "separate installations")
    # TypeScript sometimes emits enum properties in a different order.
    # The consumer trial also added the optional manifest receive filter.
    changes = [] if name in ("compatibility-discovery", "compatibility-model",
                             "compatibility-history", "compatibility-history-light", "compatibility-stdio", "compatibility-modern-control", "compatibility-modern", "compatibility-negotiation", "compatibility-ranges",
                             "compatibility-growth", "compatibility-intervals", "compatibility-intervals-light",
                             "compatibility-pages", "compatibility-shared") else [[trio[0], "CARDS_EVENT_DATA"], [trio[0], "DRIVE_EVENT_DATA"]]
    if name in ("compatibility-consumers","compatibility-contraction","compatibility-archive","compatibility-web","compatibility-metrics","compatibility-demand","compatibility-adoption","compatibility-batches","compatibility-resident","compatibility-project","compatibility-webhooks","compatibility-pair"):
        changes = [[trio[0], "AppManifest"], [trio[0], "TurnEventData"]]
    if name in ("compatibility-registration","compatibility-transfer","compatibility-group","compatibility-attachments","compatibility-meter","compatibility-counter"):
        changes = [[trio[0], key] for key in (
            "OrgClaim", "AccessTokenClaims", "IdTokenClaims", "AgentTokenClaims", "InstallationGrant",
            "InstallationRemovedData", "ACCOUNTS_EVENT_DATA", "AppManifest", "TurnEventData")]
    check(r["changedDeclarations"] == changes, "changed declarations")
    check(r["examples"] == dict(urn=11, hash=8, canonical=canonical, manifest=2, event=2, trace=5, publish=14),
          "observations")
    return dict(previousEntries=len(prior), declarations=total["declarations"], runtime=total["runtime"],
                duplicateInstallControls=len(identities), observations=sum(r["examples"].values()))


def bundles():
    final = {}
    inspected = set()
    for name in ("bundles", "bundles-offline", "bundles-compact", "bundles-position", "bundles-review", "bundles-fleet",
                 "bundles-discovery", "bundles-model", "bundles-history-control", "bundles-history", "bundles-stdio",
                 "bundles-modern-control", "bundles-modern", "bundles-ranges", "bundles-growth", "bundles-intervals", "bundles-intervals-light",
                 "bundles-pages", "bundles-metrics", "bundles-demand", "bundles-resident", "bundles-webhooks", "bundles-pair", "bundles-registration",
                 "bundles-transfer","bundles-group","bundles-attachments","bundles-meter","bundles-counter-prior","bundles-counter"):
        inspected.add(name)
        r = load(name)
        check((r["esbuild"], r["platform"], r["target"]) == ("0.28.2", "browser", "es2022"), "bundle toolchain")
        rows = {row["name"]: row for row in r["results"]}
        expected = {"home", "routing", "app", "agent", "gateway"}
        if "bundles-discovery" in inspected:
            expected.add("discovery")
        if "bundles-model" in inspected:
            expected.add("model")
        if "bundles-history-control" in inspected:
            expected.update(("history", "lab"))
            portable = name != "bundles-history-control"
            for k in ("history", "lab"):
                check((rows[k]["nonAdmetosSources"] == 0) == portable and
                      (rows[k]["minifiedBytes"] <= 16384) == portable, "history runtime cost")
        if "bundles-modern-control" in inspected:
            expected.update(("mcp", "gatewayWithMcp"))
            control = name.endswith("-control")
            check((rows["mcp"]["nonAdmetosSources"] > 0) == control, "MCP import control")
            if not control:
                expected.add("wire")
                check(rows["wire"]["nonAdmetosSources"] == 0 and rows["wire"]["ceiling"] == 4096 and
                      rows["mcp"]["ceiling"] == 8192, "wire import cost")
                if name == "bundles-modern":
                    check(all(rows[k]["minifiedBytes"] < final[k] for k in ("gateway", "mcp", "gatewayWithMcp",
                              "app", "discovery", "agent", "model")), "optimized imports")
        if "bundles-ranges" in inspected:
            expected.update(("rangeDirectory", "ranges"))
            for key, ceiling in (("rangeDirectory", 8192), ("ranges", 16384)):
                check(rows[key]["nonAdmetosSources"] == 0 and rows[key]["ceiling"] == ceiling, "range import cost")
            check(rows["rangeDirectory"]["minifiedBytes"] < rows["ranges"]["minifiedBytes"], "range separation")
        if "bundles-metrics" in inspected:
            expected.add("metrics")
            check(rows["metrics"]["nonAdmetosSources"] == 0 and rows["metrics"]["ceiling"] == 16384, "metric import cost")
        if "bundles-demand" in inspected:
            expected.add("demand")
            check(rows["demand"]["nonAdmetosSources"] == 0 and rows["demand"]["ceiling"] == 16384, "gate demand size")
        if "bundles-pair" in inspected:
            expected.add("pair")
            check(rows["pair"]["nonAdmetosSources"] == 0 and rows["pair"]["ceiling"] == 16384, "mixed gate size")
        if "bundles-registration" in inspected:
            expected.add("subscriptions")
            check(rows["subscriptions"]["ceiling"] == 256 * 1024, "setup import cost")
        if "bundles-transfer" in inspected:
            expected.add("writerTransfer")
            check(rows["writerTransfer"]["ceiling"] == 256 * 1024, "transfer contract import cost")
            check(all(rows[key]["minifiedBytes"]==n for key,n in final.items()
                      if (name,key)!=("bundles-counter","counter")), "existing bundle changed")
        if "bundles-group" in inspected:
            expected.add("appWithReads")
            check(rows["appWithReads"]["ceiling"] == 320 * 1024 and
                  0 < rows["appWithReads"]["minifiedBytes"]-rows["app"]["minifiedBytes"] < 8 * 1024,
                  "grouped reader import cost")
        if "bundles-attachments" in inspected:
            expected.add("attachments")
            check(rows["attachments"]["ceiling"] == 192 * 1024, "attachment import cost")
        if "bundles-meter" in inspected:
            expected.add("meter")
            check(rows["meter"]["ceiling"] == 192 * 1024, "meter import cost")
        if "bundles-counter-prior" in inspected:
            expected.add("counter")
            check(rows["counter"]["ceiling"] == 8192 and rows["counter"]["nonAdmetosSources"] == 0, "local counter")
        check(set(rows) == expected and len(r["results"]) == len(expected), "bundle set")
        for key, row in rows.items():
            check(0 < row["gzipBytes"] < row["minifiedBytes"] <= row["ceiling"], "bundle size")
            check(row["sources"] > row["nonAdmetosSources"] >= 0, "bundle composition")
            if key in ("home", "routing"):
                check(row["nonAdmetosSources"] == 0, "placement pulled in external runtime")
        final = {k: item["minifiedBytes"] for k, item in rows.items()}
    return final


def first_read():
    r = load("first-read")
    check(r["experiment"] == 1 and r["app"] == "job-desk" and r["jobs"] == [3183, 5305]
          and r["home"] == 6461956, "first read example")
    for job in r["jobs"]:
        check(home("org_test0001", f"urn:admetos:job-desk:job:{job}") == r["home"], "first read address")
    check(r["fields"] == ["step", "http", "outcome", "productReads", "version"], "first read observations")
    results = {}
    for name, version in (("current", 1), ("other job", 2), ("other workspace", 3),
                          ("updated before capture", 4), ("update after capture", 4), ("next read", 5),
                          ("withdrawal after capture", 5)):
        results[name] = [200, "ok", 1, version]
    for name in ("early withdrawal", "withdrawn"):
        results[name] = [403, "denied", 0, None]
    for name in ("withdrawal before capture", "refreshed before capture", "absent"):
        results[name] = [200, "refused", int(name == "absent"), None]
    for name in ("wrong job", "wrong lifetime", "wrong workspace", "invalid version"):
        results[name] = [500, "error", 1, None]
    check(len(r["cases"]) == len(results) == 16 and {v[0]: v[1:] for v in r["cases"]} == results,
          "first read result and timing")
    trials = [dict(actor=a, storage=s, calls=16) for a in ("person", "agent") for s in ("memory", "sqlite")]
    check(r["trials"] == trials, "first read combinations")

    sizes = load("first-read-bundles")
    check(sizes["experiment"] == 1 and sizes["esbuild"] == "0.28.2" and sizes["target"] == "es2022",
          "starter size method")
    notes, read = sizes["notes"], sizes["read"]
    check(notes["runtime"] == read["runtime"] == ["@admetos/contracts", "@admetos/sdk", "jose", "zod"] and
          notes["dev"] == read["dev"] == ["@admetos/conformance", "typescript"], "starter dependencies")
    check(read["scopes"] == ["openid", "context:read", "events:subscribe"] and
          read["agentScopes"] == ["context:read"] and read["tools"] == [["status", "read"]] and
          read["publishes"] == 0 and notes["publishes"] == 1 and read["subscribes"] == notes["subscribes"] == 8,
          "read only manifest")
    for item, label, counts in ((notes, "notes", [21, 11, 2022, 152]), (read, "read", [6, 3, 301, 119])):
        check(item["template"] == label and
              [item[k] for k in ("files", "sources", "lines", "entryLines")] == counts, "starter files")
        check(set(item["results"]) == {"contract", "server", "client"}, "starter entry points")
        for bundle in item["results"].values():
            check(0 < bundle["gzip"] < bundle["minified"] <= 384 * 1024, "starter size")
    for key, value in read["results"].items():
        check(all(value[metric] < notes["results"][key][metric] for metric in ("gzip", "minified")),
              "read entry sizes")
    inbox = load("inbox-bundles")
    current = dict(sizes, notes=dict(notes, files=23, sources=12, lines=2167))
    check(inbox == current, "inbox demo must leave installation, permissions and entry bundles unchanged")
    staged = load("starter-registration")
    for app in ("notes", "read"):
        item = staged[app]
        reference = dict(inbox[app], results=item["results"])
        if app == "notes":
            reference.update(files=24, lines=2272)
        check(item == reference, "registration example changed the starter contract")
        check(set(item["results"]) == set(inbox[app]["results"]), "starter paths")
        for entry in item["results"].values():
            check(0 < entry["gzip"] < entry["minified"] <= 384 * 1024, "starter sizes")
    control, now = load("starter-group-control"), load("starter-group")
    for report, lines, extra in ((control,316,False),(now,324,True)):
        entries = report["read"]["results"]
        prior = staged["read"]["results"]
        check(report == dict(staged,read=dict(staged["read"],lines=lines,entryLines=128,results=entries)),
              "grouped reader changes outside the server")
        check(set(entries)==set(prior) | ({"grouped"} if extra else set()), "new starter entries")
        check(all(entries[k]==prior[k] for k in ("client","contract")), "shared read on the client")
        for name in set(entries)-{"client","contract"}:
            check(0 < entries[name]["gzip"] < entries[name]["minified"] <= 384*1024, "server cost")
    for unit in ("minified","gzip"):
        get=lambda data,key="server":data["read"]["results"][key][unit]
        check(get(staged)<get(now)<get(control) and get(now)<get(now,"grouped") and
              get(now)-get(staged) < 512, "direct read entry")
    audit = load("audit-registration")
    check(staged["esbuild"] == audit["esbuild"] == "0.28.2" and staged["target"] == "es2022" and
          staged["experiment"] == audit["experiment"] == 1 and audit["identity"] is True and
          len(bytes.fromhex(audit["digest"])) == 32 and audit["languages"] == ["en", "el", "fr", "ja"],
          "registration sample builds")
    rows = {r["name"]:r for r in audit["results"]}
    check(len(rows) == len(audit["results"]) == 10 and rows["localized"]["selected"] == sorted(audit["languages"]),
          "language selection")
    for name in ("server", "contract", "client", "web", "agent"):
        row = rows[name]
        check(0 < row["gzip"] < row["minified"] <= 384 * 1024 and row["selected"] == ["en"],
              "generated entry")
        if name in staged["notes"]["results"]:
            equal = all(row[k] == v for k, v in staged["notes"]["results"][name].items())
            check(equal, "webhook sample size agreement")
    check(home("org_test0001", "urn:admetos:messaging:message:msg_" + str(94).zfill(26)) ==
          home("org_test0001", "urn:admetos:messaging:message:msg_" + str(360).zfill(26)) ==
          8150285, "message home pair")
    return dict(cases=len(results), trials=len(trials), home=r["home"], jobs=r["jobs"],
                sourceLines=now["read"]["lines"], notesLines=now["notes"]["lines"], readBundles=now["read"]["results"])


def starter_bundles():
    baseline, candidate = load("audit-control"), load("audit-light")
    captured = {}
    for name, run in (("control", baseline), ("candidate", candidate)):
        check(run["experiment"] == 1 and run["esbuild"] == "0.28.2" and run["identity"] is True, "browser client")
        check(run["languages"] == ["en", "el", "fr", "ja"] and run["digest"] == baseline["digest"] and
              len(bytes.fromhex(run["digest"])) == 32, "locale behavior")
        rows = {r["name"]: r for r in run["results"]}
        check(len(run["results"]) == 9 and set(rows) == {
            "server", "client", "contract", "agent", "namespace", "named", "alias", "sdkAlias", "localized",
        }, "entry set")
        for key, row in rows.items():
            check(0 < row["gzip"] < row["minified"], "entry sizes")
            if key in ("namespace", "named"):
                languages = ["en"]
            elif name == "candidate" and key not in ("alias", "sdkAlias"):
                languages = sorted(run["languages"]) if key == "localized" else ["en"]
            else:
                languages = None
            check(row["selected"] == languages and row["localeFiles"] == (len(languages) if languages else 64),
                  "language selection")
        captured[name] = {key: rows[key]["minified"] for key in ["server", "client", "contract", "agent"]}
    for key, size in captured["candidate"].items():
        check(size < captured["control"][key] / 2, "generated entry size")
    return captured


def negotiation():
    names = ["handshake", "both", "code32020", "code32021", "code32022",
             "wrongId", "notComplete", "missingRevision", "noHints"]
    probe = ["server/discover"]
    legacy = probe + ["initialize", "notifications/initialized", "tools/list", "tools/call"]
    profile = probe + ["tools/list", "tools/call"]
    for old, name in [(True, "negotiation-control"), (False, "negotiation")]:
        expected = []
        for trial in names:
            handshake = old or trial == "handshake"
            both = not old and trial == "both"
            methods = (legacy if handshake else profile if both else
                       profile[:2] if trial == "noHints" else probe)
            expected.append(dict(scenario=trial, methods=methods, reads=int(handshake or both),
                                 modernReads=int(both), mirrors=0 if old else 1 if handshake else len(methods),
                                 complete=0 if old else {"both":3,"wrongId":1,"missingRevision":1,"noHints":2}.get(trial, 0),
                                 passed=handshake or both))
        check(load(name) == dict(experiment=1, rows=expected), "conformance profile " + name)
    return dict(servers=len(names), valid=2, refused=len(names)-2, failedExchangeCalls=0)


def assurance_replay():
    """Check the current fixture against the archival controls without editing either."""
    def current(name):
        return json.loads((BASE.parent / (name + ".json")).read_text())

    packages = current("api")["packages"]
    sdk = packages["@admetos/sdk"]["version"]
    python = current("python-api")["version"]
    check(len(packages) == 3 and all(v["version"] == sdk for v in packages.values()), "mixed surface")
    check(sdk.replace("-rc.", "rc") == python, "wheel version")
    # In the read-only listing, three record patterns replace '*' with '{0,38}'.
    # Validate the full transcripts, including the unmodified request sizes.
    frames = load("mcp-wire")
    frames.update(experiment=2, sdk=sdk)
    for trial in frames["trials"]:
        modern = trial["start"] in ("direct", "discover")
        for row in trial["results"]:
            versions = row["received"] if modern else 1
            row["responseBytes"] += (len(sdk.encode()) - len("0.9.0")) * versions + (15 if trial["list"] else 0)
    check(frames == current("mcp-wire"), "updated transcript bytes")

    release = current("contract-review")
    archived = load("app-review-node22")
    for key in ("experiment", "commands", "matrix"):
        check(release[key] == archived[key], "release comparison " + key)
    check(release["sdk"] == sdk, "review SDK version")

    def identities(report):
        return [entry[key]["contractDigest"] for entry in (report["registration"]["beforeWeb"], report["change"])
                for key in ("baseline", "candidate")]

    earlier = load("web-registration")
    before, after = identities(earlier), identities(release)
    check(len(set(before + after)) == 8, "four new contract identities")
    remapped = json.dumps(earlier)
    for previous, fresh in zip(before, after):
        check(fresh.startswith("sha256:") and len(fresh) == 71 and
              all(c in "0123456789abcdef" for c in fresh[7:]), "contract digest")
        remapped = remapped.replace(previous, fresh)
    check(json.loads(remapped) == {k: release[k] for k in earlier}, "registration comparison or policy changed")
    paired = load("python")
    check(before[2] == paired["vectors"]["contract"], "prior Python pin")
    paired.update(package=python, runVersion=2)
    paired["vectors"].update(contract=after[2], recordBoundaries=7 * 5 * 5)
    check(current("python-interop") == paired, "current Python pin and mixed-runtime oracle")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true")
    args = parser.parse_args()
    assurance_replay()
    compatibility("compatibility", 17, 7, 34)
    compatibility("compatibility-compact", 19, 7, 34)
    compatibility("compatibility-position", 22, 8, 34)
    compatibility("compatibility-alarms", 22, 8, 35)
    compatibility("compatibility-review", 23, 8, 36)
    compatibility("compatibility-fleet", 25, 9, 37)
    compatibility("compatibility-discovery")
    compatibility("compatibility-model")
    compatibility("compatibility-history")
    compatibility("compatibility-history-light")
    compatibility("compatibility-stdio", 31, 10, 39)
    compatibility("compatibility-modern-control", 31, 10, 40)
    compatibility("compatibility-modern", 31, 10, 41)
    compatibility("compatibility-negotiation", 32, 10, 41)
    compatibility("compatibility-ranges", 32, 10, 42)
    compatibility("compatibility-growth", 32, 10, 42)
    compatibility("compatibility-intervals", 39, 10, 42)
    compatibility("compatibility-intervals-light", 39, 10, 42)
    compatibility("compatibility-pages", 39, 10, 43)
    compatibility("compatibility-shared", 46, 10, 45)
    compatibility("compatibility-consumers", 56, 11, 46)
    compatibility("compatibility-contraction", 59, 11, 46)
    compatibility("compatibility-archive", 62, 11, 47)
    compatibility("compatibility-web", 64, 11, 48)
    compatibility("compatibility-metrics", 64, 11, 49)
    compatibility("compatibility-demand", 64, 11, 49)
    compatibility("compatibility-adoption", 64, 11, 49)
    compatibility("compatibility-batches", 67, 11, 49)
    compatibility("compatibility-resident", 67, 11, 49)
    compatibility("compatibility-project", 67, 11, 49)
    compatibility("compatibility-webhooks", 68, 11, 49)
    compatibility("compatibility-pair", 68, 11, 49)
    compatibility("compatibility-registration", 77, 11, 50)
    compatibility("compatibility-transfer", 77, 11, 52)
    compatibility("compatibility-group", 77, 11, 53)
    compatibility("compatibility-attachments", 77, 11, 54)
    compatibility("compatibility-meter", 77, 13, 56)
    counters = runpy.run_path(str(HERE / "sdk-counter-evidence.py"))["review"]()
    meter = runpy.run_path(str(HERE / "sdk-meter-evidence.py"))["review"]()
    attachments = runpy.run_path(str(HERE / "sdk-attachment-evidence.py"))["review"]()
    grouped = runpy.run_path(str(HERE / "sdk-group-evidence.py"))
    shared_reads = dict(**grouped["review"](), intervals=grouped["windows"]())
    transfer = runpy.run_path(str(HERE / "sdk-transfer-evidence.py"))["review"]()
    registration = runpy.run_path(str(HERE / "sdk-registration-evidence.py"))["review"]()
    pairs = runpy.run_path(str(HERE / "sdk-gate-pair.py"))["review"]()
    webhooks = runpy.run_path(str(HERE / "sdk-fanout-evidence.py"))["review"]()
    admission = runpy.run_path(str(HERE / "sdk-slot-evidence.py"))["review"]()
    starters = runpy.run_path(str(HERE / "sdk-starter-evidence.py"))["review"]()
    residents = runpy.run_path(str(HERE / "sdk-resident-evidence.py"))["review"]()
    grouping = runpy.run_path(str(HERE / "sdk-directory-evidence.py"))["review"]()
    adoption = runpy.run_path(str(HERE / "sdk-adoption.py"))["review"]()
    locality = runpy.run_path(str(HERE / "sdk-locality-evidence.py"))["review"]()
    interruptions = runpy.run_path(str(HERE / "sdk-interruptions.py"))["review"]()
    demand = runpy.run_path(str(HERE / "sdk-demand.py"))["review"]()
    pressure = runpy.run_path(str(HERE / "sdk-pressure.py"))["review"]()
    metrics = runpy.run_path(str(HERE / "sdk-metrics.py"))["review"]()
    web = runpy.run_path(str(HERE / "sdk-web.py"))["review"]()
    pull = runpy.run_path(str(HERE / "sdk-pull-evidence.py"))["review"]()
    ranges = runpy.run_path(str(HERE / "sdk-range-evidence.py"))["review"]()
    graph = runpy.run_path(str(HERE / "sdk-graph-evidence.py"))["review"]()
    data = dict(evidenceVersion=1, placement=placement(), ranges=ranges, directory=access(), owners=owners(), delivery=delivery(),
                handoff=handoff(), offlineBundleBytes=bundles(), graph=graph, pull=pull, web=web,
                catalogAdoption=adoption, directoryBatches=grouping, locality=locality, gateDemand=demand, pressure=pressure, metrics=metrics, compatibility=compatibility("compatibility-counter", 77, 13, 56),
                transfer=transfer, groupedReads=shared_reads, attachments=attachments, meter=meter, counters=counters,
                residents=residents, starters=starters, webhooks=webhooks, admission=admission, registration=registration, gatePair=pairs,
                generatedImports=starter_bundles(), firstRead=first_read(), interruptions=interruptions,
                pythonMcp=connectors(), localClients=local_clients(), negotiation=negotiation(), jointReview=workload(), routing=routing(), retirement=retirement(), alarms=alarms(),
                applicationReview=application_review(), fleet=fleet(), history=layout_history(), discovery=discovery(), publication=publication())
    path = BASE / "summary.json"
    output = json.dumps(data, indent=2, sort_keys=True) + "\n"
    if args.check:
        check(path.read_text() == output, "summary drift")
    else:
        path.write_text(output)
    print("Verified three SDK censuses, independent counts, ordered ranges, interval pressure, copy schedules, 625 writer trees, 1,359,020 contraction budgets, record transfers from one, eight and 512 writers, dense activity, repeated decisions, capacity, 4,096 joint reports, two router comparisons, eight retention trials, two alarm replays, 2,401 application reader pairs, 12,500 fleet windows, six capacity histories, workspace discovery, 34,992 view orders, 12,288 neighbourhoods, 12 relationship pages, 16 transfers, 136 SQLite publication runs, membership, physical subdivision, browser bundles, four languages, twelve signed browser workloads, two browser widths, three independent session populations, 16,878 admission histories, six placement samples, three OTLP snapshots on two runtimes, 123,552 batch assignments, five demand examples, 462,315 mixed batches and 285,520 side totals, 16 read outcomes on two stores, eleven tool catalogs, paired placement at five depths, 44 private grouping bounds, 360 directory trials, 34 resident controls, 12 recovery cases, 8 durable runs, 12 installed agent checks, starter sizes, compatibility, two Python HTTP clients, 42 stdio sessions, 384 transcript reads, nine protocol selections, 56 validator outcomes, two consumer upgrades, 476,739 filter comparisons, 544 webhook decisions, 384 service admissions, 180 backlog measurements, four installed webhook runs, 228 SQL comparisons, 420 queue observations, nine delivery trials, 36 registration timelines, 24 last-position races, 186 overlapping deliveries, 50 registration costs, 28 replacement costs, six receipt bindings, four paired trials, 29 transfer workloads, 19 process stops, 268 controlled read workloads, 1,200 timed waves, 176,004 interval cases 32 attachment transfers through 5 GiB on both runtimes and 1,516,339 point queries across 18 meter runs.")


if __name__ == "__main__":
    main()
