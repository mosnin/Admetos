"""Closed public inputs for compiling a target from a trusted workspace."""
from __future__ import annotations

import hashlib
import json
import os
import re
import stat
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID

import preflight
from target import owner_contract

SOURCE = preflight.SOURCE
FORMAT = "admetos.mcp-target/v1"
FILE_LIMIT = 64 * 1024
EXAMPLE_ACCOUNT = "0" * 32
EXAMPLE_NAMESPACE = "admetos-rehearsal"
SYNTHETIC = "00000000-0000-4000-8000-"
ADAPTERS = {"accounts", "mcp", "events", "web", "edge"}
MANIFEST_NAMES = {"web": "admetos-app.json", "research": "admetos-app.json", "candor": "admetos-app.json"}
ID = r"[A-Za-z0-9][A-Za-z0-9_-]{7,127}"
ACCOUNT = r"[a-f0-9]{32}"
NAMESPACE = r"[a-z][a-z0-9]{1,15}(?:-[a-z0-9]{1,15})*"
DATABASE = r"[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}"
RECORDS = "admetos.mcp-record-workers/v1"
OWNERS = "admetos.mcp-owner-workers/v1"
LARGE_OWNERS = "admetos.mcp-owner-workers/v2"
SERVICE_PINS = "admetos.mcp-service-pins/v1"
LARGE_SERVICE_PINS = "admetos.mcp-service-pins/v2"
LIST_APPS = 12
SERVICE_APPS = 64
APP = r"[a-z][a-z0-9-]{0,38}[a-z0-9]"
FINGERPRINT = r"sha256:[0-9a-f]{64}"
# Off unless explicitly selected. These existing Worker ports can trigger
# real work (billing, approval prompts, pending events) with live credentials.
LINKS = {
    "eventPublishers": ("EVENTS_URL", ["billing", "cards", "connections", "drive", "messaging"]),
    "billingClients": ("BILLING_URL", ["connections", "drive"]),
}
CHOICES = {
    "searchView": ["supported", "compatible", "off", "chatgpt"],
    "metadataCache": ["credential", "token", "off"],
    "batchDiscovery": ["on", "off", "private-reads"],
    "groupGrants": ["separate", "private-reads"],
    "ticketTools": ["standard", "guarded"],
    "directoryEncoding": ["json", "compact"],
    "keyRecheck": ["compare", "read"],
    "publicRecheck": ["compare", "read"],
}


class Invalid(ValueError):
    """Only stable, trusted field labels may appear in diagnostics."""


def require(condition: object, label: str) -> None:
    if not condition:
        raise Invalid(label)


def canonical(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False).encode()


def pretty(value: object) -> bytes:
    return (json.dumps(value, sort_keys=True, ensure_ascii=False, indent=2, allow_nan=False) + "\n").encode()


def digest(content: bytes) -> str:
    return "sha256:" + hashlib.sha256(content).hexdigest()


def read_local(path: Path, limit: int) -> bytes:
    # Reject a path through a link, path alias or special file. Use a
    # private directory under the operator's control for the entire run.
    require(path.absolute() == path.resolve(strict=True), "file path")
    before = path.lstat()
    require(stat.S_ISREG(before.st_mode) and before.st_nlink == 1 and 0 < before.st_size <= limit, "file type or size")
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
    with os.fdopen(os.open(path, flags), "rb") as stream:
        current = os.fstat(stream.fileno())
        require(os.path.samestat(before, current) and current.st_nlink == 1, "file identity")
        data = stream.read(limit + 1)
        require(len(data) == before.st_size and stream.read(1) == b"", "file size")
        return data


def unique(values: list) -> bool:
    return len(values) == len(set(values))


def shape(value: object, fields, label: str) -> None:
    require(isinstance(value, dict) and value.keys() == set(fields), label)


def products() -> list[str]:
    rows = preflight.definitions(SOURCE)
    # Public egress and non-local owners have independent evidence. This
    # compiler must never turn an external route into a local binding.
    require(rows and all(item["transport"] == "service" for item in rows.values()), "local product set")
    require(not ADAPTERS.intersection(rows), "service identity")
    return sorted(rows)


