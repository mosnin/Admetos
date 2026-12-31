"""Inert synthetic services for compiler tests. Never accept user settings."""
from __future__ import annotations

import json
from pathlib import Path
from tempfile import TemporaryDirectory

from target_records import TOOLS, pins_for
from target import inputs, owner_contract as contract, review

PUBLISHERS = {"notebooks": True, "projects": False}
PATHS = {"notebooks": "/api/mcp", "projects": "/api/mcp/mcp"}
TOOLS_FOR = {"notebooks": ["get_note", "find_author"], "projects": ["show_project"]}


def schema(key):
    return {"$schema": "https://json-schema.org/draft/2020-12/schema", "type": "object",
            "properties": {key: {"type": "string", "minLength": 1, "maxLength": 80}},
            "required": [key], "additionalProperties": False}


def review_files(app, url):
    origin = url.removesuffix(PATHS.get(app, "/mcp"))
    names = TOOLS_FOR.get(app, ["show_record"])
    policies = [{"name": name, "effect": "read", "output": "untrusted", "readTicket": "fixed-single-use",
                 "access": {"scopes": ["context:read"], "principals": ["person"], "personRoles": ["member", "owner"]}}
                for name in names]
    manifest = {
        "manifestVersion": 1, "id": app, "name": app.title(), "homepage": origin,
        "publisher": {"name": "Example", "url": origin, "firstParty": PUBLISHERS.get(app, False)},
        "description": "An independent synthetic service with private person reads.",
        "auth": {"scopes": ["openid", "context:read"], "redirectUris": [origin + "/callback"],
                 "backchannelLogoutUri": origin + "/logout"},
        "mcp": {"url": url, "protocolVersion": "2026-07-28", "tools": policies},
    }
    listing = {"tools": [{"name": name, "description": "Read " + name.replace("_", " ") + " by reference.",
               "inputSchema": schema("ref"), "outputSchema": schema("label"),
               "annotations": {"readOnlyHint": True, "destructiveHint": False, "openWorldHint": False,
                               "idempotentHint": False}, "_meta": {"com.admetos/scopes": ["context:read"]}}
                         for name in names]}
    return manifest, listing


def launch():
    target = inputs.example(inputs.products(), owners=list(PUBLISHERS))
    for row in inputs.owner_workers(target):
        row["url"] = row["url"].removesuffix("/mcp") + PATHS[row["app"]]
    return target


def write_snapshot(root: Path, scripts: dict | None = None, *, count: int | None = None) -> dict:
    root.mkdir(mode=0o700)
    target = launch() if count is None else inputs.example(inputs.products(), owners=[
        f"archive{i:02d}" for i in range(count)
    ])
    for n, row in enumerate(inputs.owner_workers(target), 701):
        app = row["app"]
        path = root / app
        path.mkdir(mode=0o700)
        manifest, listing = review_files(app, row["url"])
        evidence = lambda key: inputs.digest((app + "." + key).encode())
        deployed = {
            "format": contract.DEPLOYMENT, "app": app, "accountId": target["accountId"],
            "issuer": target["origins"]["accounts"], "name": target["namespace"] + "-mcp-" + app,
            "url": row["url"], "versionId": inputs.SYNTHETIC + f"{n:012d}",
            "workersDev": False, "previewUrls": False, "routes": [],
            "storage": {k: evidence(k) for k in contract.STORAGE},
            "evidence": {k: evidence(k) for k in contract.CONTROLS},
        }
        code = scripts[app] if scripts is not None else b'throw Error("never evaluate private-owner-value");\n'
        inventory = {"bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1, "components": [{
            "type": "file", "name": "worker.mjs", "bom-ref": "worker:" + app,
            "mime-type": "text/javascript", "hashes": [{"alg": "SHA-256", "content": inputs.digest(code)[7:]}],
        }]}
        for name, value in (("admetos.app", manifest), ("tools-list", listing), ("service", deployed),
                            ("inventory.cdx", inventory)):
            (path / (name + ".json")).write_bytes(inputs.pretty(value))
        (path / "worker.mjs").write_bytes(code)
    return target


def fixture(snapshot: Path, scripts: dict | None = None) -> dict:
    target = write_snapshot(snapshot, scripts)
    with TemporaryDirectory() as d:
        root = Path(d).resolve()
        source = root / "reviews"
        review.prepare_owners(inputs.pretty(target), source, snapshot)
        for row in inputs.owner_workers(target):
            path = source / "artifacts" / (row["app"] + ".json")
            row["artifactId"] = json.loads(path.read_bytes())["artifactId"]
        return pins_for(target, "owner", root, source, PUBLISHERS)
