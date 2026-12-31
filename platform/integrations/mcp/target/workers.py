"""Compile one explicit Worker configuration per service from the release."""
from __future__ import annotations

import json
import re
import tomllib
from pathlib import Path

import preflight
from target.inputs import ADAPTERS, LINKS, SOURCE, canonical, owner_workers, record_workers, require, shape

# Closed list of non-secret source settings. Validate even those removed.
# Every endpoint field is replaced explicitly. A new kind of binding,
# owner setting or storage layout needs a handler before it can ship.
DEFAULTS = {
    "accounts": {"OPERATOR_USER_IDS": "", "MAIL_FROM": "", "REALTIME_FEED": "ably",
                 "AUDIT_RETENTION_DAYS": "400", "OUTBOX_RETENTION_DAYS": "7"},
    "billing": {"X402_NETWORK": "base", "OPERATOR_USER_IDS": ""},
    "cards": {"AGENTCARD_LIVE": ""},
    "edge": {"ROUTES": '{"hosts":{}}'},
    "web": {"REALTIME_FEED": "ably"},
}
# Reserved for each owner's confidential binding workflow. An existing
# plaintext deployment needs explicit migration before using this overlay.
EXTERNAL = {
    "accounts": ("OPERATOR_USER_IDS", "MAIL_FROM"),
    "billing": ("OPERATOR_USER_IDS",),
    "edge": ("ROUTES",),
}
ENDPOINTS = {
    "ISSUER": "accounts", "ACCOUNTS_URL": "accounts", "EVENTS_URL": "events", "BILLING_URL": "billing",
    "DRIVE_URL": "drive", "APP_ORIGIN": "web", "POLICY_URL": "policy", "PUBLIC_ORIGIN": "mcp",
}
SPECIAL = {
    "accounts": {"MCP_PUBLIC_RECHECK", "MCP_KEY_RECHECK"},
    "mcp": {"MCP_PROFILE", "MCP_BATCH_DISCOVERY", "MCP_GROUP_GRANTS", "MCP_TICKET_TOOLS", "MCP_DIRECTORY_ENCODING", "MCP_METADATA_CACHE", "MCP_SEARCH_VIEW",
            "MCP_BROWSER_ORIGINS", "MCP_ROUTES", "MCP_CLIENT_ID"},
    "web": {"CLIENT_ID"},
}
WORKER_KEYS = {
    "name", "main", "compatibility_date", "compatibility_flags", "vars", "assets", "services",
    "d1_databases", "migrations", "durable_objects", "triggers", "queues", "r2_buckets", "env",
}


def toml(document: dict) -> bytes:
    """Small deterministic TOML writer. Round-trip the entire shape before use."""
    lines = ["# Generated MCP target overlay. No secrets. Review the target receipt before use."]

    def emit(table, prefix):
        for name, value in table.items():
            require(re.fullmatch(r"[A-Za-z0-9_]+", name), "TOML key")
            if type(value) in (int, bool, str) or isinstance(value, list) and all(type(x) is str for x in value):
                lines.append(name + " = " + json.dumps(value, ensure_ascii=False))
            else:
                require(isinstance(value, dict) or isinstance(value, list)
                        and all(isinstance(x, dict) for x in value), "TOML value")
        for name, value in table.items():
            section = prefix + name
            if isinstance(value, dict):
                lines.extend(["", "[" + section + "]"])
                emit(value, section + ".")
            elif isinstance(value, list) and value and isinstance(value[0], dict):
                for item in value:
                    lines.extend(["", "[[" + section + "]]"])
                    emit(item, section + ".")

    emit(document, "")
    raw = "\n".join(lines) + "\n"
    require(canonical(tomllib.loads(raw)) == canonical(document), "TOML round trip")
    return raw.encode()


