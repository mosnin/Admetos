"""Construct and reproduce a deterministic, approval-free target record."""
from __future__ import annotations

import os
import stat
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import preflight
from target import owner_contract, owners, records, workers
from target.inputs import (
    ADAPTERS,
    FILE_LIMIT,
    MANIFEST_NAMES,
    SOURCE,
    canonical,
    digest,
    owner_workers,
    pretty,
    products,
    read_local,
    require,
    shape,
    validate,
)

HERE = Path(__file__).resolve().parent
RECORD = "target-review.json"
FORMAT = "admetos.mcp-target-review/v1"


def sources(apps: list[str]) -> dict[str, str]:
    """Record the source layer separately from generated files and actual bundles."""
    files = {
        SOURCE / name for name in (
            "pnpm-lock.yaml", "pnpm-workspace.yaml", "package.json", "tsconfig.base.json", "e2e/package.json",
            "apps/mcp/definitions.json", "integrations/mcp/preflight.py", "integrations/mcp/discovery.lock.json",
            "e2e/test/mcp-target-data.ts", "e2e/test/mcp-fixtures.ts", "e2e/test/mcp-practice-data.ts",
            "e2e/workerd/components.mjs", "apps/candor/scripts/licences.ts", "packages/site-kit/ecosystem.json",
        )
    }
    # The profile emits only these trusted repository templates.
    for name in ("worker-read", "local-read"):
        files.update((SOURCE / "packages/conformance/templates" / name).glob("*"))
    files.update(HERE.glob("*.py"))
    files.update(HERE.glob("*.mjs"))
    for app in set(apps) | ADAPTERS:
        root = SOURCE / "apps" / app
        files.add(root / "wrangler.toml")
        files.update(root.glob("admetos*json"))
    for parent in [SOURCE / "apps", SOURCE / "packages"]:
        for pattern in ["*/package.json", "*/tsconfig.json"]:
            files.update(parent.glob(pattern))
        for pattern in ["*/src", "*/worker", "*/public", "*/migrations"]:
            for folder in parent.glob(pattern):
                require(folder.resolve(strict=True) == folder, "source folder")
                for path in folder.rglob("*"):
                    # The Web icon generator writes licensed artifacts
                    # beside the source. Bind the separate Web build in
                    # its own release process, never copy those artifacts.
                    if path.is_relative_to(SOURCE / "apps/web/src/components/jiggicons"):
                        continue
                    require(not path.is_symlink() and not path.name.startswith("."), "source link or hidden file")
                    if not path.is_dir():
                        files.add(path)
    require(len(files) <= 20000, "source inventory size")
    return {p.relative_to(SOURCE).as_posix(): digest(read_local(p, 16 * 1024 * 1024)) for p in sorted(files)}


def registrations(target: dict, gateway: dict, registry: dict, apps: list[str],
                  additional: list, independent: list) -> tuple[dict, list, dict]:
    payload = {
        "origins": target["origins"], "clientIds": target["clientIds"], "gateway": gateway["vars"],
        "bindings": workers.bindings(gateway), "suspended": target["suspended"], "registry": registry,
        "records": additional,
    }
    if independent:
        payload["owners"] = {
            "review": target["ownerServices"]["review"],
            "members": [{k: item[k] for k in ("app", "manifest", "listing")} for item in independent],
        }
    # Only trusted workspace code is run. No inherited .env, preloads,
    # Cloudflare credentials, client secrets or private dependency settings.
    with TemporaryDirectory() as home:
        result = subprocess.run(
            ["node", str(HERE / "products.mjs")], input=canonical(payload), capture_output=True, check=False,
            timeout=90, cwd=SOURCE, env={
                "PATH": os.environ["PATH"], "HOME": home, "TMPDIR": home, "DO_NOT_TRACK": "1",
                "WRANGLER_SEND_METRICS": "false", "MCPJAM_TELEMETRY_DISABLED": "1",
            },
        )
    require(result.returncode == 0, "product registrations, gateway startup or local dependencies")
    data = preflight.document(result.stdout.decode(), 32 * 1024 * 1024)
    shape(data, ["manifests", "releases", "registry"], "registration record")
    manifests = data["manifests"]
    shape(manifests, [*apps, "mcp", "web"], "registration owners")
    require(sorted(row["app"] for row in data["releases"]) == apps, "product releases")
    files = {}
    for app, manifest in manifests.items():
        filename = MANIFEST_NAMES.get(app, "admetos.app.json")
        files[f"apps/{app}/{filename}"] = pretty(manifest)
    return files, data["releases"], data["registry"]


