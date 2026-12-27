"""Independent check for the finite profile import. These samples have ASCII names and integer versions."""
from hashlib import sha256
import json
from pathlib import Path
import sqlite3
import sys

ORG = "org_example1"
APP = "demo"


def require(ok, description):
    if not ok:
        raise AssertionError(description)


def encode(obj):
    return json.dumps(obj, separators=(",", ":"), ensure_ascii=False, allow_nan=False, sort_keys=True).encode("utf-8")


def digest(data):
    return "sha256:" + sha256(data).hexdigest()


def from_source(path, plan):
    rows = json.loads((path / "source.json").read_bytes())
    installation_key = ["admetos",1,"installation",APP,ORG]
    installed, = [json.loads(r["v"]) for r in rows if json.loads(r["k"]) == installation_key]
    current = installed["grant"]["installationId"]
    data = {}
    for row in rows:
        key = json.loads(row["k"])
        if key[:4] != ["admetos",1,"record",ORG] or key[5] != current:
            continue
        subject = key[4]
        value = json.loads(row["v"])
        require(subject.startswith("urn:admetos:demo:profile:") and subject not in data, "exact profile")
        require(set(value) == {"schemaVersion", "version", "value"} and value["schemaVersion"] == 1, "schema")
        require(set(value["value"]) == {"title"}, "closed fields")
        data[subject] = {k: value[k] for k in ("value","version")}
    require(len(data) == 104, "104 profiles")
    header = dict(archiveVersion=1, orgId=ORG, appId=APP, snapshotId="population-104",
                  kinds=[{"kind":"profile", "is":"document", "schemaVersion":1, "live":104, "deleted":0}])
    records = []
    for i, (subject,value) in enumerate(sorted(data.items())):
        require(value == {"version": 1, "value": {"title": "Profile "+str(i)}}, "original application value")
        records.append(encode(dict(subject=subject, **value))+b"\n")
    lines = b"".join(records)
    file = encode(header)+b"\n"+lines
    expected = dict(inventory=header, bytes=len(file), digest=digest(file), recordsDigest=digest(lines))
    require(expected == plan["archive"] and (path/"one.jsonl").read_bytes() == (path/"eight.jsonl").read_bytes() == file,
            "different canonical records")
    return file, data, current


def inspect(path, plan, data, old):
    with sqlite3.connect((path/"destination.db").resolve().as_uri()+"?mode=ro", uri=True) as db:
        require(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "integrity")
        rows = list(db.execute("SELECT k,v,queue,at FROM admetos_sdk_v1"))
    require(len(rows) == 107 and all(q is None and t is None for _,_,q,t in rows), "sealed record count")
    found = {tuple(json.loads(k)[2:]): json.loads(v) for k,v,_,_ in rows}
    require(found.pop(("physical-owner",)) == plan["owner"], "physical identity")
    target = plan["installation"]
    org = target["orgId"]
    grant_row = found.pop(("installation",APP,org))
    grant = grant_row["grant"]
    require(old != grant["installationId"] and org != ORG and grant["revision"] == 1, "different lifetime")
    require(grant_row == dict(accountsId=target["accountsId"], grant=grant, scopes=target["scopes"],
                              status="active",validFrom=0), "active destination")
    binding = {"protocol":"admetos.record.import.v1", **plan, "grant":grant}
    witness = found.pop(("record-import",APP,org))
    require(witness == dict(importVersion=1,digest=digest(encode(binding))), "private witness")
    for subject, value in data.items():
        require(found.pop(("record",org,subject,grant["installationId"])) == dict(schemaVersion=1, **value),
                "restored content")
    require(not found, "unexpected destination row")
    print(json.dumps(dict(rows=len(rows), profiles=len(data), importedAccess=0, importedOperations=0, events=0)))


if __name__ == "__main__":
    directory = Path(sys.argv[1])
    approved = json.loads((directory/"plan.json").read_bytes())
    file, values, previous = from_source(directory, approved)
    if sys.argv[2] == "encode":
        with (directory/"independent.jsonl").open("xb") as f:
            f.write(file)
    elif sys.argv[2] == "check":
        inspect(directory, approved, values, previous)
    else:
        raise SystemExit("Use sdk-range-archive.py <private fixture directory> encode|check")
