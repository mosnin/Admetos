"""Optional independent JSON Schema 2020-12 replay. Install jsonschema==4.26.0 in a test environment."""
from hashlib import sha256
import json
from pathlib import Path
from urllib.parse import urlsplit
import runpy
import sys

from jsonschema import Draft202012Validator

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
FIXTURES = ROOT / "docs/sdk/v1/interop.json"
if not FIXTURES.is_file():
    FIXTURES = ROOT / "architecture/interop.json"
HOME = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]


def require(condition, label):
    if not condition:
        raise ValueError(label)


def verify(path=FIXTURES, schemas=ROOT / "schemas"):
    data = json.loads(path.read_text(encoding="utf-8"))
    require(data["fixtureVersion"] == 1, "fixture version")
    validators = {}
    covered, rejected, runtime = set(), set(), []
    for p in sorted(schemas.glob("*.schema.json")):
        schema = json.loads(p.read_text())
        Draft202012Validator.check_schema(schema)
        validators[p.name] = Draft202012Validator(schema, format_checker=Draft202012Validator.FORMAT_CHECKER)
    for row in data["contracts"]:
        name = row["schema"]
        valid = validators[name].is_valid(row["value"])
        require(valid == row["structural"], row["name"])
        if row["runtime"]:
            require(valid, "runtime accepts outside declared schema")
            covered.add(name)
        elif valid:
            runtime.append(row["name"])
        else:
            rejected.add(name)
    require(covered == rejected == validators.keys(), "missing accept or reject case")
    require(len(runtime) == 89, "missing semantic controls")
    for row in data["contracts"]:
        if not row["schema"].startswith("webhook-") or not row["structural"]:
            continue
        # Verify the HTTPS name, authority, port and explicit path covered by
        # these fixtures. Use a full WHATWG URL implementation in a client.
        item = row["value"]
        binding = item.get("binding", item)
        uri = urlsplit(binding["endpoint"])
        host = uri.hostname or ""
        authority = ("[" + host + "]" if ":" in host else host)
        if uri.port is not None and uri.port != 443:
            authority += ":" + str(uri.port)
        valid = bool(uri.scheme == "https" and host and uri.netloc == authority and uri.path.startswith("/")
                     and not uri.query and not uri.fragment and uri.geturl() == binding["endpoint"])
        if item.get("state") == "prepared":
            valid &= item["expiresAt"] == binding["createdAt"] + 900_000
        if "secret" in item:
            require(item["secret"] == "whsec_"+"0"*64, "only inert webhook example keys")
        require(valid == row["runtime"], row["name"])
    for row in data["contracts"]:
        if not row["structural"]:
            continue
        batch = row["value"]
        if row["schema"] == "principal-batch.v1.schema.json":
            questions = batch["questions"]
            valid = len({q["nonce"] for q in questions}) == len(questions)
            valid &= all(q["issuedAt"] < q["expiresAt"] and q["appId"] == batch["appId"] and
                         q["orgId"] == batch["orgId"] for q in questions)
        elif row["schema"] == "principal-batch-result.v1.schema.json":
            issued = [a for a in batch["answers"] if a is not None]
            valid = len({a["queryHash"] for a in issued}) == len(issued)
            valid &= all(0 < a["validUntil"] - a["checkedAt"] <= 5000 for a in issued)
        else:
            continue
        require(valid == row["runtime"], row["name"])
    # This finite set uses prefix filters and inline JSON with small integers.
    # The common schema cannot compare a payload with its returned position.
    for row in data["contracts"]:
        if row["schema"] != "consumer-batch.v1.schema.json" or not row["structural"]:
            continue
        batch = row["value"]
        binding, lag = batch["binding"], batch["lag"]
        allowed = lag["inFlight"] + lag["delayed"] <= 1000
        allowed &= sum(bool(batch[k]) for k in ("events", "contended", "full")) <= 1
        seen, subjects, last = set(), set(), 0
        for lease in batch["events"]:
            event = lease["event"]
            seq = int(lease["id"].split(".")[0])
            typ = event["type"]
            require(binding["filter"].endswith(".*"), "unsupported filter in batch sample")
            allowed &= (seq > last and event["id"] not in seen and lease["attempt"] <= binding["maxAttempts"]
                        and event["orgid"] == binding["orgId"] and typ.startswith(binding["filter"][:-1])
                        and event["source"].split("/")[2] == typ.split(".")[2]
                        and (not typ.startswith("com.admetos.drive.memory.") or binding["appId"] == "stored"))
            if "subject" in event:
                allowed &= event["subject"] not in subjects
                subjects.add(event["subject"])
            seen.add(event["id"])
            last = seq
        require(allowed == row["runtime"], row["name"])
    for row in data["contracts"]:
        if row["schema"] != "record-view.v1.schema.json" or not row["structural"]:
            continue
        view = row["value"]
        edges = [(link["rel"], link["urn"]) for link in view["links"]]
        aud = view.get("audience", {})
        card = view.get("object", {})
        ordered = all(xs == sorted(set(xs)) for xs in aud.values())
        claim = card.get("is") != "claim" or (card["state"] == "graded") == ("outcome" in card)
        require((len(edges) == len(set(edges)) and ordered and claim) == row["runtime"], row["name"])
    runpy.run_path(str(HERE / "sdk-intervals.py"))["verify"](data["contracts"])
    by_name = {row["name"]: row["value"] for row in data["contracts"]}
    # Archive samples use scalar strings, ASCII property names and small integer versions.
    def line(value):
        return (json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False) + "\n").encode("utf-8")

    for case in data["contracts"]:
        if not case["structural"]:
            continue
        v, name = case["value"], case["schema"]
        if name == "record-inventory.v1.schema.json":
            kinds = [k["kind"] for k in v["kinds"]]
            total = sum(k["live"] + k["deleted"] for k in v["kinds"])
            valid = kinds == sorted(set(kinds)) and total < 2**53 and all(ord(c) >= 32 and ord(c) != 127 for c in v["orgId"])
        elif name == "archived-record.v1.schema.json":
            valid = len(v["subject"].split(":")[2]) <= 40 and (v["value"] is not None or v["version"] > 1)
        elif name == "record-archive.v1.schema.json":
            inventory = v["inventory"]
            count = sum(k["live"] + k["deleted"] for k in inventory["kinds"])
            available = v["bytes"] - len(line(inventory))
            valid = available >= count if count else available == 0
        else:
            continue
        require(valid == case["runtime"], case["name"])
    archive = by_name["reviewed record file"]
    rows = line(by_name["current note"]) + line(by_name["deleted note"])
    complete = line(by_name["closed workspace snapshot"]) + rows
    require(archive["inventory"] == by_name["closed workspace snapshot"] and len(complete) == archive["bytes"]
            and archive["digest"] == "sha256:" + sha256(complete).hexdigest()
            and archive["recordsDigest"] == "sha256:" + sha256(rows).hexdigest(), "archive framing")
    window = {"protocol": "admetos.workload.window.v1", "window": by_name["joint demand interval"]}
    # This case is ASCII with only integer quantities and an already sorted layout.
    canonical = json.dumps(window, sort_keys=True, separators=(",", ":")).encode("utf-8")
    require("sha256:" + sha256(canonical).hexdigest() == by_name["two complete demand columns"]["windowHash"],
            "workload window binding")
    fleet = next(row for row in data["json"] if row["name"] == "fleet binding")
    public = {"protocol": "admetos.fleet.window.v1", "window": by_name["rolling budget"]}
    encoded = json.dumps(public, sort_keys=True, separators=(",", ":")).encode("utf-8")
    require(public == fleet["value"] and "sha256:" + sha256(encoded).hexdigest() == fleet["digest"], "fleet binding")
    page = next(row["value"] for row in data["json"] if row["name"] == "catalog page")
    observation = by_name["same page of two descriptions"]
    encoded = json.dumps(page, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    require(page["protocol"] == "admetos.mcp.catalog.v1" and observation["appId"] == page["appId"] and
            [tool["name"] for tool in page["tools"]] == sorted(set(observation["names"])) == observation["names"] and
            observation["digest"] == "sha256:" + sha256(encoded).hexdigest(), "catalog page binding")
    pending = by_name["status of an exact pending operation"]
    held = next(row["value"] for row in data["json"] if row["name"] == "held record binding")
    encoded = json.dumps(held, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    require(held["protocol"] == "admetos.record.hold.v1" and
            all(held[k] == pending[k] for k in ("id", "expiresAt")) and
            all(held[k] == by_name["committed record after restart"][k]
                for k in ("orgId", "subject", "principal", "tool", "argumentsHash")) and
            pending["binding"] == "sha256:" + sha256(encoded).hexdigest(), "held record binding")
    position = next(row["value"] for row in data["json"] if row["name"] == "prepared position")
    encoded = json.dumps(position, sort_keys=True, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    require(position["protocol"] == "admetos.record.position.v1" and
            by_name["prepared record position"] == "adm.r1." + position["nonce"] + "." + sha256(encoded).hexdigest(),
            "prepared position binding")
    for row in data["json"]:
        # Check the exchanged bytes directly. Python and JavaScript spell some numbers differently.
        wire = row["canonical"]
        require(json.loads(wire) == row["value"], row["name"])
        require("sha256:" + sha256(wire.encode("utf-8")).hexdigest() == row["digest"], row["name"])
        require(wire == wire.strip(), "padding")
    for row in data["placement"]:
        h = HOME(row["orgId"], row["subject"])
        require((h, f"v1/{h:06x}", f"{h:024b}"[:12]) == (row["home"], row["name"], row["cell"]), "placement")
    print(f"{len(validators)} schemas and {len(data['contracts'])} cases checked. {len(runtime)} need semantic validation.")
    print(f"Verified {len(data['json'])} canonical byte strings and {len(data['placement'])} home addresses.")


if __name__ == "__main__":
    if len(sys.argv) == 1:
        verify()
    elif len(sys.argv) == 2:
        kit = Path(sys.argv[1])
        verify(kit / "architecture/interop.json", kit / "schemas")
    else:
        raise SystemExit("usage: sdk-schema-interop.py [unpacked kit directory]")
