"""A private service supplied by an independent operator. No executable inputs."""
from __future__ import annotations

import hashlib
import json
import re
from uuid import UUID

FILE = "owner-binding.json"
DEPLOYMENT = "admetos.mcp-owner-deployment/v1"
FORMAT = "admetos.mcp-owner-artifact/v1"
CONTROLS = ("privateService", "access", "redemption", "recovery")
STORAGE = ("authority", "redemptions")
LIMITS = {
    "admetos.app.json": 1024 * 1024,
    "tools-list.json": 1024 * 1024,
    "service.json": 16 * 1024,
    "worker.mjs": 16 * 1024 * 1024,
    "inventory.cdx.json": 16 * 1024 * 1024,
}


def check(value: object) -> None:
    if not value:
        raise ValueError("Invalid independent service descriptor")


def fingerprint(value: object) -> bool:
    return (isinstance(value, str) and re.fullmatch(r"sha256:[0-9a-f]{64}", value) is not None
            and len(set(value[7:])) > 1)


def d1(ident: str) -> str:
    """Stable identity for the same resource, even across release accounts."""
    return "sha256:" + hashlib.sha256(("d1:" + ident).encode()).hexdigest()


def identify(fields: dict) -> str:
    # All property names and values in this record are ASCII. Counts are
    # bounded integers. Hash file bytes directly, including whitespace.
    data = json.dumps(fields, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return "sha256:" + hashlib.sha256(data.encode()).hexdigest()


def verify(record: dict, *, app: str, account: str, gateway: str, issuer: str, url: str, expected: str) -> dict:
    """Verify a descriptor against independently selected deployment pins.

    Returns public binding identity only. Verifying the underlying five files
    and their evidence is a separate step in the compiler and owner review.
    """
    check(isinstance(record, dict) and record.keys() == {"artifactId", "format", "deployment", "files"})
    check(record["format"] == FORMAT and fingerprint(expected) and
          record["artifactId"] == expected == identify({k: v for k, v in record.items() if k != "artifactId"}))
    files, owner = record["files"], record["deployment"]
    check(isinstance(files, dict) and files.keys() == LIMITS.keys())
    for key, value in files.items():
        check(isinstance(value, dict) and value.keys() == {"id", "bytes"} and fingerprint(value["id"])
              and type(value["bytes"]) is int and 0 < value["bytes"] <= LIMITS[key])
    check(isinstance(owner, dict) and owner.keys() == {
        "format", "app", "name", "accountId", "issuer", "url", "versionId", "workersDev", "previewUrls",
        "routes", "storage", "evidence",
    })
    check(owner["format"] == DEPLOYMENT and owner["app"] == app and owner["accountId"] == account
          and owner["name"] == gateway + "-" + app and owner["issuer"] == issuer and owner["url"] == url
          and owner["workersDev"] is False and owner["previewUrls"] is False and owner["routes"] == [])
    version = UUID(owner["versionId"])
    check(version.int != 0 and str(version) == owner["versionId"])
    storage, reviews = owner["storage"], owner["evidence"]
    check(isinstance(storage, dict) and storage.keys() == set(STORAGE) and all(map(fingerprint, storage.values())))
    check(isinstance(reviews, dict) and reviews.keys() == set(CONTROLS) and all(map(fingerprint, reviews.values())))
    evidence = [*reviews.values(), *(v["id"] for v in files.values())]
    check(len(set(evidence)) == len(evidence) and not set(evidence).intersection(storage.values()))
    return owner
