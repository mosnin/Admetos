"""A closed, repository-owned Worker profile. Never load owner code or paths."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import preflight
from target.inputs import SOURCE, canonical, pretty, record_workers, require, shape

HERE = Path(__file__).resolve().parent
MODULES = ("worker.mjs", "issuer.mjs", "product.mjs", "records.mjs")
MIGRATIONS = ("migrations/0001_records.sql", "migrations/0002_redemptions.sql")
ARTIFACTS = (*MODULES, *MIGRATIONS)
OUTPUTS = (*ARTIFACTS, "tsconfig.json", "worker-component.json")


def generate(target: dict, registry: dict) -> dict:
    """Pass only public constructor values. Retain all results in memory."""
    spec = target["recordServices"]
    workers = [{"app": w["app"], "origin": w["origin"]} for w in record_workers(target)]
    payload = {"issuer": target["origins"]["accounts"], "workers": workers,
               "registry": registry, "review": spec["review"]}
    with TemporaryDirectory() as home:
        result = subprocess.run(
            ["node", "--import", "tsx", str(HERE / "records.mjs")], cwd=SOURCE / "packages/conformance",
            input=canonical(payload), capture_output=True, check=False, timeout=90,
            env={"PATH": os.environ["PATH"], "HOME": home, "TMPDIR": home,
                 "DO_NOT_TRACK": "1", "TSX_DISABLE_CACHE": "1", "WRANGLER_SEND_METRICS": "false"},
        )
    require(result.returncode == 0, "record templates, review pins or local dependencies")
    data = preflight.document(result.stdout.decode(), 32 * 1024 * 1024)
    shape(data, ["generated"] if spec["review"] is None else ["generated", "combined", "report"], "record output")
    require([item["app"] for item in data["generated"]] == [w["app"] for w in workers], "record coverage")
    for item in data["generated"]:
        shape(item, ["app", "manifest", "listing", "files"], "record material")
        shape(item["files"], ARTIFACTS, "record template set")
        require(item["manifest"]["id"] == item["app"], "record registration")
    return data


def proposed(target: dict, registry: dict) -> dict[str, bytes]:
    """Return local evidence only. No staging pins or expected ID come from this pass."""
    files = {"current.json": pretty(registry)}
    for item in generate(target, registry)["generated"]:
        folder = "reviews/" + item["app"] + "/"
        files[folder + "admetos.app.json"] = pretty(item["manifest"])
        files[folder + "tools-list.json"] = pretty(item["listing"])
    return files


def config(target: dict, worker: dict) -> dict:
    service = target["namespace"] + "-" + worker["app"]
    return {
        "name": service, "main": "worker.mjs", "account_id": target["accountId"],
        "compatibility_date": "2026-12-01", "compatibility_flags": ["nodejs_compat", "fetch_redirect_error"],
        "workers_dev": False, "preview_urls": False, "routes": [],
        "vars": {"ISSUER": target["origins"]["accounts"], "PUBLIC_URL": worker["origin"]},
        "d1_databases": [{"binding": "DB", "database_id": worker["databaseId"],
                          "database_name": service, "migrations_dir": "migrations"}],
    }


def component(app: str) -> dict:
    return {"format": "admetos.mcp-record-component/v1", "name": "@admetos-records/" + app, "version": "1.0.0"}


def materialize(target: dict, base: dict, configs: dict) -> tuple[dict, dict, list, list]:
    data = generate(target, base)
    require(data["report"]["proposalId"] == target["recordServices"]["review"]["proposalId"], "record set digest")
    registry = data["combined"]
    registrations, files = [], {}
    rows = record_workers(target)
    for row, item in zip(rows, data["generated"], strict=True):
        app = row["app"]
        require(app not in configs and app == item["app"], "unexpected record identity")
        configs[app] = config(target, row)
        folder = "apps/" + app + "/"
        for key in ARTIFACTS:
            files[folder + key] = item["files"][key].encode()
        # A workspace package would cause pnpm to add an importer to the
        # reviewed lock. This profile has no independent dependencies.
        files[folder + "worker-component.json"] = pretty(component(app))
        # Resolve exactly the release's workspace SDK and Zod without
        # introducing another package manifest or editable install hook.
        files[folder + "tsconfig.json"] = pretty({"compilerOptions": {
            "baseUrl": ".", "paths": {
                "@admetos/sdk/*": ["../../packages/sdk/src/*"],
                "zod": ["../../packages/sdk/node_modules/zod/index.js"],
            },
        }})
        registrations.append({k: item[k] for k in ["app", "manifest", "listing"]})
    suspended = activate(registry, configs, target["suspended"], rows)
    return registry, files, registrations, suspended


def activate(registry: dict, configs: dict, paused: list[str], rows: list[dict]) -> list[str]:
    """Only the gateway can acquire an active service binding. Rebuild
    its route selection from the complete registry after all suspensions."""
    suspended = set(paused)
    gateway = configs["mcp"]
    for worker in rows:
        app = worker["app"]
        if worker["enabled"]:
            gateway["services"].append({"binding": binding(app), "service": configs[app]["name"]})
        else:
            suspended.add(app)
    routes = [{"app": row["app"], "url": row["url"], "binding": binding(row["app"])}
              for row in registry["products"] if row["app"] not in suspended]
    gateway["vars"]["MCP_ROUTES"] = canonical(routes).decode() if suspended else "reviewed"
    return sorted(suspended)


def binding(app: str) -> str:
    return "MCP_PRODUCT_" + app.upper().replace("-", "_")
