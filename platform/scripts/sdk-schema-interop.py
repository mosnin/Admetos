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


def transfer_vectors(cases):
    """Reconstruct the prefix split, content, references and release in these private fixtures."""
    from base64 import urlsafe_b64encode

    def compact(value):
        return json.dumps(value,ensure_ascii=False,separators=(",",":"),sort_keys=True).encode()

    def reference(row):
        h = sha256(b"admetos.writer-row/1\n"+compact(row)).digest()
        return urlsafe_b64encode(h).rstrip(b"=").decode()

    def image(rows):
        h = sha256(b"admetos.writer-transfer/1\n")
        count = 0
        for row in rows:
            count += sum(len((s or "").encode()) for s in row[:3])
            h.update(compact(row)+b"\n")
        return dict(rows=len(rows),bytes=count,sha256=h.hexdigest())

    def plan_valid(plan):
        p = plan["parent"]
        require("cut" not in plan and p["ownerVersion"] == 1,"extend prefix transfer fixtures")
        used = {p["treeId"],p["ownerId"]}
        return plan["left"]!=plan["right"] and not used.intersection({plan["left"],plan["right"]})

    def possible(rows, amount):
        return (rows==0 and amount==0) or (0<rows<=amount)

    def stopped(v):
        left,right,total,shared = v["left"],v["right"],v["bytes"],v["sharedBytes"]
        counts = v["counts"]
        return (plan_valid(v["plan"]) and total<=v["plan"]["maxBytes"]
                and possible(counts["shared"],shared)
                and all(possible(item["rows"]-counts["shared"],item["bytes"]-shared) for item in (left,right))
                and (counts["shared"]!=counts["parent"] or left==right)
                and total+shared==left["bytes"]+right["bytes"]
                and counts["parent"]+counts["shared"]==left["rows"]+right["rows"]
                and counts["left"]==left["rows"] and counts["right"]==right["rows"])

    def packet(v):
        if "window" not in v:
            return True
        w = v["window"]
        lo,hi = w["after"],w["through"]
        limit = w.get("limit",32)
        valid = ((hi is None or lo.encode()<hi.encode()) and
                 w["shared"]<=w["image"]["rows"]<=w["scanned"]<=limit and
                 possible(w["scanned"]-w["image"]["rows"],w["sourceBytes"]-w["image"]["bytes"]))
        if "rows" not in v:
            return valid
        previous=-1
        known=[]
        for row in v["rows"]:
            if isinstance(row,int):
                valid &= previous < row < limit
                previous=row
            else:
                valid &= (row[2] is None)==(row[3] is None)
                valid &= lo.encode()<row[0].encode() and (hi is None or row[0].encode()<=hi.encode())
                lo=row[0]
                known.append(row)
        return (valid and w["image"]["rows"]==len(v["rows"]) and
                possible(len(v["rows"])-len(known),w["image"]["bytes"]-image(known)["bytes"]))

    def reply(v):
        if v["kind"]=="basis":
            return len(set(v["references"]))==len(v["references"])
        if "cursor" in v:
            c = v["cursor"]
            return (c["shared"]<=c["rows"]<=c["scanned"] and possible(c["rows"],c["bytes"]) and
                    possible(c["scanned"]-c["rows"],c["sourceBytes"]-c["bytes"]))
        return True

    def status(v):
        if v["state"]!="committed":
            return v["state"]!="stopped" or stopped(v["transfer"])
        d,t = v["decision"],v["transfer"]
        p = t["plan"]
        for i,side in enumerate(("left","right")):
            expected = dict(p["parent"],prefix=p["parent"]["prefix"]+str(i),ownerId=p[side])
            if d[side]!=expected:
                return False
        return stopped(t) and d["parent"]==p["parent"] and d["review"]==p["review"] and d["counts"]==t["counts"]

    selected = [x for x in cases if x["schema"].startswith("writer-transfer-")]
    checks=dict(plan=plan_valid,stop=stopped,request=packet,reply=reply,state=status)
    for entry in selected:
        if entry["structural"]:
            family = entry["schema"].split(".")[0].split("-")[-1]
            require(checks[family](entry["value"])==entry["runtime"],entry["name"])
    data = {e["name"]:e["value"] for e in selected if e["runtime"]}
    parent = data["exact stopped transfer"]
    require(parent["plan"]==data["two independent transfer slots"],"exact transfer plan")
    session = sha256(b"admetos.writer-session/1\n"+compact(parent)).hexdigest()
    for item in data.values():
        if "session" in item:
            require(item["session"]==session and item["slot"]==parent["plan"]["left"],"bound session")
    full,patch = data["replace complete writer window"],data["reuse one erasure schedule"]
    rows = full["rows"]
    old = [[rows[0][0],"old",None,None],rows[1]]
    require(data["prior writer fingerprints"]["references"]==list(map(reference,old)),"local reference order")
    after = [old[x] if isinstance(x,int) else x for x in patch["rows"]]
    require(rows==after and full["window"]==patch["window"],"independent patch")
    require(image(after)==patch["window"]["image"]==parent["left"]==parent["right"],"ordered row digest")
    require(data["writer transfer committed"]["transfer"]==parent
            and data["different well-formed transfer attempt"]["transfer"]!=parent,"attempt equality")


