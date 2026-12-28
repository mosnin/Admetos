"""Compare installed Node and Python callers on one local disk. Synthetic data only."""

import hashlib
import json
import math
import os
import random
import re
import sqlite3
import struct
import subprocess
import sys
import tempfile
import time
from collections import Counter
from importlib.metadata import version
from pathlib import Path

from admetos_agent import (
    AdmetosError,
    Agent,
    Application,
    Hold,
    Journal,
    Source,
    __version__,
    canonical,
    compare,
    digest,
    expect,
    home,
)

HERE = Path(__file__).resolve()
if len(sys.argv) not in (2, 3) or sys.argv[2:] not in ([], ["--check"], ["--worker"]):
    raise SystemExit("Usage: sdk-python-cross.py <built Field Notes directory> [--check]")
NOTES = Path(sys.argv[1]).resolve()
GUIDE = HERE.parents[1] / "docs/sdk/v1"
if not GUIDE.exists():
    GUIDE = HERE.parents[1] / "architecture"
TEMPLATE = {
    "orgId": "org_⛰️",
    "agentId": "agt_012345678",
    "version": 0,
    "title": "Brutalist 🏠",
    "subject": "urn:admetos:field-notes:note:launch",
    "operation": "op",
}
OLD = {"app": "field-notes", "tool": "get", "since": "2026-12-27T00:00:00Z"}
LATEST = dict(OLD, since="2026-12-27T00:00:01.000Z")
HELD = {"id": "apr_" + "8" * 26, "expiresAt": "2026-12-27T00:01:00Z"}


def check(value, reason):
    if not value:
        raise AssertionError(reason)


def agent(row):
    return Agent(row["orgId"], "summit", row["agentId"])


def binding(row):
    # Deliberately vary object order between runtimes.
    args = {
        "version": row["version"],
        "requestId": row["operation"],
        "value": {"text": row["title"]},
        "urn": row["subject"],
    }
    return expect(
        agent(row), row["subject"], "save", args, operation=row["operation"], expected_version=row["version"]
    )


def worker(spec):
    if "ready" in spec:
        Path(spec["ready"]).touch()
        until = time.monotonic() + 30
        while not Path(spec["start"]).is_file():
            check(time.monotonic() < until, "barrier deadline")
            time.sleep(0.004)
    answers = []
    for task in spec["tasks"]:
        db = Journal(spec["db"], agent(task))
        operation = task["operation"]
        source = Source.parse(task["source"]) if "source" in task else None
        result = db.claim(binding(task), operation, source)
        if result.kind == "claimed":
            if task.get("stop") == "before":
                os._exit(74)
            with Path(spec["calls"]).open("a", encoding="utf-8") as f:
                f.write("python " + operation + "\n")
            if task.get("stop") == "after":
                os._exit(75)
            if "hold" in task:
                hold = Hold(task["hold"]["id"], task["hold"]["expiresAt"])
                db._finish(result.attempt, operation, Source.parse(task["label"]), hold)
        attempt = db.lookup(task["subject"], operation)
        check(attempt is not None, "missing claim")
        answers.append(
            {
                "kind": result.kind,
                "expected": attempt.expected.wire(),
                "untrusted": attempt.untrusted.wire() if attempt.untrusted else None,
                "approval": attempt.hold.id if attempt.hold else None,
                "continued": attempt.continued,
            }
        )
    return answers


def command(language):
    if language == "python":
        return [sys.executable, "-IB", str(HERE), str(NOTES), "--worker"]
    return ["node", "--disable-warning=ExperimentalWarning", str(HERE.with_suffix(".mjs")), str(NOTES)]


def run(lang, body, rc=0):
    result = subprocess.run(
        command(lang), input=json.dumps(body).encode(), capture_output=True, check=False, timeout=90
    )
    check(result.returncode == rc, (lang, result.returncode, result.stderr[:1600]))
    if not rc:
        return json.loads(result.stdout)