def origins(apps: list[str]) -> list[str]:
    return sorted(set(apps) | {"accounts", "events", "policy", "web", "mcp"})


def databases(apps: list[str]) -> list[str]:
    return sorted((set(apps) | ADAPTERS) & preflight.LOCAL_STORAGE)


def example(apps: list[str], records: list[str] | None = None, owners: list[str] | None = None) -> dict:
    target = {
        "format": FORMAT, "tier": "rehearsal", "accountId": EXAMPLE_ACCOUNT, "namespace": EXAMPLE_NAMESPACE,
        "clientIds": {"mcp": "rehearsal_gateway", "web": "rehearsal_web"},
        "databaseIds": {app: SYNTHETIC + f"{i:012d}" for i, app in enumerate(databases(apps), 1)},
        "origins": {k: "https://" + k + ".admetos.invalid" for k in origins(apps)},
        "gateway": {**{k: v[0] for k, v in CHOICES.items()}, "browserOrigins": []},
        "links": {k: [] for k in LINKS},
        "suspended": [],
    }
    if records is not None:
        target["recordServices"] = {
            "format": RECORDS, "review": None,
            "workers": [{"app": app, "origin": "https://" + app + ".admetos.invalid", "enabled": False,
                         "databaseId": SYNTHETIC + f"{i:012d}"} for i, app in enumerate(sorted(records), 1001)],
        }
    if owners is not None:
        target["ownerServices"] = {
            "format": LARGE_OWNERS if len(owners) + len(records or []) > LIST_APPS else OWNERS, "review": None,
            "workers": [{"app": app, "url": "https://" + app + ".admetos.invalid/mcp", "enabled": False,
                         "artifactId": None} for app in sorted(owners)],
        }
    if records is not None or owners is not None:
        validate(target, apps, preparing=records is not None, preparing_owners=owners is not None)
    return target


def schema(apps: list[str]) -> dict:
    def obj(properties):
        return {"type": "object", "additionalProperties": False, "properties": properties, "required": sorted(properties)}

    def string(pattern, maximum):
        return {"type": "string", "pattern": "^" + pattern + "$", "maxLength": maximum}

    def array(items, maximum):
        return {"type": "array", "items": items, "uniqueItems": True, "maxItems": maximum}

    host = string(r"https://[a-z0-9.-]+", 261)
    gateway = obj({**{k: {"enum": v} for k, v in CHOICES.items()}, "browserOrigins": array(host, 128)})
    for key in ("groupGrants", "ticketTools", "directoryEncoding"):
        gateway["required"].remove(key)
        gateway["properties"][key]["default"] = CHOICES[key][0]
    app = string(APP, 40)
    gateway["properties"]["metadataCache"] = {"oneOf": [
        {"enum": CHOICES["metadataCache"]},
        obj({"partition": {"enum": ["credential", "token"]}, "products": array(app, 128), "v": {"const": 1}}),
    ]}
    fingerprint = string(FINGERPRINT, 71)
    gateway["properties"]["policyTransport"] = {
        "oneOf": [{"const": "https"}, obj({"entrypoint": {"const": "McpPolicy"},
                   "releaseId": fingerprint, "conformanceId": fingerprint})], "default": "https",
    }

    def members(item, maximum=LIST_APPS, minimum=1):
        return {**array(item, maximum), "minItems": minimum}

    pin = obj({"app": app, "firstParty": {"const": False}, "proposalId": fingerprint})
    pins = obj({"format": {"const": SERVICE_PINS}, "baseDigest": fingerprint, "services": members(pin)})
    worker = obj({"app": app, "origin": host, "enabled": {"type": "boolean"}, "databaseId": string(DATABASE, 36)})
    record = obj({
        "format": {"const": RECORDS}, "workers": members(worker),
        "review": {"oneOf": [{"type": "null"}, obj({"pins": pins, "proposalId": fingerprint})]},
    })
    document = {
        "$schema": "https://json-schema.org/draft/2020-12/schema",
        "title": "Admetos MCP deployment target",
        "description": "Public inputs only. Run the target compiler for identity, isolation, route and authority checks.",
        **obj({
            "format": {"const": FORMAT}, "tier": {"enum": ["rehearsal", "staging", "production"]},
            "accountId": string(ACCOUNT, 32), "namespace": string(NAMESPACE, 32),
            "clientIds": obj({app: string(ID, 128) for app in ["mcp", "web"]}),
            "databaseIds": obj({app: string(DATABASE, 36) for app in databases(apps)}),
            "origins": obj({app: string(r"https://[a-z0-9.-]+(?:/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*", 2048)
                            if app == "mcp" else host for app in origins(apps)}),
            "gateway": gateway,
            "links": obj({k: array({"enum": options}, len(options)) for k, (_, options) in LINKS.items()}),
            "suspended": array({"enum": apps}, len(apps)),
        }),
    }
    document["properties"]["recordServices"] = record
    owner = obj({"app": app, "url": string(r"https://[a-z0-9.-]+(?:/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)+", 2048),
                 "enabled": {"type": "boolean"}, "artifactId": {"oneOf": [{"type": "null"}, fingerprint]}})
    owner_pin = obj({"app": app, "firstParty": {"type": "boolean"}, "proposalId": fingerprint})
    owner_pins = {"oneOf": [
        obj({"format": {"const": SERVICE_PINS}, "baseDigest": fingerprint, "services": members(owner_pin)}),
        obj({"format": {"const": LARGE_SERVICE_PINS}, "baseDigest": fingerprint,
             "services": members(owner_pin, SERVICE_APPS, LIST_APPS + 1)}),
    ]}
    document["properties"]["ownerServices"] = obj({
        "format": {"enum": [OWNERS, LARGE_OWNERS]}, "workers": members(owner, SERVICE_APPS),
        "review": {"oneOf": [{"type": "null"}, obj({"pins": owner_pins, "proposalId": fingerprint})]},
    })
    return document