def stage_files(root: Path, files: dict[str, bytes]) -> None:
    for key, value in files.items():
        dest = root / key
        require(dest.is_relative_to(root) and ".." not in dest.parts, "internal filename")
        dest.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with dest.open("xb") as handle:
            handle.write(value)


def prepare_records(source: bytes, root: Path) -> dict:
    apps = products()
    target = preflight.document(source.decode(), FILE_LIMIT)
    validate(target, apps, preparing=True)
    before = sources(apps)
    base, _ = workers.target_registry(preflight.definitions(SOURCE), target)
    files = records.proposed(target, base)
    require(before == sources(apps), "source changed during preparation")
    publish_local(root, files)
    return {"format": "admetos.mcp-record-review-inputs/v1", "ok": True, "inputDigest": digest(source),
            "recordWorkers": len(target["recordServices"]["workers"]), "files": len(files),
            "approved": False, "deployed": False, "verifiedLive": False}


def request_owner(source: bytes, root: Path, app: str | None, publisher: str | None) -> dict:
    """Issue one scoped handoff. It confers no approval or deployment right."""
    require(publisher in ("first-party", "independent"), "specify the approved publisher class")
    target = preflight.document(source.decode(), FILE_LIMIT)
    validate(target, products(), preparing_owners=True)
    options = [item for item in owner_workers(target) if item["app"] == app]
    require(len(options) == 1 and not options[0]["enabled"], "choose one suspended owner")
    record = {
        "format": "admetos.mcp-owner-request/v1", "app": app, "firstParty": publisher == "first-party",
        "name": target["namespace"] + "-mcp-" + app, "issuer": target["origins"]["accounts"],
        "url": options[0]["url"], "accountId": target["accountId"], "tier": target["tier"],
    }
    data = pretty(record)
    publish_local(root, {"request.json": data})
    return {"format": "admetos.mcp-owner-handoff/v1", "ok": True, "tier": record["tier"],
            "firstParty": record["firstParty"], "requestId": digest(data),
            "approved": False, "deployed": False, "verifiedLive": False}


def prepare_owners(source: bytes, root: Path, owner_input: Path | None) -> dict:
    apps = products()
    target = preflight.document(source.decode(), FILE_LIMIT)
    validate(target, apps, preparing_owners=True)
    before = sources(apps)
    materials = owners.capture(target, owner_input)
    base, _ = workers.target_registry(preflight.definitions(SOURCE), target)
    if "recordServices" in target:
        base = records.generate(target, base)["combined"]
    files = owners.prepared(base, materials)
    owners.check_snapshot(target, owner_input, materials)
    require(before == sources(apps), "source changed during preparation")
    publish_local(root, files)
    return {"format": "admetos.mcp-owner-review-inputs/v1", "ok": True, "inputDigest": digest(source),
            "ownerWorkers": len(materials), "files": len(files), "approved": False, "deployed": False,
            "verifiedLive": False}


def candidate(source: bytes, owner_input: Path | None = None) -> tuple[dict, dict[str, bytes], dict]:
    apps = products()
    require(0 < len(source) <= FILE_LIMIT, "input size")
    target = preflight.document(source.decode(), FILE_LIMIT)
    validate(target, apps)
    before = sources(apps)
    independent = owners.capture(target, owner_input)
    registry, routes = workers.target_registry(preflight.definitions(SOURCE), target)
    configs = workers.worker_configs(target, apps, routes)
    additional, files = [], {}
    if "recordServices" in target:
        registry, files, additional, suspended = records.materialize(target, registry, configs)
        target = {**target, "suspended": suspended}
    if independent:
        # Derive route identities from operator settings only. The trusted
        # registration pass verifies them against the actual composition.
        entries = sorted([*registry["products"], *owner_workers(target)], key=lambda row: row["app"])
        identities = {}
        for item in independent:
            app, artifact = item["app"], item["artifact"]
            files[f"apps/{app}/{owner_contract.FILE}"] = pretty(artifact)
            identities[app] = {"name": artifact["deployment"]["name"]}
        suspended = records.activate({"products": entries}, {"mcp": configs["mcp"], **identities},
                                     target["suspended"], owner_workers(target))
        target = {**target, "suspended": suspended}
    files.update(workers.paths(configs))
    names = sorted([*apps, *(row["app"] for row in additional + independent)])
    manifests, releases, registry = registrations(target, configs["mcp"], registry, names, additional, independent)
    files["apps/mcp/definitions.json"] = pretty(registry)
    require(len(files["apps/mcp/definitions.json"]) <= 16 * 1024 * 1024, "rendered registry size")
    files.update(manifests)
    with TemporaryDirectory() as stage:
        root = Path(stage)
        stage_files(root, files)
        checks = workers.check_rendered(root, target, configs)
    owners.check_snapshot(target, owner_input, independent)
    require(before == sources(apps), "source changed during review")
    require(checks["reviewedTools"] == sum(r["tools"] for r in releases if r["enabled"]),
            "active product tool totals")
    review = {
        "format": FORMAT, "tier": target["tier"], "inputDigest": digest(source),
        "sourceDigest": digest(canonical(before)), "sourceFiles": len(before),
        "outputs": {name: digest(content) for name, content in files.items()},
        "releases": releases, "suspended": sorted(target["suspended"]),
        "services": len(configs) + len(independent), "databases": len(target["databaseIds"]) + len(additional),
        "activeProducts": checks["privateProducts"], "activeTools": checks["reviewedTools"],
        "browserOrigins": checks["browserOrigins"], "providerInputs": checks["providerInputs"],
        "links": {key: sorted(apps) for key, apps in target["links"].items()},
        "externalBindings": {app: sorted(names) for app, names in workers.EXTERNAL.items()},
        "approved": False, "deployed": False, "verifiedLive": False,
    }
    if additional:
        review["recordServices"] = {"apps": [item["app"] for item in additional],
                                    "proposalId": target["recordServices"]["review"]["proposalId"]}
    if independent:
        review["ownerServices"] = {
            "artifacts": {row["app"]: row["artifactId"] for row in owner_workers(target)},
            "proposalId": target["ownerServices"]["review"]["proposalId"],
        }
    if workers.policy_service(target):
        review["policyService"] = target["gateway"]["policyTransport"]
    review["id"] = digest(canonical(review))
    files[RECORD] = pretty(review)
    return review, files, checks


