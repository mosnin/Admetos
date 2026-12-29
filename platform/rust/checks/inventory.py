"""Rebuild two CycloneDX 1.6 inventories from frozen Cargo metadata and locks.

Covers the whole resolution, including conditional, build and test dependencies.
Run with Python 3.11+ on a trusted, verified checkout. No dependency is built.
"""

import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[1]
REGISTRY = "registry+https://github.com/rust-lang/crates.io-index"
PROJECTS = {
    "sdk": (ROOT, {"admetos-geometry", "admetos-sdk", "field-notes-host"}),
    "starter": (ROOT / "starter", {"admetos-job-desk"}),
}


def check(test, why):
    if not test:
        raise ValueError(why)


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def prop(key, value):
    return {"name": "admetos:cargo:" + key, "value": value}


def pin(p):
    return p["name"], p["version"]


def component(row, pkg, node):
    name, version = pin(row)
    check(pin(pkg) == pin(row) and row.get("source") == pkg["source"], "Package identity")
    check(re.fullmatch(r"[a-z0-9_-]+", name), "Unexpected package name")
    kinds = {k for t in pkg["targets"] for k in t["kind"]}
    props = [prop("features", ",".join(sorted(node["features"]))),
             prop("build-script", str("custom-build" in kinds).lower()),
             prop("procedural-macro", str("proc-macro" in kinds).lower())]
    result = {"type": "application" if "bin" in kinds else "library",
              "name": name, "version": version, "properties": props}
    if "source" in row:
        check(row["source"] == REGISTRY and re.fullmatch(r"[0-9a-f]{64}", row["checksum"]),
              "Unrecognized registry or checksum")
        check(pkg["license"] and not pkg["license_file"], "Review the declaration for " + name)
        license_id = pkg["license"]
        props.append(prop("declared-license", license_id))
        # The old Cargo spelling of this exact alternative predates SPDX expressions.
        if license_id == "MIT/Apache-2.0":
            license_id = "MIT OR Apache-2.0"
        url = f"pkg:cargo/{name}@{version}"
        result.update({"bom-ref": url, "purl": url, "licenses": [{"expression": license_id}],
                       "hashes": [{"alg": "SHA-256", "content": row["checksum"]}]})
    else:
        check(pkg["publish"] == [], "Review publication settings")
        result["bom-ref"] = f"local/{name}@{version}"
    return result


def derive(profile, metadata):
    project, members = PROJECTS[profile]
    lock = project / "Cargo.lock"
    source = tomllib.loads(lock.read_text(encoding="utf-8"))
    check(source["version"] == 4, "Unexpected Cargo lock version")
    # This preview has one version per name. Never coalesce new duplicate versions.
    locked = {s["name"]: s for s in source["package"]}
    check(len(locked) == len(source["package"]), "Review multiple versions of a dependency")
    packages = metadata["packages"]
    nodes = metadata["resolve"]["nodes"]
    keys = {p["id"]: p["name"] for p in packages}
    graph = {keys[v["id"]]: v for v in nodes}
    check(len(locked) == len(packages) == len(nodes) == len(keys) and graph.keys() == locked.keys(),
          "Incomplete resolution")
    check({keys[t] for t in metadata["workspace_members"]} == members, "Wrong workspace")
    products = {}
    for p in packages:
        name = p["name"]
        products[name] = component(locked[name], p, graph[name])
    ids = {k: v["bom-ref"] for k, v in products.items()}
    check(set(ids) == set(locked), "Component mismatch")
    root = "local/" + profile + "-workspace"
    edges = [dict(ref=root, dependsOn=sorted(ids[m] for m in members))]
    for name, page in sorted(graph.items()):
        targets = sorted(keys[v] for v in page["dependencies"])
        check(targets == sorted(locked[name].get("dependencies", [])), "Changed edges for " + name)
        edges.append(dict(ref=ids[name], dependsOn=sorted(ids[m] for m in targets)))
    package = {"type": "application", "bom-ref": root, "name": "admetos-" + profile + "-workspace",
               "version": locked["admetos-sdk"]["version"],
               "properties": [prop("scope", "complete locked resolution"), prop("lock-sha256", digest(lock))]}
    report = {"bomFormat": "CycloneDX", "specVersion": "1.6", "version": 1,
              "metadata": {"component": package}, "dependencies": edges,
              "components": [products[k] for k in sorted(products)]}
    archives = {pin(p): p["checksum"] for p in locked.values() if "source" in p}
    n = sum(len(r["dependsOn"]) for r in edges[1:])
    print(profile, len(products), "components,", len(archives), "registry packages,", n, "package edges")
    return (json.dumps(report, ensure_ascii=True, sort_keys=True, indent=2) + "\n").encode(), archives


def archives_in(folder, archives):
    for (name, version), value in archives.items():
        filename = f"{name}-{version}.crate"
        file = folder / filename
        check(file.is_file() and not file.is_symlink() and digest(file) == value,
              "Missing or changed registry input " + filename)
    print(len(archives), "registry archives verified against Cargo.lock")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", type=Path, help="Create a new directory instead of comparing the shipped inventory")
    parser.add_argument("--cache", type=Path, help="Check original .crate files in one registry cache directory")
    args = parser.parse_args()
    reports, known = {}, {}
    for project, (folder, _) in PROJECTS.items():
        raw = subprocess.check_output(
            ["cargo", "metadata", "--frozen", "--format-version", "1"], cwd=folder, timeout=120)
        report, packages = derive(project, json.loads(raw))
        if project == "sdk":
            known = packages
        else:
            check(packages.items() <= known.items(), "New starter dependency or checksum")
        reports[project + ".cdx.json"] = report
    if args.cache:
        archives_in(args.cache, known)
    if args.write:
        args.write.mkdir(mode=0o700)
        for name, report in reports.items():
            with (args.write / name).open("xb") as destination:
                destination.write(report)
    else:
        for name, report in reports.items():
            check((ROOT / "inventory" / name).read_bytes() == report, "Inventory changed for " + name)
    print("Complete locked dependency graphs agree.")


if __name__ == "__main__":
    main()
