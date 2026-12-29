"""Compare two pinned overlay trees without running either tree's code."""
from __future__ import annotations

import argparse
import os
import re
import sys
import tomllib
from dataclasses import dataclass
from pathlib import Path
from urllib.parse import urlsplit

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import preflight
from target import records, review
from target.inputs import (
    ACCOUNT,
    ADAPTERS,
    Invalid,
    canonical,
    digest,
    pretty,
    read_local,
    require,
)

FORMAT = "admetos.mcp-target-difference/v1"
ID = r"sha256:[0-9a-f]{64}"
LIMIT = 16 * 1024 * 1024


@dataclass
class Facts:
    identifier: str
    tier: str
    source: str
    account: str
    resources: dict
    browser: set
    service_hosts: set
    enabled: set
    registrations: dict
    policies: dict
    definitions: dict
    links: set
    settings: dict
    services: dict
    migrations: dict


def read_pinned(root: Path, expected: str) -> tuple[dict, dict[str, bytes]]:
    require(re.fullmatch(ID, expected), "review id")
    raw = read_local(root / review.RECORD, LIMIT)
    record = preflight.document(raw.decode(), LIMIT)
    require(isinstance(record, dict) and record.get("id") == expected and raw == pretty(record), "review record")
    require(digest(canonical({k: v for k, v in record.items() if k != "id"})) == expected, "review digest")
    require(record["format"] == review.FORMAT and record["tier"] in ("rehearsal", "staging", "production")
            and all(record[k] is False for k in ("approved", "deployed", "verifiedLive")), "review format")
    products = [row["app"] for row in record["releases"]]
    require(1 <= len(products) <= 2048 and len(set(products)) == len(products)
            and all(re.fullmatch(r"[a-z][a-z0-9-]{0,38}[a-z0-9]", k) and k not in ADAPTERS for k in products),
            "product set")
    outputs = record["outputs"]
    # Never follow a path supplied by a review, even with a matching id.
    names = {f"apps/{app}/wrangler.toml" for app in set(products) | ADAPTERS}
    names.add("apps/mcp/definitions.json")
    for app in [*products, "mcp", "web"]:
        allowed = {f"apps/{app}/{key}" for key in ("admetos.app.json", "admetos-app.json")}
        match = allowed.intersection(outputs)
        require(len(match) == 1, "registration path")
        names.update(match)
    extra = []
    if "recordServices" in record:
        extension = record["recordServices"]
        require(isinstance(extension, dict) and extension.keys() == {"apps", "proposalId"} and
                re.fullmatch(ID, extension["proposalId"]), "record service review")
        extra = extension["apps"]
        require(isinstance(extra, list) and 1 <= len(extra) <= 12 and extra == sorted(set(extra))
                and set(extra) <= set(products), "record service set")
        names.update(f"apps/{app}/{name}" for app in extra for name in records.OUTPUTS)
    require(isinstance(outputs, dict) and outputs.keys() == names, "overlay paths")
    files = {review.RECORD: raw}
    remaining = 64 * 1024 * 1024
    for path in sorted(names):
        data = read_local(root / path, min(remaining, LIMIT))
        require(digest(data) == outputs[path], "pinned output")
        files[path] = data
        remaining -= len(data)
    # Use each pinned release's own entrypoints. An app can change
    # profile across revisions, including becoming a built-in service.
    generated = {app for app in products if
                 tomllib.loads(files[f"apps/{app}/wrangler.toml"].decode())["main"] == "worker.mjs"}
    require(set(extra) == generated, "record Worker coverage")
    for app in generated:
        require(files[f"apps/{app}/worker-component.json"] == pretty(records.component(app)),
                "record Worker identity")
    review.verify(root, files)
    return record, files


def facts(record: dict, files: dict[str, bytes]) -> Facts:
    configs = {p.split("/")[1]: tomllib.loads(data.decode()) for p, data in files.items() if p.endswith("/wrangler.toml")}
    gateway = configs["mcp"]
    account = gateway["account_id"]
    require(re.fullmatch(ACCOUNT, account), "account identity")
    fields = gateway["vars"]
    require(fields["MCP_PROFILE"] == "enterprise", "enterprise configuration")
    browser = set(preflight.decode(fields["MCP_BROWSER_ORIGINS"], 16 * 1024))
    resources = {key: {} for key in ("workers", "databases", "buckets", "queues", "clients", "services")}
    services = {}
    migrations = {}
    for app, cfg in configs.items():
        require(cfg["account_id"] == account and not cfg["workers_dev"] and not cfg["preview_urls"], "Worker exposure")
        resources["workers"][app] = (account, cfg["name"])
        for db in cfg.get("d1_databases", []):
            resources["databases"][(app, db["binding"])] = db["database_id"]
        for bucket in cfg.get("r2_buckets", []):
            resources["buckets"][(app, bucket["binding"])] = (account, bucket["bucket_name"])
        for key, rows in cfg.get("queues", {}).items():
            for index, entry in enumerate(rows):
                for dest in ("queue", "dead_letter_queue"):
                    if dest in entry:
                        resources["queues"][(app, key, index, dest)] = (account, entry[dest])
        for setting, value in cfg["vars"].items():
            if setting in ("CLIENT_ID", "MCP_CLIENT_ID"):
                resources["clients"][app] = value
            elif setting.endswith("_URL") or setting in ("PUBLIC_ORIGIN", "MCP_ORIGIN", "ISSUER", "APP_ORIGIN"):
                resources["services"][(app, setting)] = value
        services[app] = canonical(cfg.get("services", []))
        local = [digest(files[f"apps/{app}/{part}"]) for part in records.MIGRATIONS
                 if f"apps/{app}/{part}" in files]
        migrations[app] = canonical([cfg.get("migrations", []), cfg.get("durable_objects", {}), local])
    require(len(set(resources["databases"].values())) == len(resources["databases"]) == record["databases"]
            and len(set(resources["workers"].values())) == len(resources["workers"]) == record["services"]
            and len(resources["clients"]) == 2, "resource set")
    hosts = {urlsplit(value).hostname for value in resources["services"].values()}
    require(None not in hosts, "service host")
    enabled = {row["app"] for row in record["releases"] if row["enabled"]}
    require(len(enabled) == record["activeProducts"], "enabled products")
    registrations = {p.split("/")[1]: digest(content) for p, content in files.items() if "/admetos" in p}
    policies = {p["app"]: p["registeredBinding"] for p in record["releases"]}
    definitions = {p["app"]: (p["listingDigest"], p["entryDigest"]) for p in record["releases"]}
    settings = {k: fields[k] for k in ("MCP_SEARCH_VIEW", "MCP_METADATA_CACHE", "MCP_BATCH_DISCOVERY", "MCP_GROUP_GRANTS")}
    for name in ("MCP_KEY_RECHECK", "MCP_PUBLIC_RECHECK"):
        settings[name] = configs["accounts"]["vars"][name]
    links = {(key, app) for key, apps in record["links"].items() for app in apps}
    return Facts(record["id"], record["tier"], record["sourceDigest"], account, resources, browser, hosts, enabled,
                 registrations, policies, definitions, links, settings, services, migrations)


