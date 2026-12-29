"""Read an independently operated service snapshot as inert data.

No user-controlled glob, code, config import, network access, install or
compilation. The only files eligible for a target are JSON descriptors and
the reviewed registrations. Owner bundles never enter the build workspace.
"""
from __future__ import annotations

from pathlib import Path
from urllib.parse import urlsplit

import preflight
from target import owner_contract as contract
from target.inputs import (
    SOURCE, SYNTHETIC, canonical, digest, owner_workers, pretty, read_local, record_workers, require, shape,
)

PAYLOAD_LIMIT = 8 * 1024 * 1024


def directory(root: Path, expected) -> None:
    require(root.is_dir() and root.resolve(strict=True) == root.absolute() and not root.is_symlink()
            and not root.absolute().is_relative_to(SOURCE), "owner snapshot directory")
    missing = set(expected)
    for path in root.iterdir():
        require(path.name in missing, "unexpected owner file")
        missing.remove(path.name)
    require(not missing, "incomplete owner snapshot")


def inventory(raw: bytes, app: str, worker_id: str) -> None:
    # A deliberately narrow CycloneDX projection. Product CI retains and
    # validates the full inventory and its provenance separately.
    bom = preflight.document(raw.decode(), contract.LIMITS["inventory.cdx.json"])
    require(isinstance(bom, dict) and bom.get("bomFormat") == "CycloneDX" and bom.get("specVersion") == "1.6"
            and type(bom.get("version")) is int and bom["version"] > 0, "owner inventory format")
    rows = bom.get("components")
    require(isinstance(rows, list) and 1 <= len(rows) <= 8192, "owner inventory components")
    ref = "worker:" + app
    modules = [r for r in rows if r.get("type") == "file" or r.get("bom-ref") == ref]
    require(len(modules) == 1, "owner inventory coverage")
    row = modules[0]
    require(row.get("type") == "file" and row.get("name") == "worker.mjs" and row.get("bom-ref") == ref
            and row.get("mime-type") == "text/javascript", "owner inventory entry")
    hashes = row.get("hashes")
    require(isinstance(hashes, list) and 1 <= len(hashes) <= 16 and
            [h.get("content") for h in hashes if h.get("alg") == "SHA-256"] == [worker_id[7:]],
            "owner inventory hash")


def snapshot(target: dict, row: dict, folder: Path) -> dict:
    app, url = row["app"], row["url"]
    directory(folder, contract.LIMITS)
    files = {}
    values = {}
    for key, limit in contract.LIMITS.items():
        raw = read_local(folder / key, limit)
        files[key] = {"id": digest(raw), "bytes": len(raw)}
        if key == "inventory.cdx.json":
            inventory(raw, app, files["worker.mjs"]["id"])
        elif key != "worker.mjs":
            values[key] = preflight.document(raw.decode(), limit)
    deployment = values["service.json"]
    fields = {"format": contract.FORMAT, "deployment": deployment, "files": files}
    artifact = {**fields, "artifactId": contract.identify(fields)}
    try:
        contract.verify(artifact, app=app, expected=row["artifactId"] or artifact["artifactId"],
                        account=target["accountId"], gateway=target["namespace"] + "-mcp",
                        issuer=target["origins"]["accounts"], url=url)
    except (ValueError, TypeError, AttributeError):
        require(False, "owner deployment or artifact pin")
    require(deployment["versionId"].startswith(SYNTHETIC) == (target["tier"] == "rehearsal"), "owner version tier")
    manifest, listing = values["admetos.app.json"], values["tools-list.json"]
    origin = "https://" + urlsplit(url).netloc
    require(manifest.get("id") == app and manifest["mcp"]["url"] == url and
            manifest["homepage"] in (origin, origin + "/"), "owner registration identity")
    if isinstance(listing, list):
        listing = {"tools": listing}
    shape(listing, ["tools"], "owner listing")
    require(isinstance(listing["tools"], list) and 1 <= len(listing["tools"]) <= 64, "owner tool limit")
    return {"app": app, "manifest": manifest, "listing": listing, "artifact": artifact}


def capture(target: dict, root: Path | None) -> list[dict]:
    rows = owner_workers(target)
    require(bool(rows) == (root is not None), "provide owner inputs only for owner services")
    if root is None:
        return []
    directory(root, [r["app"] for r in rows])
    materials = []
    seen = {contract.d1(ident) for ident in target["databaseIds"].values()}
    seen.update(contract.d1(w["databaseId"]) for w in record_workers(target))
    remaining = PAYLOAD_LIMIT
    tools = len(record_workers(target))
    for row in rows:
        item = snapshot(target, row, root / row["app"])
        tools += len(item["listing"]["tools"])
        remaining -= len(canonical(item))
        require(remaining >= 0 and tools <= 64, "owner payload or shared additional tool limit")
        owner = item["artifact"]["deployment"]
        resources = {owner["versionId"], *owner["storage"].values(), *owner["evidence"].values()}
        require(seen.isdisjoint(resources), "distinct owner resources")
        seen.update(resources)
        materials.append(item)
    return materials


def prepared(base: dict, materials: list[dict]) -> dict[str, bytes]:
    files = {"current.json": pretty(base)}
    for item in materials:
        app = item["app"]
        files[f"reviews/{app}/admetos.app.json"] = pretty(item["manifest"])
        files[f"reviews/{app}/tools-list.json"] = pretty(item["listing"])
        files[f"artifacts/{app}.json"] = pretty(item["artifact"])
    return files


def check_snapshot(target: dict, root: Path | None, materials: list[dict]) -> None:
    if materials:
        require([r["artifact"] for r in materials] == [r["artifact"] for r in capture(target, root)],
                "owner snapshot changed")