def vectors():
    reference = GUIDE / "interop.json"
    fixture = json.loads(reference.read_text(encoding="utf-8"))
    for item in fixture["json"]:
        check(
            canonical(item["value"]) == item["canonical"] and digest(item["value"]) == item["digest"],
            item["name"],
        )
    for item in fixture["placement"]:
        check(home(item["orgId"], item["subject"]) == item["home"], item)
    pairs = {"demo": [3642, 6899]}
    for app, numbers in pairs.items():
        homes = {home("org_example1", f"urn:admetos:{app}:profile:{n}") for n in numbers}
        check(len(homes) == 1, "retained collision")
    binary, h = [], hashlib.sha256()
    rng = random.Random(20261227)
    samples = [0, 1, 0x8000000000000000, 0x7FEFFFFFFFFFFFFF]
    for value in (1e-7, 1e-6, 0.1, 1, 1e20, 1e21, 1e22, 2**53 - 1):
        (bits,) = struct.unpack(">Q", struct.pack(">d", value))
        samples += [bits - 1, bits, bits + 1]
    while len(binary) < 65_536:
        hex_value = (samples.pop() if samples else rng.getrandbits(64)).to_bytes(8, "big")
        (number,) = struct.unpack(">d", hex_value)
        if math.isfinite(number):
            binary.append(hex_value.hex())
            h.update((canonical(number) + "\n").encode())
    rows = []
    for i in range(1024):
        text = ["east", "é", "e\u0301", "🏔️", "\u0000", "\u2028", '"\\', "\r\n"][i % 8]
        rows.append(
            TEMPLATE
            | {
                "title": text * 3 + str(i),
                "version": i**3,
                "operation": f"op.{1024 - i}",
                "subject": f"urn:admetos:field-notes:note:n{i}",
                "orgId": f'org_"\\山{i % 11}',
                "agentId": f"agt_{i:08d}",
            }
        )
    boundaries = []
    answers = []
    for a in (0, 1, 2, 39, 40, 41, 80):
        for k in (0, 1, 39, 40, 41):
            for n in (0, 1, 127, 128, 129):
                subject = f"urn:admetos:{'a' * a}:{'k' * k}:{'i' * n}"
                valid = 2 <= a <= 40 and 1 <= k <= 40 and 1 <= n <= 128
                boundaries.append({"subject": subject, "valid": valid})
                try:
                    coordinate = home("org_example1", subject)
                except AdmetosError:
                    check(not valid, subject)
                    answers.append(None)
                else:
                    check(valid, subject)
                    answers.append(coordinate)
    result = run("node", {"rows": rows, "binary64": binary, "boundaries": boundaries})
    check(len(answers) == 175 and answers == result["boundaries"], "record address boundaries")
    inventory = json.loads((GUIDE / "api.json").read_bytes())["packages"]
    javascript = {entry["version"] for entry in inventory.values()}
    check(len(inventory) == 3 and javascript == {result["version"]}, "JavaScript package versions differ")
    wheel = json.loads((GUIDE / "python-api.json").read_bytes())["version"]
    normalized = re.sub(r"-rc\.(\d+)$", r"rc\1", result["version"])
    check(
        normalized == wheel == __version__ == version("admetos-agent"),
        "installed package and API inventory versions differ",
    )
    check(result["hash"] == h.hexdigest(), "number spelling")
    application = Application(
        result["contract"], tools=["save", "get", "receipt"], expected_digest=result["digest"]
    )
    check([application.describe(k) for k in application.names] == result["catalog"], "catalog")
    for row, response in zip(rows, result["rows"], strict=True):
        e = binding(row)
        check(response["expected"] == e.wire(), "binding")
        check(home(row["orgId"], row["subject"]) == response["home"], "home")
        r = dict(e.wire(), receiptVersion=1, id="local-id", committedAt="2026-12-27T00:00:00Z")
        cases = [r, None, r | {"version": 0}, r | {"orgId": "other"}]
        check(
            [compare(e, case).kind for case in cases]
            == response["outcomes"]
            == ["match", "missing", "invalid", "mismatch"],
            "receipt comparison",
        )
    return {
        "contract": result["digest"],
        "descriptors": len(application.names),
        "homes": len(rows),
        "recordBoundaries": len(answers),
        "bindings": len(rows),
        "comparisons": len(rows) * 4,
        "binary64": len(binary),
        "digest": h.hexdigest(),
    }