def valid_host(url: object, tier: str, mount: bool = False) -> bool:
    if not isinstance(url, str) or not preflight.base(url, origin=not mount) or url.endswith("/"):
        return False
    parsed = urlsplit(url)
    host = parsed.hostname
    if parsed.port is not None or not host or any(label.startswith("xn--") for label in host.split(".")):
        return False
    if tier == "rehearsal":
        return host.endswith(".invalid")
    if host.endswith((".invalid", ".test", ".example", ".onion", ".alt", ".arpa")):
        return False
    return not any(host == h or host.endswith("." + h) for h in ("example.com", "example.net", "example.org"))


def validate_policy(value: object) -> None:
    shape(value, ("entrypoint", "releaseId", "conformanceId"), "private Govern review")
    require(value["entrypoint"] == "McpPolicy" and owner_contract.fingerprint(value["releaseId"])
            and owner_contract.fingerprint(value["conformanceId"]) and value["releaseId"] != value["conformanceId"],
            "private Govern pins")


def validate(target: dict, apps: list[str], *, preparing: bool = False, preparing_owners: bool = False) -> None:
    fixture = example(apps)
    if isinstance(target, dict) and "recordServices" in target:
        fixture["recordServices"] = None
    else:
        require(not preparing, "record services required")
    if isinstance(target, dict) and "ownerServices" in target:
        fixture["ownerServices"] = None
    else:
        require(not preparing_owners, "owner services required")
    shape(target, fixture, "target fields")
    require(target["format"] == FORMAT, "target format")
    tier = target["tier"]
    require(tier in ("rehearsal", "staging", "production"), "target tier")
    account, namespace = target["accountId"], target["namespace"]
    require(isinstance(account, str) and re.fullmatch(ACCOUNT, account), "account id")
    require(isinstance(namespace, str) and len(namespace) <= 32 and re.fullmatch(NAMESPACE, namespace), "namespace")
    if tier == "rehearsal":
        require(account == EXAMPLE_ACCOUNT and namespace == EXAMPLE_NAMESPACE, "rehearsal identity")
    else:
        require(account != EXAMPLE_ACCOUNT and namespace != EXAMPLE_NAMESPACE, "replace rehearsal identity")
        require(tier != "staging" or namespace != "admetos", "stage namespace")
    # Keep prior v1 inputs on HTTPS. Private routing needs distinct
    # commitments to the reviewed authority and the conformance evidence.
    if isinstance(target["gateway"], dict):
        if "policyTransport" in target["gateway"]:
            fixture["gateway"]["policyTransport"] = "https"
            choice = target["gateway"]["policyTransport"]
            if choice != "https":
                validate_policy(choice)
                require("policy" not in apps, "dedicated policy service")
        for key in ("groupGrants", "ticketTools", "directoryEncoding"):
            if key not in target["gateway"]:
                del fixture["gateway"][key]
    for key in ["clientIds", "databaseIds", "gateway", "origins", "links"]:
        shape(target[key], fixture[key], key + " fields")
    for key, (_, accepted) in LINKS.items():
        entries = target["links"][key]
        require(isinstance(entries, list) and all(e in accepted and e in apps for e in entries)
                and unique(entries), "links." + key)
    clients = target["clientIds"]
    require(unique(list(clients.values())), "distinct clients")
    for client in clients.values():
        require(isinstance(client, str) and re.fullmatch(ID, client) and not client.lower().startswith("replace"), "client id")
        if tier != "rehearsal":
            require(not client.lower().startswith("rehearsal"), "replace rehearsal clients")
    ids = list(target["databaseIds"].values())
    require(unique(ids), "distinct database ids")
    for ident in ids:
        require(isinstance(ident, str) and re.fullmatch(DATABASE, ident) and UUID(ident).int != 0, "database id")
        require(ident.startswith(SYNTHETIC) == (tier == "rehearsal"), "database tier")
    settings = {"groupGrants": "separate", "ticketTools": "standard", "directoryEncoding": "json", **target["gateway"]}
    for name, choices in CHOICES.items():
        require(settings[name] in choices or (name == "metadataCache" and preflight.valid_metadata(settings[name])),
                "gateway." + name)
    browser = settings["browserOrigins"]
    require(isinstance(browser, list) and len(browser) <= 128 and all(valid_host(s, tier) for s in browser)
            and unique(browser) and len(canonical(browser)) <= 16384, "browser origins")
    suspended = target["suspended"]
    require(isinstance(suspended, list) and all(app in apps for app in suspended) and unique(suspended), "suspension set")
    current = target["origins"]
    for app, url in current.items():
        require(valid_host(url, tier, app == "mcp"), "origins." + app)
    if "recordServices" in target:
        validate_services(target, apps, "record", preparing)
    if "ownerServices" in target:
        validate_services(target, apps, "owner", preparing_owners or preparing)
        records, owners = record_workers(target), owner_workers(target)
        require(len(records) + len(owners) <= SERVICE_APPS, "additional service limit")
        reserved = {r["app"] for r in records}
        require(all(w["app"] not in reserved and "mcp-" + w["app"] not in reserved for w in owners),
                "duplicate service identity")
    # The documented shared-host layout reserves /mcp and /mcp/apps for
    # Accounts. A new shared mount needs an ingress review. Dedicated
    # hosts can still use any canonical mcpMount path.
    hosts = [urlsplit(v).hostname for k, v in current.items() if k != "mcp"]
    hosts.extend(urlsplit(w["origin"]).hostname for w in record_workers(target))
    hosts.extend(urlsplit(w["url"]).hostname for w in owner_workers(target))
    address = urlsplit(current["mcp"])
    require(unique(hosts) and (address.hostname not in hosts or
            (address.path == "/mcp/workspaces" and address.hostname == urlsplit(current["accounts"]).hostname)),
            "origin isolation")
    if tier == "staging":
        live = set()
        for name in sorted(ADAPTERS | set(apps)):
            for value in preflight.load(SOURCE, name)["vars"].values():
                if isinstance(value, str) and value.startswith("https://"):
                    live.add(urlsplit(value).hostname)
        require(not live.intersection([*hosts, address.hostname, *(urlsplit(s).hostname for s in browser)]),
                "stage origin or browser trust")

