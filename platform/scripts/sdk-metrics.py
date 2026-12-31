"""Check the installed SDK's raw OTLP/HTTP JSON bodies against independent expected measurements.
Optional --protobuf also decodes each request using the official OpenTelemetry protobuf definitions.
"""
import argparse
from bisect import bisect_left
from collections import Counter, defaultdict
from hashlib import sha256
from itertools import product
import json
from pathlib import Path
import re
from uuid import UUID

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"

ROLES = ("app", "ingress", "owner")
ACTORS = ("unknown", "person", "agent")
OPS = ("unknown", "control", "read", "change")
OUTCOMES = ("ok", "invalid", "denied", "refused", "busy", "upstream", "error", "deadline", "cancelled")
CLIENT = ("initialize", "initialized", "list", "call", "approval", "events", "publish", "token")
BOUNDS = (1, 2.5, 5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000, 30000, 60000, 120000)
PROFILE = {
    "mcp.requests": ("sum", "{request}", ("role",)),
    "mcp.outstanding": ("gauge", "{request}", ("role",)),
    "mcp.reserved": ("gauge", "{request}", ("role",)),
    "mcp.after_response": ("gauge", "{request}", ("role",)),
    "mcp.responses": ("sum", "{response}", ("role", "actor", "operation", "outcome")),
    "mcp.response.duration": ("histogram", "s", ("role", "outcome")),
    "mcp.reservation.duration": ("histogram", "s", ("role", "release")),
    "client.attempt.duration": ("histogram", "s", ("operation", "outcome")),
    "client.retries": ("sum", "{attempt}", ("operation",)),
    "metrics.dropped": ("sum", "{observation}", ()),
}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def expected(phase):
    rows = defaultdict(dict)
    rows["metrics.dropped"][()] = 2 if phase == "full" else 0
    if phase == "restart":
        return rows
    early = phase == "early"
    for role in (("app",) if early else ROLES):
        rows["mcp.requests"][(role,)] = 3 if early else 108 + 3 * int(role == "app")
        for key, n in (("outstanding", 2), ("reserved", 2), ("after_response", 1)):
            rows["mcp." + key][(role,)] = n if early else 0
    rows["mcp.responses"][("app", "person", "read", "deadline")] = 1
    rows["mcp.response.duration"][("app", "deadline")] = [15]
    if early:
        return rows
    for key in product(ROLES, ACTORS, OPS, OUTCOMES):
        rows["mcp.responses"][key] = 1 + int(key in (
            ("app", "unknown", "unknown", "busy"), ("app", "person", "read", "deadline"),
            ("app", "agent", "change", "ok")))
    hist = rows["mcp.response.duration"]
    for key in product(ROLES, OUTCOMES):
        hist.setdefault(key, []).extend([10] * 12)
    hist[("app", "busy")].append(0)
    hist[("app", "ok")].append(4)
    holds = rows["mcp.reservation.duration"]
    for role in ROLES:
        holds[(role, "before")] = [9] * 96
        holds[(role, "after")] = [12] * 12
    holds[("app", "before")].append(2)
    holds[("app", "after")].append(100)
    tries = rows["client.attempt.duration"]
    for key in product(CLIENT, ("ok", "rejected", "busy", "error", "cancelled", "deadline")):
        tries[key] = [10]
    tries[("call", "ok")] += [0] + [edge + eps for edge in BOUNDS for eps in (-.25, 0, .25)]
    for operation in CLIENT:
        rows["client.retries"][(operation,)] = 1
    return rows


