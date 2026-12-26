"""Check the SDK's recovered receipt with an independent reader for this ASCII/integer fixture.

The general v1 codec is platform canonicalJson (UTF-16 key ordering and ECMAScript number spelling).
Do not apply Python's default JSON formatting to arbitrary application values.
"""
from copy import deepcopy
from hashlib import sha256
import json
from pathlib import Path

SOURCE = Path(__file__).resolve().parents[1] / "docs/sdk/v1/evidence/owners-linux-x64.json"


def digest(value):
    wire = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return "sha256:" + sha256(wire.encode("utf-8")).hexdigest()


def require(value, reason):
    if not value:
        raise ValueError(reason)


def verify(source):
    return verify_report(json.loads(source.read_text()))


def verify_report(report):
    sample = report["interrupted"]["witness"]
    receipt = sample["receipt"]
    fields = dict(
        protocol="admetos.record.request.v1",
        orgId="org_example1", subject="urn:admetos:demo:profile:1", tool="save",
        principal={"kind": "person", "id": "usr_0000000001"},
        argumentsHash=digest({"urn": "urn:admetos:demo:profile:1", "title": "title" * 24}),
        idempotencyKey="original", version=1, ifMatch=None,
    )
    require(receipt["receiptVersion"] == 1, "unsupported receipt")
    for field in ("orgId", "subject", "principal", "tool", "argumentsHash", "version"):
        require(receipt[field] == fields[field], field)
    require(sample["operation"] == fields["idempotencyKey"], "operation key")
    require(receipt["requestHash"] == digest(fields), "digest mismatch")
    for key, value in dict(idempotencyKey="other", version=2, subject=fields["subject"] + "2",
                           ifMatch='"admetos-v1-0"', orgId="org_other001").items():
        require(receipt["requestHash"] != digest({**fields, key: value}), key)
    other = deepcopy(fields)
    other["principal"]["kind"] = "agent"
    require(receipt["requestHash"] != digest(other), "principal type")
    return receipt["requestHash"]


if __name__ == "__main__":
    print("Verified record request", verify(SOURCE))