def meter_vectors(data, validators):
    """Recompute request bindings and check independent facts about a receipt.

    These examples have ASCII property names and integer amounts. Use the
    canonical serializer in a production client. JSON Schema alone cannot
    check conservation or compare two different envelopes.
    """
    def balanced(hold):
        held = hold["amountMicros"]
        captured, remaining = hold["capturedMicros"], hold["remainingMicros"]
        if captured > held:
            return False
        if hold["state"] == "open":
            return captured + remaining == held and remaining > 0
        if remaining != 0:
            return False
        return captured > 0 if hold["state"] == "captured" else held > captured

    def compatible(op, actor, result):
        hold, entry = result.get("hold"), result.get("entry")
        kind = op["kind"]
        state = result["state"]
        if hold and (not balanced(hold) or hold["agentId"] != actor):
            return False
        if kind == "release":
            return state == "current" and hold["id"] == op["holdId"]
        if state in ("conflict", "unseen"):
            return True
        if state != "recorded" or result["kind"] != kind:
            return False
        cost = op["micros"] if "micros" in op else 1000 * op["credits"]
        if kind == "hold":
            return cost == hold["amountMicros"] and hold["meter"] == op.get("meter")
        if (entry["agentId"], entry["micros"], entry["quantity"]) != (actor, cost, op.get("quantity")):
            return False
        if kind == "usage":
            return entry["holdId"] is None and entry["meter"] == op["meter"]
        return (entry["holdId"] == op["holdId"] == hold["id"] and cost <= hold["capturedMicros"] and
                entry["meter"] == op.get("meter", hold["meter"]) and
                (not op["final"] or hold["state"] == "captured"))

    refusals = {
        "usage": {402: {"insufficient_funds"}, 403: {"budget_exceeded","over_per_action_cap"},
                  409: {"idempotency_conflict"}},
        "capture": {409: {"idempotency_conflict","hold_not_open","hold_expired","over_hold"}},
        "release": {409: {"hold_not_open"}},
    }
    refusals["hold"] = refusals["usage"]
    accepted = set()
    for row in data["contracts"]:
        if not row["schema"].startswith("meter-reply.") or not row["structural"]:
            continue
        hold = row["value"]["observation"].get("hold")
        require((hold is None or balanced(hold)) == row["runtime"], row["name"])
    require(len(data["meter"]) == 17, "meter pairs")
    for row in data["meter"]:
        req, res = row["request"], row["response"]
        validators["meter-request.v1.schema.json"].validate(req)
        envelope = "meter-refusal" if "error" in res else "meter-reply"
        validators[envelope+".v1.schema.json"].validate(res)
        op = dict(req["action"])
        kind = op["kind"]
        if kind == "hold":
            op.setdefault("ttlSeconds", 900)
        if kind == "capture":
            op.setdefault("final", False)
        msg = ["admetos.meter.v1", dict(req, action=op)]
        wire = json.dumps(msg, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode()
        bound = "sha256:" + sha256(wire).hexdigest() == res["binding"]
        valid = (res["error"] in refusals[kind].get(row["status"], set()) if "error" in res else
                 compatible(op, req["agentId"], res["observation"]))
        require((bound and valid) == row["matches"], row["name"])
        if bound and valid:
            accepted.add(row["name"])
    require(len(accepted) == 6, "successful meter pairs")
    print("Verified 17 application meter bindings and decision pairs.")


def qualified_vectors(cases):
    """Recover the exact ordinary tool request and check the rollout barrier without importing the SDK."""
    selected = [r for r in cases if r["schema"] == "qualified-call.v1.schema.json"]
    require(len(selected) == 25 and len({r["name"] for r in selected}) == 25, "qualified fixtures")
    accepted = {r["name"]: r["value"] for r in selected if r["runtime"]}
    require(len(accepted) == 5, "qualified targets")
    for name, value in accepted.items():
        target = value["name"]
        require("/" in target.partition("_")[0], "must not address a previous app")
        version, product = target.split("/", 1)
        app, local = product.split("_", 1)
        require(version == "v1" and 2 <= len(app) <= 40 and app != "admetos" and 1 <= len(local) <= 128, name)
        packet = value["arguments"]
        require(isinstance(packet["input"], dict) and set(packet) - {"input"}, name)
        require(set(packet) <= {"input", "idempotencyKey", "untrusted"}, name)
        if app == "warehouse":
            require(local == "shipments.inspect" and packet["input"] == {"shipment": "example", "checks": ["Ångström", "雪"]}, name)
    first = accepted["qualified key"]["arguments"]
    second = accepted["qualified source"]["arguments"]
    merged = accepted["qualified claim and both controls"]
    require(first["idempotencyKey"] == "lookup-17" and second["untrusted"]["tool"] == "mail.read", "qualified options")
    require(merged["arguments"] == {**first, **second} and merged["mandate"] == "mnd_" + "a" * 26, "combined controls")


def approval_vectors(cases):
    """Independently constrain the metadata exposed in each approval read state."""
    selected = [r for r in cases if r["schema"] == "approval-observation.v1.schema.json"]
    require(len(selected) == len({r["name"] for r in selected}) == 40, "observation fixtures")
    states = {"running", "interrupted", "denied", "expired", "policy_denied", "policy_changed",
              "app_unavailable", "ended", "mismatch", "unknown", "unavailable"}
    votes, completed = {"pending", "approved"}, {"executed", "failed"}
    accepted = [r["value"] for r in selected if r["runtime"]]
    require(len(accepted) == 15 and {x["status"] for x in accepted} == states | votes | completed, "observation states")
    common = {"observationVersion", "id", "tool", "argumentsHash", "traceId", "expiresAt", "status"}
    for x in accepted:
        fields = set(x) - common
        if x["status"] in votes:
            require(fields == {"approvals"} and set(x["approvals"]) == {"given", "needed"}, "vote counts")
            for rule in x["approvals"]["needed"]:
                require(set(rule) <= {"count", "approvers", "role"}, "approval roles")
        elif x["status"] in completed:
            require(fields == {"resultHash", "resultKept"}, "completion receipt")
        else:
            require(not fields, "status without data")
        require(x["argumentsHash"] == "sha256:" + sha256(b'{"order":"sample"}').hexdigest(), "input digest")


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
    require(len(runtime) == 111, "missing semantic controls")
    meter_vectors(data, validators)
    transfer_vectors(data["contracts"])
    qualified_vectors(data["contracts"])
    approval_vectors(data["contracts"])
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
