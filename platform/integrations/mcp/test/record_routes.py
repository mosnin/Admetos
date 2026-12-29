"""All activation choices in the synthetic 8+12 target. No network or deployment."""
from hashlib import sha256
import json
from pathlib import Path
from struct import Struct
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from target_records import fixture, preflight
from target import inputs, records, workers


def main():
    target = fixture()
    apps = inputs.products()
    rows = inputs.record_workers(target)
    assert len(apps) == 8 and len(rows) == 12
    source = preflight.definitions(inputs.SOURCE)
    base, _ = workers.target_registry(source, target)
    registry = records.generate(target, base)["combined"]
    products = {p["app"]: p for p in registry["products"]}
    order = [*apps, *(r["app"] for r in rows)]
    assert set(products) == set(order) and len(products) == len(order)
    generated = {r["app"]: records.config(target, r) for r in rows}
    indexes = {name: 1 << i for i, name in enumerate(order)}
    costs = {name: len(products[name]["tools"]) for name in order}
    bindings = {k: "MCP_PRODUCT_" + k.upper().replace("-", "_") for k in order}
    owners = {bindings[k]: k for k in order}
    endpoints = {**target["origins"], **{r["app"]: r["origin"] for r in rows}}
    prefix = target["namespace"] + "-"
    expected = {
        k: {"binding": bindings[k], "app": k, "url": endpoints[k] + "/mcp"} for k in order
    }
    # Only eight bits change the existing service bindings. Compile
    # those exactly once per subset, then try every owner activation.
    original = []
    for n in range(1 << len(apps)):
        skip = [name for name in apps if not n & indexes[name]]
        trial = {**target, "suspended": skip}
        _, routes = workers.target_registry(source, trial)
        cfg = workers.worker_configs(trial, apps, routes)["mcp"]
        original.append((skip, cfg["services"]))
    digest = sha256()
    pack = Struct("<IIIH").pack
    total = links = visible = 0
    full = (1 << len(order)) - 1
    for extra in range(1 << len(rows)):
        choices = [{**r, "enabled": bool(extra & (1 << i))} for i, r in enumerate(rows)]
        for builtin, (skip, services) in enumerate(original):
            mask = builtin | (extra << len(apps))
            cfg = {"vars": {}, "services": services.copy()}
            paused = records.activate(registry, {"mcp": cfg, **generated}, skip, choices)
            raw = cfg["vars"]["MCP_ROUTES"]
            assert (raw == "reviewed") == (mask == full)
            routes = preflight.configured_routes(raw, products)
            live = sum(indexes[k] for k in routes)
            bound = 0
            retained = set()
            for port in cfg["services"]:
                b = port["binding"]
                if b in ("MCP_ACCOUNTS", "MCP_EVENTS"):
                    retained.add(b)
                    continue
                name = owners[b]
                assert port == {"binding": b, "service": prefix + name} and not (bound & indexes[name])
                bound |= indexes[name]
            assert len(retained) == 2 and len(cfg["services"]) == len(routes) + 2
            assert mask == live == bound == full ^ sum(indexes[k] for k in paused)
            assert all(row == expected[k] for k, row in routes.items())
            tools = sum(costs[k] for k in routes)
            digest.update(pack(mask, live, bound, tools))
            total += 1
            links += len(routes)
            visible += tools
    print("MCP_RECORD_ROUTES " + json.dumps(dict(cases=total, links=links, tools=visible, columns=[costs[k] for k in order],
                                                digest=digest.hexdigest(), deployed=False), separators=(",", ":")))


if __name__ == "__main__":
    main()
