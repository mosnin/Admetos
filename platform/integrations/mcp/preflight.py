#!/usr/bin/env python3
"""Offline checks on rendered, top-level Wrangler TOML. No credentials or API calls."""
from __future__ import annotations

import argparse
import json
import re
import sys
import tomllib
from pathlib import Path
from urllib.parse import urlsplit
from uuid import UUID


REQUIRED_OBJECTS = {
    "RATE_LIMITER": "RateLimitCounter",
    "HELD_CALLS": "HeldCallStore",
    "TAINT": "TaintLabelStore",
    "JOURNAL": "JournalEntryStore",
    "OPERATIONS": "OperationStore",
    "MCP_PROOFS": "McpProofStore",
}
# These Workers own a local product or an authority the gateway calls.
# Gather the product set from the checked-in route inventory. An external
# render cannot accidentally omit an existing local product from the check.
SOURCE = Path(__file__).resolve().parents[2]
# A service binding says nothing about a product's storage technology.
# Require a specific D1 binding and local counter migrations for these
# implementations. Also check any explicitly configured D1 identities.
LOCAL_STORAGE = {"mcp", "accounts", "events", "collab", "research", "drive",
                 "messaging", "connections", "candor", "billing", "cards"}


def load(root: Path, name: str) -> dict:
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,38}[a-z0-9]", name):
        raise ValueError("Invalid app id")
    return tomllib.loads((root / "apps" / name / "wrangler.toml").read_text(encoding="utf-8"))


def unique(items: list, name: str) -> dict:
    table = {item[name]: item for item in items}
    if len(table) != len(items):
        raise ValueError("Duplicate binding")
    return table


def document(raw: str, maximum: int):
    def no_duplicates(pairs):
        table = dict(pairs)
        if len(table) != len(pairs):
            raise ValueError("Duplicate keys")
        return table
    if not isinstance(raw, str) or len(raw) > maximum:
        raise ValueError("Oversize or missing setting")
    return json.loads(raw, object_pairs_hook=no_duplicates)


def valid_metadata(value: object) -> bool:
    if not isinstance(value, dict) or set(value) != {"partition", "products", "v"}:
        return False
    entries = value["products"]
    return (type(value["v"]) is int and value["v"] == 1 and value["partition"] in ("credential", "token")
            and isinstance(entries, list) and len(entries) <= 128
            and all(isinstance(app, str) and app != "admetos" and
                    re.fullmatch(r"[a-z][a-z0-9-]{0,38}[a-z0-9]", app) for app in entries)
            and entries == sorted(set(entries))
            and len(json.dumps(value, sort_keys=True, separators=(",", ":"))) <= 4096)


def metadata_products(raw: str, deployed: dict, local: set[str]) -> list[str] | None:
    if raw in ("token", "credential", "off"):
        return None
    value = document(raw, 4096)
    if not valid_metadata(value) or json.dumps(value, sort_keys=True, separators=(",", ":")) != raw:
        raise ValueError("Invalid MCP_METADATA_CACHE")
    for app in value["products"]:
        if (app not in local or deployed[app]["transport"] != "service"
                or any("readTicket" in item or "providerInput" in item for item in deployed[app]["tools"])):
            raise ValueError("Invalid MCP_METADATA_CACHE product")
    return value["products"]


def definitions(root: Path) -> dict:
    path = root / "apps" / "mcp" / "definitions.json"
    data = document(path.read_text(encoding="utf-8"), 16 * 1024 * 1024)
    if set(data) != {"format", "products"} or data["format"] != "admetos.mcp-definitions/v2":
        raise ValueError("Invalid definition review")
    products = unique(data["products"], "app")
    if len(products) > 2048:
        raise ValueError("Invalid product count")
    urls = [p["url"] for p in products.values() if p["transport"] != "disabled"]
    if len(set(urls)) != len(urls):
        raise ValueError("Duplicate destination")
    for name, row in products.items():
        if (set(row) != {"app", "url", "tools", "transport"} or name == "admetos" or
                row["transport"] not in ("service", "public", "disabled") or
                not re.fullmatch(r"[a-z][a-z0-9-]{0,38}[a-z0-9]", name) or not base(row["url"], route=True)):
            raise ValueError("Invalid reviewed product")
        tools = unique(row["tools"], "name")
        if not 1 <= len(tools) <= 500:
            raise ValueError("Invalid tool count")
        for tool, item in tools.items():
            if (set(item) - {"name", "digest", "providerInput", "readTicket"} or
                    ("readTicket" in item and item["readTicket"] not in ("single-use", "fixed-single-use")) or
                    not re.fullmatch(r"[A-Za-z0-9_.-]{1,128}", tool) or
                    not re.fullmatch(r"sha256:[0-9a-f]{64}", item["digest"]) or
                    item.get("providerInput", True) is not True):
                raise ValueError("Invalid definition")
    return products


