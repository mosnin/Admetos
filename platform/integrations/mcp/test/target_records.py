"""Construct only synthetic record-service reviews for local tests."""
from __future__ import annotations

import json
import os
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

import preflight
from target import inputs, review


def rehearsal(n: int = 12) -> dict:
    inputs.require(1 <= n <= 12, "test size")
    names = ["lab-" + chr(97+i) for i in range(n)]
    target = inputs.example(inputs.products(), names)
    target["origins"]["mcp"] += "/tools/mcp"
    target["links"]["billingClients"] = ["connections", "drive"]
    target["links"]["eventPublishers"] = ["billing", "cards", "connections", "drive", "messaging"]
    target["gateway"]["groupGrants"] = "private-reads"
    return target


def fixture(n: int = 12) -> dict:
    """Test pins only. There is no operator input or deployment capability."""
    target = rehearsal(n)
    with TemporaryDirectory() as d:
        root = Path(d).resolve()
        source = root / "reviews"
        review.prepare_records(inputs.pretty(target), source)
        return pins_for(target, "record", root, source, {r["app"]: False for r in inputs.record_workers(target)})


def pins_for(target: dict, kind: str, root: Path, source: Path, fixture_members: dict[str, bool]) -> dict:
    inputs.require(target["tier"] == "rehearsal" and kind in ("record", "owner"), "synthetic fixtures only")
    d = str(root)
    conf = inputs.SOURCE / "packages/conformance/workspace.mjs"

    def command(*args, runner=conf):
        result = subprocess.run(
            ["node", runner, *args], cwd=inputs.SOURCE, capture_output=True, check=True, timeout=60,
            env={"PATH": os.environ["PATH"], "HOME": d, "TMPDIR": d, "DO_NOT_TRACK": "1"},
        )
        return preflight.document(result.stdout.decode(), 512 * 1024)

    services = []
    stages = None
    if len(fixture_members) > inputs.LIST_APPS:
        stages = command(source, root, *fixture_members, runner=conf.parent / "test/stage-service-fixtures.mjs")
        inputs.require(len(stages) == len(fixture_members) and len({s["baseDigest"] for s in stages}) == 1,
                       "one synthetic base")
    for i, (app, publisher) in enumerate(fixture_members.items()):
        folder = source / "reviews" / app
        record = stages[i] if stages else command(
            "--stage-mcp", folder / "admetos.app.json", "--listing", folder / "tools-list.json",
            "--registry", source / "current.json", "--transport", "service", "--out", root / (app + ".json"),
        )
        inputs.require(record["app"] == app and record["approved"] is False, "synthetic release")
        services.append({"app": app, "firstParty": publisher, "proposalId": record["proposalId"]})
    version = inputs.LARGE_SERVICE_PINS if len(services) > inputs.LIST_APPS else inputs.SERVICE_PINS
    pins = {"format": version, "baseDigest": record["baseDigest"], "services": services}
    args = ["--compose-mcp", root / "pins.json", "--registry", source / "current.json", "--reviews", source / "reviews"]
    (root / "pins.json").write_bytes(inputs.pretty(pins))
    proposal = command(*args, "--out", root / "both.json")
    if version == inputs.LARGE_SERVICE_PINS:
        inputs.require("readList" not in proposal and len(proposal["readLists"]) == (len(services) + 11) // 12,
                       "separate bounded read lists")
    check = command(*args, "--check", root / "both.json", "--expect", proposal["proposalId"])
    inputs.require(check["reproduced"] is True and check["applied"] is False, "synthetic composition")
    target[kind + "Services"]["review"] = {"pins": pins, "proposalId": proposal["proposalId"]}
    return target


if __name__ == "__main__":
    inputs.require(len(sys.argv) == 1, "synthetic rehearsal only")
    print(json.dumps(fixture()))