def direct(root, first, other):
    path = root / (first + ".db")
    calls = root / (first + ".calls")
    if first == "python":
        Journal.create(path, agent(TEMPLATE))

    def invoke(language, tasks, code=0, db=path):
        return run(language, {"db": str(db), "calls": str(calls), "tasks": tasks}, code)

    initial = [TEMPLATE, TEMPLATE | {"operation": "held", "source": OLD, "label": LATEST, "hold": HELD}]
    saved = invoke(first, initial)
    check([x["kind"] for x in saved] == ["claimed"] * 2, "first claims")
    second = invoke(
        other,
        [
            *initial,
            TEMPLATE | {"title": "other"},
            TEMPLATE | {"version": 1},
            TEMPLATE | {"orgId": "different"},
            TEMPLATE | {"agentId": "agt_22222222"},
            TEMPLATE | {"subject": "urn:admetos:field-notes:note:other"},
        ],
    )
    check(
        [x["kind"] for x in second] == ["observe", "observe", "conflict", "conflict"] + ["claimed"] * 3,
        "slot",
    )
    check(second[:2] == [x | {"kind": "observe"} for x in saved], "held attempt")
    check(second[1]["approval"] == HELD["id"] and second[1]["untrusted"] == LATEST, "source")
    with sqlite3.connect(path) as db:
        for key, value in db.execute("SELECT k,v FROM admetos_sdk_v1"):
            doc = json.loads(value)
            if doc.get("approval"):
                check(doc["proposalLabel"] == OLD, "original source")
                db.execute(
                    "UPDATE admetos_sdk_v1 SET v=? WHERE k=?",
                    (canonical(doc | {"continuation": "claimed"}), key),
                )
    db.close()
    check(invoke(other, initial)[1]["continued"], "lost continuation")
    for label, code in (("before", 74), ("after", 75)):
        task = TEMPLATE | {"operation": "interrupt." + label}
        invoke(first, [task | {"stop": label}], code)
        check(invoke(other, [task])[0]["kind"] == "observe", "restart")
    counts = Counter(x.split(" ")[1] for x in calls.read_text().splitlines())
    check(counts == {"op": 4, "held": 1, "interrupt.after": 1}, "dispatch history")
    different = root / (first + ".separate.db")
    Journal.create(different, agent(TEMPLATE))
    check(invoke(other, [TEMPLATE], db=different)[0]["kind"] == "claimed", "separate log control")
    return {"first": first, "dispatches": counts, "separate_logs_allow_duplicate": True}


def race(root):
    path, calls = root / "race.db", root / "race.calls"
    Journal.create(path, agent(TEMPLATE))
    start = root / "start"
    tasks = [TEMPLATE | {"operation": f"race-{i}"} for i in range(48)]
    workers = []
    languages = ("node", "python", "node", "python")
    try:
        for i, lang in enumerate(languages):
            ready = root / f"{i}.ready"
            batch = tasks if i < 2 else tasks[::-1]
            inp = root / f"{i}.json"
            inp.write_text(
                json.dumps(
                    {
                        "db": str(path),
                        "calls": str(calls),
                        "tasks": batch,
                        "ready": str(ready),
                        "start": str(start),
                    }
                )
            )
            with inp.open("rb") as file:
                proc = subprocess.Popen(
                    command(lang), stdin=file, stdout=subprocess.PIPE, stderr=subprocess.PIPE
                )
            workers.append((ready, proc))
        deadline = time.monotonic() + 30
        while not all(ready.exists() for ready, _ in workers):
            check(time.monotonic() < deadline and all(p.poll() is None for _, p in workers), "barrier failed")
            time.sleep(0.005)
        start.touch()
        answers = Counter()
        for _, proc in workers:
            data, error = proc.communicate(timeout=45)
            check(proc.returncode == 0, error[:1600])
            answers.update(row["kind"] for row in json.loads(data))
    finally:
        for _, proc in workers:
            if proc.poll() is None:
                proc.kill()
                proc.communicate()
    events = Counter(x.split(" ")[1] for x in calls.read_text().splitlines())
    check(events == Counter(t["operation"] for t in tasks), "concurrent duplicate")
    check(answers == {"claimed": len(tasks), "observe": 3 * len(tasks)}, "claim reports")
    return {"hosts": len(workers), "outcomes": answers}


if __name__ == "__main__":
    if sys.argv[2:] == ["--worker"]:
        print(json.dumps(worker(json.load(sys.stdin))))
    else:
        with tempfile.TemporaryDirectory() as temp:
            folder = Path(temp)
            evidence = {
                "runVersion": 2,
                "package": __version__,
                "vectors": vectors(),
                "orders": [direct(folder, "node", "python"), direct(folder, "python", "node")],
                "race": race(folder),
            }
            if sys.argv[2:] == ["--check"]:
                saved = json.loads((GUIDE / "python-interop.json").read_bytes())
                check(saved == evidence, "mixed-runtime evidence changed")
            print(json.dumps(evidence, sort_keys=True, indent=2))