def decode(raw: str, maximum: int) -> list:
    value = document(raw, maximum)
    if not isinstance(value, list):
        raise ValueError("Invalid list")
    return value


def base(value: str, *, origin=False, route=False) -> bool:
    if not isinstance(value, str) or not value.startswith("https://"):
        return False
    url = urlsplit(value)
    if not url.hostname or len(url.hostname) > 253 or not re.fullmatch(
            r"(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}", url.hostname):
        return False
    if url.hostname.endswith((".local", ".localhost", ".internal", ".home.arpa", "-")):
        return False
    if not route and not re.fullmatch(r"(?:/[a-zA-Z0-9_~-][a-zA-Z0-9._~-]*)*/?", url.path):
        return False
    return bool(
        len(value) <= 2048 and not url.username and not url.password and not url.query and not url.fragment
        and url.port != 443
        and url.netloc == url.hostname + (f":{url.port}" if url.port else "")
        and (not origin or not url.path) and url.geturl() == value
        and not re.search(r"[\s\\%?#]|//|(?:^|/)\.{1,2}(?:/|$)", url.path)
    )


def configured_routes(raw: str, products: dict) -> dict:
    if raw != "reviewed":
        return unique(decode(raw, 256 * 1024), "app")
    rows = {}
    for app, product in products.items():
        transport = product["transport"]
        if transport == "disabled":
            continue
        target = {"public": True} if transport == "public" else {"binding": "MCP_PRODUCT_" + app.upper().replace("-", "_")}
        rows[app] = {"app": app, "url": product["url"], **target}
    return rows


def private_gateway_bindings(root: Path, gateway: dict, independent: set[str], policy: str | None) -> bool:
    # A binding itself conveys trust. Check every supplied Worker, including
    # edge handlers, suspended products and nested environment overrides.
    # A successful local check cannot attest to bindings outside this render.
    for path in (root / "apps").glob("*/wrangler.toml"):
        owner = path.parent.name == "mcp"
        config = gateway if owner else tomllib.loads(path.read_text(encoding="utf-8"))
        for variant in [config, *config.get("env", {}).values()]:
            if policy and variant.get("name") == policy:
                return False
            for binding in variant.get("services", []):
                if (binding.get("entrypoint") == "McpPolicy" or (policy and binding.get("service") == policy)
                        or binding.get("binding") == "MCP_POLICY") and not (
                    policy and owner and variant is gateway and
                    binding == {"binding": "MCP_POLICY", "service": policy, "entrypoint": "McpPolicy"}
                ):
                    return False
                if binding.get("service") in independent and not (owner and variant is gateway):
                    return False
                if binding.get("entrypoint") == "McpIssuer" and not (
                    owner and binding.get("binding") == "MCP_ACCOUNTS" and "environment" not in binding
                ):
                    return False
            for binding in variant.get("durable_objects", {}).get("bindings", []):
                if not owner and binding.get("script_name") == gateway["name"]:
                    return False
                if owner and binding.get("class_name") in REQUIRED_OBJECTS.values():
                    if binding.get("class_name") != REQUIRED_OBJECTS.get(binding.get("name")) or any(
                        name in binding for name in ("script_name", "environment")
                    ):
                        return False
    return True


def owner_bindings(root: Path, gateway: dict, deployed: dict, supplied: dict[str, str]) -> dict:
    """Only independently pinned contracts may replace a local Worker config."""
    found = {p.parent.name for p in (root / "apps").glob("*/owner-binding.json")}
    if found != supplied.keys():
        raise ValueError("Independent service coverage")
    if not found:
        return {}
    from target import owner_contract
    verified = {}
    for app in found:
        path = root / "apps" / app
        if app not in deployed or app in LOCAL_STORAGE or app in ("edge", "web", "agents", "console") or (
                path / "wrangler.toml").exists():
            raise ValueError("Independent service conflict")
        file = path / owner_contract.FILE
        if file.is_symlink() or not file.is_file() or file.stat().st_size > 32768:
            raise ValueError("Independent service input")
        value = document(file.read_text(encoding="utf-8"), 32768)
        verified[app] = owner_contract.verify(value, app=app, expected=supplied[app],
            gateway=gateway["name"], account=gateway["account_id"], issuer=gateway["vars"]["ISSUER"],
            url=deployed[app]["url"])
    return verified