def target_registry(source: dict, target: dict) -> tuple[dict, str]:
    entries = []
    enabled = []
    for key, row in sorted(source.items()):
        url = target["origins"][key] + "/mcp"
        entries.append({**row, "url": url})
        if key not in target["suspended"]:
            enabled.append({"app": key, "url": url, "binding": "MCP_PRODUCT_" + key.upper().replace("-", "_")})
    routes = canonical(enabled).decode() if target["suspended"] else "reviewed"
    return {"format": "admetos.mcp-definitions/v2", "products": entries}, routes


def policy_service(target: dict) -> str | None:
    if target["gateway"].get("policyTransport", "https") == "https":
        return None
    # Derived from the same target namespace as the gateway. No arbitrary
    # Worker names, destination URLs or consumer-selected entrypoints.
    return target["namespace"] + "-policy"


def variables(app: str, template: dict, target: dict, routes: str) -> dict:
    supplied = target["origins"]
    settings = target["gateway"]
    base = DEFAULTS.get(app, {})
    require(all(template.get(k) == v for k, v in base.items()), "source " + app + " settings")
    names = set(template) & set(ENDPOINTS)
    if app not in ADAPTERS:
        names.add("PUBLIC_URL")
    shape(template, names | SPECIAL.get(app, set()) | set(base), "source " + app + " variables")
    for key, (variable, owners) in LINKS.items():
        if app in owners:
            require(variable not in template, "optional service already enabled")
            if app in target["links"][key]:
                names.add(variable)
    values = {k: value for k, value in base.items() if k not in EXTERNAL.get(app, ())}
    values.update({k: supplied[app if k == "PUBLIC_URL" else ENDPOINTS[k]] for k in sorted(names)})
    if app == "mcp":
        if policy_service(target):
            values["MCP_POLICY_TRANSPORT"] = "service"
        metadata = settings["metadataCache"]
        values.update({
            "MCP_PROFILE": "enterprise", "MCP_BATCH_DISCOVERY": settings["batchDiscovery"],
            "MCP_GROUP_GRANTS": settings.get("groupGrants", "separate"),
            "MCP_TICKET_TOOLS": settings.get("ticketTools", "standard"),
            "MCP_DIRECTORY_ENCODING": settings.get("directoryEncoding", "json"),
            "MCP_METADATA_CACHE": canonical(metadata).decode() if isinstance(metadata, dict) else metadata,
            "MCP_SEARCH_VIEW": settings["searchView"],
            "MCP_BROWSER_ORIGINS": canonical(sorted(settings["browserOrigins"])).decode(),
            "MCP_ROUTES": routes, "MCP_CLIENT_ID": target["clientIds"]["mcp"],
        })
    elif app == "accounts":
        values.update({"MCP_ORIGIN": supplied["mcp"], "MCP_PUBLIC_RECHECK": settings["publicRecheck"],
                       "MCP_KEY_RECHECK": settings["keyRecheck"]})
    elif app == "web":
        values["CLIENT_ID"] = target["clientIds"]["web"]
    return values