def record_workers(target: dict) -> list[dict]:
    """Only after validating the target. Preserve operator choices, sort by product ID."""
    return sorted(target.get("recordServices", {}).get("workers", []), key=lambda row: row["app"])


def owner_workers(target: dict) -> list[dict]:
    return sorted(target.get("ownerServices", {}).get("workers", []), key=lambda row: row["app"])


def validate_services(target: dict, apps: list[str], kind: str, preparing: bool) -> None:
    owner = kind == "owner"
    group = target[kind + "Services"]
    shape(group, ["format", "workers", "review"], kind + " service fields")
    rows = group["workers"]
    require(isinstance(rows, list) and 1 <= len(rows) <= (SERVICE_APPS if owner else LIST_APPS), kind + " worker set")
    # The overlay version binds the aggregate size. Each independent review
    # uses the pin format for its own set, over its exact predecessor.
    expected = RECORDS
    if owner:
        expected = LARGE_OWNERS if len(rows) + len(record_workers(target)) > LIST_APPS else OWNERS
    require(group["format"] == expected, kind + " worker set version")
    reserved = (ADAPTERS | set(apps) | set(origins(apps)) |
                {"admetos", "agents", "console", "constructor", "prototype", "node-modules"})
    # A product with id govern can only use its own separately contracted
    # Worker. It can never acquire the policy service's URL or credentials.
    if not owner:
        reserved.add("govern")
    ids = set(target["databaseIds"].values())
    names = set()
    for row in rows:
        address, identity = ("url", "artifactId") if owner else ("origin", "databaseId")
        shape(row, ["app", address, identity, "enabled"], kind + " worker fields")
        name, ident = row["app"], row[identity]
        require(isinstance(name, str) and re.fullmatch(APP, name) and name not in reserved and name not in names
                and len(target["namespace"]) + (5 if owner else 1) + len(name) <= 63, kind + " worker identity")
        location = SOURCE / "apps" / name
        require(not location.exists() and not location.is_symlink(), kind + " worker source collision")
        url = row[address]
        require(type(row["enabled"]) is bool and valid_host(url, target["tier"], owner)
                and (not owner or urlsplit(url).path.startswith("/"))
                and "https://" + urlsplit(url).netloc not in target["gateway"]["browserOrigins"],
                kind + " worker origin or activation")
        if owner:
            if preparing:
                require(ident is None, "prepare without prior owner pins")
            else:
                require(isinstance(ident, str) and re.fullmatch(FINGERPRINT, ident) and ident not in ids,
                        "owner artifact identity")
        else:
            require(isinstance(ident, str) and re.fullmatch(DATABASE, ident) and UUID(ident).int != 0 and ident not in ids
                    and ident.startswith(SYNTHETIC) == (target["tier"] == "rehearsal"), "record database identity")
        ids.add(ident)
        names.add(name)
    review = group["review"]
    if preparing:
        require(review is None, "prepare without prior " + kind + " approval")
        return
    shape(review, ["pins", "proposalId"], kind + " review required")
    pins = review["pins"]
    shape(pins, ["format", "baseDigest", "services"], kind + " review pins")
    version = LARGE_SERVICE_PINS if len(rows) > LIST_APPS else SERVICE_PINS
    require(pins["format"] == version and isinstance(pins["services"], list)
            and len(pins["services"]) == len(rows), kind + " pin set")
    for pin in pins["services"]:
        shape(pin, ["app", "firstParty", "proposalId"], kind + " pin fields")
        require(type(pin["firstParty"]) is bool and (owner or not pin["firstParty"])
                and isinstance(pin["app"], str) and pin["app"] in names, kind + " pin identity")
        names.remove(pin["app"])
    fingerprints = [pins["baseDigest"], review["proposalId"], *[p["proposalId"] for p in pins["services"]]]
    require(all(isinstance(v, str) and re.fullmatch(FINGERPRINT, v) for v in fingerprints)
            and unique(fingerprints), kind + " review identities")