def verify(root: Path, files: dict[str, bytes]) -> None:
    """Inspect only expected regular files. An untrusted tree is never parsed."""
    root = root.absolute()
    require(root.resolve(strict=True) == root and root.is_dir(), "overlay directory")
    branches: dict[Path, set[str]] = {}
    for key in files:
        path = root / key
        while path != root:
            branches.setdefault(path.parent, set()).add(path.name)
            path = path.parent
    for folder in sorted(branches, key=lambda p: len(p.parts)):
        require(stat.S_ISDIR(folder.lstat().st_mode) and folder.resolve(strict=True) == folder, "overlay directory")
        entries = branches[folder].copy()
        for entry in folder.iterdir():
            require(entry.name in entries, "unexpected overlay entry")
            entries.remove(entry.name)
        require(not entries, "missing overlay entry")
    for key, expected in files.items():
        require(read_local(root / key, len(expected)) == expected, "overlay content")


def publish_local(root: Path, files: dict[str, bytes]) -> None:
    # Exclusive creation. Never replace a file or traverse a supplied
    # directory. A failed write cannot present a valid, verified record.
    root = root.absolute()
    require(root.parent.resolve(strict=True) == root.parent, "output parent")
    require(not root.is_relative_to(SOURCE), "choose an output outside the source platform")
    root.mkdir(mode=0o700)
    stage_files(root, {k: v for k, v in files.items() if k != RECORD})
    verify(root, {k: v for k, v in files.items() if k != RECORD})
    if RECORD in files:
        stage_files(root, {RECORD: files[RECORD]})
    verify(root, files)


def summary(review: dict, checks: dict, mode: str) -> dict:
    fields = ("id", "tier", "inputDigest", "sourceDigest", "sourceFiles", "services", "databases",
              "activeProducts", "activeTools", "suspended", "browserOrigins", "providerInputs",
              "links", "externalBindings", "approved", "deployed", "verifiedLive")
    names = set(review.get("recordServices", {}).get("apps", []))
    records_summary = {
        "recordWorkers": len(names), "suspendedRecords": len(names.intersection(review["suspended"])),
        "suspended": sorted(set(review["suspended"]) - names),
    } if names else {}
    owned = set(review.get("ownerServices", {}).get("artifacts", {}))
    if owned:
        records_summary.update({"ownerWorkers": len(owned),
                                "suspendedOwners": len(owned.intersection(review["suspended"])),
                                "suspended": sorted(set(review["suspended"]) - names - owned)})
    return {
        "format": FORMAT, "ok": True, "mode": mode,
        **{name: review[name] for name in fields}, **records_summary, "overlayFiles": len(review["outputs"]),
        "manualReview": [
            *checks["manualReview"],
            "Confirm account, clients, protected settings, mail, Edge routes and separate provider credentials.",
            "Migrate any operator-owned plaintext vars before overlay use. Never carry development or mock flags.",
            "Confirm sandbox Cards, optional links, billing, schedules, queued effects and event delivery with owners.",
            "Verify ingress, storage, backup, ledgers, schema, object migrations and live recovery independently.",
        ],
        "reproduced": mode == "check",
    }