def inspect(root: Path, source: bool, suspended: list[str], owner_pins: dict[str, str] | None = None,
            policy_service: str | None = None) -> dict:
    failures: list[str] = []
    pending: list[str] = []
    review: list[str] = []

    def require(ok, field: str):
        if not ok:
            failures.append(field)

    reviewed = definitions(SOURCE)
    expected = {app for app, entry in reviewed.items() if entry["transport"] == "service"}
    excluded = set(suspended)
    require(len(excluded) == len(suspended), "invalid suspension list")
    gateway = load(root, "mcp")
    vars_ = gateway["vars"]
    require(vars_.get("MCP_PROFILE") == "enterprise", "mcp.MCP_PROFILE")
    require(vars_.get("MCP_SEARCH_VIEW", "supported") in ("off", "supported", "compatible", "chatgpt"), "mcp.MCP_SEARCH_VIEW")
    require(vars_.get("MCP_DIRECTORY_ENCODING", "json") in ("json", "compact"), "mcp.MCP_DIRECTORY_ENCODING")
    require(vars_.get("MCP_TICKET_TOOLS", "standard") in ("standard", "guarded"), "mcp.MCP_TICKET_TOOLS")
    require(vars_.get("MCP_GROUP_GRANTS", "separate") in ("separate", "private-reads"), "mcp.MCP_GROUP_GRANTS")
    require(vars_.get("MCP_BATCH_DISCOVERY", "on") in ("on", "off", "private-reads"), "mcp.MCP_BATCH_DISCOVERY")
    for field in ["PUBLIC_ORIGIN", "ISSUER", "POLICY_URL", "EVENTS_URL"]:
        require(base(vars_.get(field)), "mcp." + field)
    if not vars_.get("MCP_CLIENT_ID", "").strip() or vars_["MCP_CLIENT_ID"].startswith("REPLACE"):
        pending.append("mcp.MCP_CLIENT_ID")
    for key in ["MCP_CLIENT_SECRET", "POLICY_SECRET", "OTEL_EXPORTER_OTLP_HEADERS"]:
        require(key not in vars_, "mcp." + key + " must not be in vars")

    origins = decode(vars_.get("MCP_BROWSER_ORIGINS", "[]"), 16 * 1024)
    require(len(origins) <= 128 and len(origins) == len(set(origins)) and
            all(base(o, origin=True) for o in origins), "mcp.MCP_BROWSER_ORIGINS")
    if origins:
        review.append("Verify each direct browser origin against the client owner list.")
    deployed = definitions(root)
    # An additional suspended service still needs a reviewed registry
    # row. Public or disabled transports cannot masquerade as suspensions.
    private = {app for app, row in deployed.items() if row["transport"] == "service"}
    require(excluded <= private, "invalid suspension list")
    owned = owner_bindings(root, gateway, deployed, owner_pins or {})
    require(owned.keys() <= private - expected, "invalid independent service")
    routes = configured_routes(vars_["MCP_ROUTES"], deployed)
    require(len(routes) <= 2048 and len({row["url"] for row in routes.values()}) == len(routes), "mcp.MCP_ROUTES")
    local = {name for name, row in routes.items() if "binding" in row}
    try:
        if metadata_products(vars_.get("MCP_METADATA_CACHE", "token"), deployed, local):
            review.append("Verify that every product selected for metadata reuse has stable listing visibility.")
    except (ValueError, KeyError, TypeError, RecursionError):
        require(False, "mcp.MCP_METADATA_CACHE")
    require((expected | owned.keys()) - excluded <= local, "missing or public required product")
    require(not excluded.intersection(routes), "suspended route still present")
    if excluded:
        review.append("Verify suspension, owner approval, dependent services and re-admission plan.")
    independent = {row["name"] for row in owned.values()}
    # A rendered Worker cannot choose its own policy service. Require a
    # separate expected identity, including for an offline source check.
    mode = vars_.get("MCP_POLICY_TRANSPORT", "https")
    require(mode in ("service", "https") and (mode == "service") == (policy_service is not None)
            and "MCP_POLICY" not in vars_, "mcp.MCP_POLICY_TRANSPORT")
    if policy_service is not None:
        require(isinstance(policy_service, str) and re.fullmatch(r"[a-z][a-z0-9-]{0,61}[a-z0-9]", policy_service)
                and policy_service not in independent, "invalid policy service")
        review.append("Verify the Govern release, private consumers, policy tests and approval ledger continuity.")
    require(private_gateway_bindings(root, gateway, independent, policy_service), "private gateway binding shared or redirected")
    review.append("Verify deployed consumers of McpIssuer and gateway Durable Objects against the complete service inventory.")
    bindings = unique(gateway["services"], "binding")
    controls = {"MCP_ACCOUNTS", "MCP_EVENTS"} | ({"MCP_POLICY"} if mode == "service" else set())
    require(set(bindings) == controls | {routes[name]["binding"] for name in local},
            "unexpected or missing MCP service binding")
    total_tools = provider_inputs = ticketed = 0
    for name, row in routes.items():
        product = deployed.get(name)
        require(product is not None and product["url"] == row["url"], "missing or mismatched tool review")
        if product:
            require(product["transport"] == ("service" if name in local else "public"), "route transport changed")
            total_tools += len(product["tools"])
            ticketed += sum("readTicket" in t for t in product["tools"])
            provider_inputs += sum(bool(t.get("providerInput")) for t in product["tools"])
            if name in expected:
                require(unique(product["tools"], "name") == unique(reviewed[name]["tools"], "name"),
                        "product does not match reviewed tool definitions")
        if not isinstance(name, str) or not re.fullmatch(r"[a-z][a-z0-9-]{0,38}[a-z0-9]", name) or name == "admetos":
            raise ValueError("Invalid route")
        require(base(row["url"], route=True), "invalid route destination")
        if name in local:
            require(set(row) == {"app", "url", "binding"} and row["binding"] == "MCP_PRODUCT_" + name.upper().replace("-", "_"),
                    "binding disagrees with product id")
        else:
            require(set(row) == {"app", "url", "public"} and row.get("public") is True, "unreviewable public route")
    if ticketed:
        review.append(f"Verify the signed listing, shared redemption store and failover for {ticketed} ticketed reads.")
    if provider_inputs:
        review.append("Verify each provider-supplied input exception against that product's release.")
    if len(routes) > len(local):
        review.append("Public routes require separate owner and egress evidence.")
    ids: set[UUID] = set()
    if owned:
        review.append("Recheck each independent Worker version, private consumers, owner controls, storage and recovery.")
        for name in owned.keys() - excluded:
            slot = "MCP_PRODUCT_" + name.upper().replace("-", "_")
            require(bindings.get(slot) == {"binding": slot, "service": owned[name]["name"]},
                    "additional-product.service")
    workers = independent.copy()
    for name in sorted({"mcp", "accounts", "events"} | (local - owned.keys())):
        cfg = load(root, name)
        worker = cfg["name"]
        require(worker and worker not in workers, "duplicate or missing Worker name")
        workers.add(worker)
        # Only use repository-known ids in diagnostics. Never echo config
        # values, independent product identifiers, origins or parse errors.
        label = name if name in expected or name in {"mcp", "accounts", "events"} else "additional-product"
        v = cfg["vars"]
        require(vars_["ISSUER"] == v.get("ISSUER"), label + ".ISSUER")
        if "EVENTS_URL" in v:
            require(vars_["EVENTS_URL"] == v["EVENTS_URL"], label + ".EVENTS_URL")
        if name == "accounts":
            require(v.get("MCP_KEY_RECHECK", "read") in ("compare", "read"), "accounts.MCP_KEY_RECHECK")
            require(v.get("MCP_PUBLIC_RECHECK", "read") in ("compare", "read"), "accounts.MCP_PUBLIC_RECHECK")
            require(v.get("MCP_ORIGIN", "https://mcp.admetos.org") == vars_["PUBLIC_ORIGIN"], "accounts.MCP_ORIGIN")
            meters = unique(cfg["services"], "binding").get("GATEWAY_METERS", {})
            require(meters.get("service") == gateway["name"] and meters.get("entrypoint") == "AutonomyReports", "accounts.GATEWAY_METERS")
            if not v.get("OPERATOR_USER_IDS"):
                review.append("Confirm an authorized Accounts operator can register first-party clients.")
        if name in local:
            public = v.get("PUBLIC_URL")
            require(base(public, origin=True) and routes[name]["url"].startswith(public + "/"), label + ".PUBLIC_URL")
        if name != "mcp":
            binding = routes[name]["binding"] if name in local else "MCP_" + name.upper()
            target = bindings.get(binding, {})
            correct = target.get("entrypoint") == "McpIssuer" if name == "accounts" else "entrypoint" not in target
            require(target.get("service") == worker and correct and set(target) <= {"service", "binding", "entrypoint"},
                    label + ".service")
        database = {"mcp": "METERS", "collab": "COLLAB_DB"}.get(name, "DB")
        databases = unique(cfg.get("d1_databases", []), "binding")
        if name in LOCAL_STORAGE:
            require(database in databases, label + "." + database + ".database_id")
        for slot, db in databases.items():
            field = database if name in LOCAL_STORAGE and slot == database else "D1"
            ident = db.get("database_id")
            if ident == "REPLACE_WITH_D1_ID":
                pending.append(label + "." + field + ".database_id")
                continue
            try:
                uuid = UUID(ident)
                require(str(uuid) == ident and uuid.int and uuid not in ids, label + "." + field + ".database_id")
                ids.add(uuid)
            except (ValueError, TypeError, AttributeError):
                failures.append(label + "." + field + ".database_id")
        if name not in LOCAL_STORAGE:
            review.append("Confirm additional product storage, rate limits and recovery with its operator.")
            continue
        if name != "accounts":
            objects = unique(cfg.get("durable_objects", {}).get("bindings", []), "name")
            migrations = cfg.get("migrations", [])
            unique(migrations, "tag")
            migrated = set()
            for migration in migrations:
                migrated.update(migration.get("new_sqlite_classes", []))
                migrated.difference_update(migration.get("deleted_classes", []))
                migrated.difference_update(rename["from"] for rename in migration.get("renamed_classes", []))
            required = REQUIRED_OBJECTS if name == "mcp" else {"RATE_LIMITER": "RateLimitCounter"}
            for key, classname in required.items():
                require(objects.get(key, {}).get("class_name") == classname and classname in migrated, label + "." + key)
        if name == "collab":
            drive = unique(cfg.get("services", []), "binding").get("DRIVE", {})
            require(drive.get("service") == load(root, "drive")["name"] and drive.get("entrypoint") == "DriveStore", "collab.DRIVE")

    return {
        "version": 1, "mode": "source" if source else "release",
        "passed": not failures and (source or not pending),
        "configurationComplete": not failures and not pending,
        "suspendedProducts": len(excluded), "privateProducts": len(local), "publicProducts": len(routes) - len(local),
        "reviewedTools": total_tools, "providerInputs": provider_inputs,
        "browserOrigins": len(origins), "distinctDatabases": len(ids),
        "errors": failures, "placeholders": pending, "manualReview": review,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, default=SOURCE, help="Rendered platform directory containing apps/<id>/wrangler.toml")
    parser.add_argument("--source", action="store_true", help="CI only. Report checked-in placeholders without failing.")
    parser.add_argument("--owner-pin", action="append", metavar="APP=ID", default=[],
                        help="Operator pin for a reviewed owner-binding.json. Repeat for every independent service.")
    parser.add_argument("--policy-service", action="append", metavar="WORKER", default=[],
                        help="Expected Govern Worker for an enterprise McpPolicy binding. Omit for HTTPS.")
    parser.add_argument("--suspend", action="append", metavar="APP", default=[],
                        help="Expect this reviewed private product route and binding to be absent. Repeat for multiple suspensions.")
    args = parser.parse_args()
    try:
        pins = dict(item.split("=", 1) for item in args.owner_pin)
        if len(pins) != len(args.owner_pin):
            raise ValueError("Duplicate owner")
        if len(args.policy_service) > 1:
            raise ValueError("Duplicate policy service")
        report = inspect(args.root, args.source, args.suspend, pins, next(iter(args.policy_service), None))
    except (OSError, ValueError, KeyError, AttributeError, IndexError, RecursionError, TypeError):
        # A parser's error message can include the actual secret or URL.
        report = {"version": 1, "passed": False, "configurationComplete": False, "errors": ["Missing, duplicate or malformed Worker configuration"]}
    print(json.dumps(report, indent=2, sort_keys=True))
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