def encode(data):
    return json.dumps(data, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def attributes(items):
    return [dict(key=k, value=dict(stringValue=v)) for k, v in items]


def checked_sample(phase, sample):
    data = sample["body"]
    resource, = data["resourceMetrics"]
    scope, = resource["scopeMetrics"]
    instance = resource["resource"]["attributes"][2]["value"]["stringValue"]
    uid = UUID(instance)
    check(uid.version == 4 and instance == str(uid), "instance UUID")
    check(set(data) == {"resourceMetrics"} and set(resource) == {"scopeMetrics", "resource"}, "envelope")
    check(resource["resource"] == {"attributes": attributes([
        ("service.name", "field-notes"), ("service.namespace", "admetos"), ("service.instance.id", instance)
    ])}, "resource attributes")
    check(set(scope) == {"scope", "metrics"} and
          scope["scope"] == dict(name="@admetos/sdk", version=json.loads((BASE.parent / "api.json").read_bytes())["packages"]["@admetos/sdk"]["version"]), "scope")
    rows = expected(phase)
    names, start, end = set(), set(), set()
    points = []
    for metric in scope["metrics"]:
        key = metric["name"].removeprefix("admetos.sdk.")
        check(key in rows and key not in names and metric["name"] == "admetos.sdk." + key, "unexpected instrument")
        names.add(key)
        kind, unit, labels = PROFILE[key]
        check(set(metric) == {"name", "unit", kind} and metric["unit"] == unit, "unit or kind")
        meta = dict(metric[kind])
        readings = meta.pop("dataPoints")
        wanted = {} if kind == "gauge" else {"aggregationTemporality": 2}
        if kind == "sum":
            wanted["isMonotonic"] = True
        check(encode(meta) == encode(wanted), "temporality")
        found = set()
        for item in readings:
            point = dict(item)
            end.add(point.pop("timeUnixNano"))
            if kind != "gauge":
                start.add(point.pop("startTimeUnixNano"))
            values = {a["key"]: a["value"]["stringValue"] for a in point.pop("attributes")}
            label_keys = ["admetos." + k for k in labels]
            check(len(values) == len(item["attributes"]) and set(values) == set(label_keys), "attribute keys")
            check(item["attributes"] == attributes(values.items()), "attribute encoding")
            key_values = tuple(values[k] for k in label_keys)
            check(key_values in rows[key] and key_values not in found, "unexpected series")
            found.add(key_values)
            reading = rows[key][key_values]
            if kind == "histogram":
                freq = Counter(bisect_left(BOUNDS, ms) for ms in reading)
                expected_point = dict(count=str(len(reading)), sum=sum(reading) / 1000,
                                      bucketCounts=[str(freq[k]) for k in range(17)],
                                      explicitBounds=[b / 1000 for b in BOUNDS])
                check(point == expected_point, "bins, units or count")
            else:
                check(point == dict(asInt=str(reading)), "integer point")
            points.append([key, key_values, point])
        check(found == set(rows[key]), "missing series")
    check(names == set(rows), "missing instrument")
    begin, = start
    finish, = end
    check(all(isinstance(t, str) and re.fullmatch("[1-9][0-9]{18}", t) for t in (begin, finish))
          and int(begin) < int(finish), "timestamps in nanoseconds")
    values = {"early": [3, 2, 2, 1, 0, 0, 7], "full": [327, 0, 0, 0, 97, 2, 426],
              "restart": [0, 0, 0, 0, 0, 0, 1]}[phase]
    fields = ("received", "outstanding", "reserved", "afterResponse", "attempts", "dropped", "series")
    check(encode(sample["stats"]) == encode(dict(zip(fields, values))) and values[-1] == len(points), "stats")
    return instance, int(begin), int(finish), dict(instruments=len(names), points=len(points),
        bytes=len(encode(data)), digest=sha256(encode(sorted(points))).hexdigest())


def interop(data):
    from google.protobuf.json_format import Parse
    from opentelemetry.proto.collector.metrics.v1.metrics_service_pb2 import ExportMetricsServiceRequest

    message = Parse(encode(data).decode(), ExportMetricsServiceRequest())
    binary = message.SerializeToString(deterministic=True)
    check(ExportMetricsServiceRequest.FromString(binary) == message, "OTLP binary round trip")
    resource, = message.resource_metrics
    scope, = resource.scope_metrics
    check(len(scope.metrics) == len(data["resourceMetrics"][0]["scopeMetrics"][0]["metrics"]), "protobuf metric count")
    return len(binary)


def inspect(report, protobuf):
    check(report["experiment"] == 1, "experiment")
    result = {"experiment": 1, "node": report["node"]}
    if protobuf:
        from importlib.metadata import version
        result["reader"] = {pkg: version(pkg) for pkg in ("opentelemetry-proto", "protobuf")}
    runs = {}
    for phase in ("early", "full", "restart"):
        uid, start, end, row = checked_sample(phase, report[phase])
        if protobuf:
            row["binaryBytes"] = interop(report[phase]["body"])
        result[phase] = row
        runs[phase] = (uid, start, end)
    check(runs["early"][:2] == runs["full"][:2] and runs["early"][2] < runs["full"][2], "time order")
    check(runs["restart"][0] != runs["full"][0], "restart identity")
    return result


def review():
    first = None
    for major in (22, 24):
        result = json.loads((BASE / f"metrics-otlp-node{major}.json").read_text())
        check(result["experiment"] == 1 and result["node"].startswith(f"v{major}."), "OTLP report")
        check(result["reader"] == {"opentelemetry-proto": "1.46.2", "protobuf": "7.37.1"}, "protobuf reader")
        for phase, instruments, points in (("early", 7, 7), ("full", 10, 426), ("restart", 1, 1)):
            report = result[phase]
            check(report["instruments"] == instruments and report["points"] == points, "OTLP point count")
            check(0 < report["binaryBytes"] < report["bytes"] < 256 * 1024, "OTLP payload")
            check(len(bytes.fromhex(report["digest"])) == 32, "OTLP digest")
            if first:
                check(report == first[phase], "OTLP runtime disagreement")
        first = result
    return dict(points=first["full"]["points"], bytes=first["full"]["bytes"], binaryBytes=first["full"]["binaryBytes"])


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("input", type=Path, nargs="?", help="raw output of sdk-metrics.mjs")
    parser.add_argument("--protobuf", action="store_true", help="also parse and binary round trip using opentelemetry-proto")
    args = parser.parse_args()
    if args.protobuf and not args.input:
        parser.error("--protobuf needs raw input")
    print(json.dumps(inspect(json.loads(args.input.read_text()), args.protobuf) if args.input else review(), indent=2))