def worker_configs(target: dict, apps: list[str], routes: str) -> dict:
    names = set(apps) | ADAPTERS
    templates = {p.parent.name for p in (SOURCE / "apps").glob("*/wrangler.toml")}
    require(templates == names, "Worker inventory")
    namespace = target["namespace"]
    services = {"admetos-" + name: namespace + "-" + name for name in names}
    prefix = "MCP_PRODUCT_"
    omit = {prefix + s.upper().replace("-", "_") for s in target["suspended"]}
    configs = {}
    for app in sorted(names):
        cfg = preflight.load(SOURCE, app)
        require(cfg.keys() <= WORKER_KEYS and cfg["name"] == "admetos-" + app, "Worker template")
        cfg.pop("env", None)
        cfg["name"] = services[cfg["name"]]
        cfg.update({"account_id": target["accountId"], "workers_dev": False, "preview_urls": False})
        cfg["vars"] = variables(app, cfg["vars"], target, routes)
        if "services" in cfg:
            bindings = []
            for binding in cfg["services"]:
                require(binding.keys() <= {"binding", "service", "entrypoint"}, "service binding fields")
                if app == "mcp" and binding["binding"] in omit:
                    continue
                require(binding["service"] in services, "unresolved service")
                bindings.append({**binding, "service": services[binding["service"]]})
            if app == "mcp" and (policy := policy_service(target)):
                bindings.append({"binding": "MCP_POLICY", "service": policy, "entrypoint": "McpPolicy"})
            cfg["services"] = bindings
        if app in target["databaseIds"]:
            db, = cfg["d1_databases"]
            shape(db, ("binding", "database_id", "database_name", "migrations_dir"), "D1 configuration")
            require(db["database_id"] == "REPLACE_WITH_D1_ID" and db["database_name"] == "admetos-" + app,
                    "source D1 template")
            db.update({"database_name": namespace + "-" + app, "database_id": target["databaseIds"][app]})
        else:
            require("d1_databases" not in cfg, "unreviewed database")
        if "durable_objects" in cfg:
            for port in cfg["durable_objects"]["bindings"]:
                shape(port, ("name", "class_name"), "nonlocal Durable Object")
        if app == "drive":
            require(cfg["r2_buckets"] == [{"binding": "FILES", "bucket_name": "admetos-drive"}], "bucket template")
            cfg["r2_buckets"][0]["bucket_name"] = namespace + "-drive"
        else:
            require("r2_buckets" not in cfg, "unreviewed bucket")
        if app == "events":
            q = cfg["queues"]
            shape(q, ("producers", "consumers"), "queue template")
            require(q["producers"] == [{"binding": "EVENTS_QUEUE", "queue": "admetos-events"}] and
                    [c["queue"] for c in q["consumers"]] == ["admetos-events", "admetos-events-dlq"] and
                    q["consumers"][0]["dead_letter_queue"] == "admetos-events-dlq" and
                    "dead_letter_queue" not in q["consumers"][1], "queue ownership")
            q["producers"][0]["queue"] = namespace + "-events"
            q["consumers"][0].update({"queue": namespace + "-events", "dead_letter_queue": namespace + "-events-dlq"})
            q["consumers"][1]["queue"] = namespace + "-events-dlq"
        else:
            require("queues" not in cfg, "unreviewed queue")
        configs[app] = cfg
    return configs


def bindings(gateway: dict) -> list[str]:
    slots = [row["binding"] for key in ["services", "d1_databases"] for row in gateway[key]]
    slots.extend(obj["name"] for obj in gateway["durable_objects"]["bindings"])
    require(len(slots) == len(set(slots)) and not set(slots).intersection(gateway["vars"]), "gateway binding names")
    return sorted(slots)


def paths(configs: dict) -> dict[str, bytes]:
    return {f"apps/{app}/wrangler.toml": toml(config) for app, config in configs.items()}


def check_rendered(root: Path, target: dict, configs: dict) -> dict:
    # Validate suspended Workers too. The ordinary route checker scopes
    # storage checks to active services, so compare all target identities.
    for app, cfg in configs.items():
        require(preflight.load(root, app) == cfg, "rendered configuration")
    identities = {**target["databaseIds"], **{w["app"]: w["databaseId"] for w in record_workers(target)}}
    rendered = {app: [db["database_id"] for db in cfg["d1_databases"]]
                for app, cfg in configs.items() if cfg.get("d1_databases")}
    require(rendered == {app: [ident] for app, ident in identities.items()} and
            len(set(identities.values())) == len(identities), "target database identities")
    pins = {row["app"]: row["artifactId"] for row in owner_workers(target)}
    report = preflight.inspect(root, False, target["suspended"], pins, policy_service(target))
    require(report["passed"] and report["configurationComplete"] and report["publicProducts"] == 0,
            "gateway preflight")
    require(report["distinctDatabases"] == len(identities.keys() - set(target["suspended"])),
            "active database coverage")
    return report