def changed(left: dict, right: dict) -> int:
    return sum(key not in right or right[key] != value for key, value in left.items()) + len(right.keys() - left.keys())


def difference(before: Facts, after: Facts, mode: str, separate: bool = False) -> dict:
    """Only counts and a fixed vocabulary leave this function. Never authorize a change."""
    require(mode in ("rollout", "isolation") and (mode == "isolation" or not separate), "comparison mode")
    same_account = before.account == after.account
    issues = []
    if mode == "isolation":
        counts = {
            key: len(set(values.values()).intersection(after.resources[key].values()))
            for key, values in before.resources.items() if key != "services"
        }
        counts["serviceHosts"] = len(before.service_hosts.intersection(after.service_hosts))
        old_browser = {urlsplit(url).hostname for url in before.browser}
        new_browser = {urlsplit(url).hostname for url in after.browser}
        counts["crossBrowserTrust"] = len(old_browser.intersection(after.service_hosts) |
                                          new_browser.intersection(before.service_hosts))
        issues.extend("shared." + key for key, number in counts.items() if number)
        if separate and same_account:
            issues.append("shared.account")
        detail = {"overlap": counts, "requireSeparateAccounts": separate}
    else:
        if before.tier != after.tier:
            issues.append("changed.tier")
        if not same_account:
            issues.append("changed.account")
        moved = {}
        for key, old in before.resources.items():
            new = after.resources[key]
            moved[key] = sum(k not in new or new[k] != value for k, value in old.items())
        # Any destination or state identity removed or moved requires a
        # distinct migration review. Adding a service or rotating a client
        # still needs a human decision, reported independently below.
        issues.extend("moved." + k for k, count in moved.items() if count and k != "clients")
        if any(after.migrations.get(k) != value for k, value in before.migrations.items()):
            issues.append("changed.durableStorage")
        detail = {
            "movedOrRemoved": moved,
            "changed": {
                "registrations": changed(before.registrations, after.registrations),
                "productAuthority": changed(before.policies, after.policies),
                "definitions": changed(before.definitions, after.definitions),
                "workerBindings": changed(before.services, after.services),
                "durableStorage": changed(before.migrations, after.migrations),
                "clients": changed(before.resources["clients"], after.resources["clients"]),
                "settings": sorted(k for k in before.settings if before.settings[k] != after.settings[k]),
            },
            "newlyEnabled": len(after.enabled - before.enabled), "removedOrPaused": len(before.enabled - after.enabled),
            "addedOrigins": len(after.browser - before.browser), "removedOrigins": len(before.browser - after.browser),
            "addedLinks": len(after.links - before.links), "removedLinks": len(before.links - after.links),
        }
    result = {
        "format": FORMAT, "mode": mode, "ok": not issues, "issues": issues,
        "before": before.identifier, "after": after.identifier, "sameAccount": same_account,
        "sameSource": before.source == after.source, "sameTier": before.tier == after.tier, **detail,
        "manualReviewRequired": True, "approved": False, "deployed": False, "verifiedLive": False,
    }
    result["id"] = digest(canonical(result))
    return result


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Invalid("command arguments")


def run() -> dict:
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--mode", required=True, choices=["isolation", "rollout"])
    parser.add_argument("--require-separate-accounts", action="store_true")
    for name in ("before", "after"):
        parser.add_argument("--" + name, type=Path, required=True, metavar="DIR")
        parser.add_argument("--" + name + "-id", required=True, metavar="ID")
    options = [word.split("=", 1)[0] for word in sys.argv[1:] if word.startswith("-")]
    require(len(options) == len(set(options)), "duplicate arguments")
    args = parser.parse_args()
    left = facts(*read_pinned(args.before, args.before_id))
    right = facts(*read_pinned(args.after, args.after_id))
    return difference(left, right, args.mode, args.require_separate_accounts)


def main() -> int:
    os.umask(0o077)
    try:
        result = run()
    except (OSError, ValueError, KeyError, AttributeError, IndexError, TypeError, RuntimeError) as exc:
        result = {"format": FORMAT, "ok": False, "approved": False, "deployed": False, "verifiedLive": False,
                  "error": str(exc) if isinstance(exc, Invalid) else "Missing, malformed or inaccessible target"}
    sys.stdout.buffer.write(pretty(result))
    return 0 if result["ok"] else 1


if __name__ == "__main__":
    sys.exit(main())
