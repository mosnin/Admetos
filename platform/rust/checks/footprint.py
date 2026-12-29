"""Check native Cargo features for the documented build profiles.

Use a trusted checkout and Cargo installation. This compares Cargo's view of
normal and build edges. It does not inspect machine code, linked system
libraries, the host runtime or applications outside these workspaces.
"""
import argparse
from collections import defaultdict
import json
from pathlib import Path
import re
import subprocess
import tomllib

ROOT = Path(__file__).resolve().parents[1]
PIN = ROOT / "inventory/footprint-1.26.json"
LINUX = "x86_64-unknown-linux-gnu"
ARM = "aarch64-unknown-linux-gnu"
SDK = "admetos-sdk"
GEOMETRY = "admetos-geometry"
DESK = "admetos-job-desk"
NOTES = "field-notes-host"
TARGETS = [(LINUX, pkg) for pkg in (GEOMETRY, SDK, DESK, NOTES)] + [
    (ARM, SDK), ("thumbv7em-none-eabihf", GEOMETRY), ("wasm32-unknown-unknown", GEOMETRY)]


def check(ok, message):
    if not ok:
        raise ValueError(message)


def check_lock(manifest):
    lock = tomllib.loads(manifest.with_name("Cargo.lock").read_text(encoding="utf-8"))
    pins = {}
    for row in lock["package"]:
        check(row["name"] not in pins, "Review multiple versions of one package")
        pins[row["name"]] = row["version"]
    return pins


def inspect(target, package):
    manifest = (ROOT / "starter" if package == DESK else ROOT) / "Cargo.toml"
    pins = check_lock(manifest)
    command = ["cargo", "tree", "--manifest-path", str(manifest), "--frozen",
               "--target", target, "--package", package, "--edges", "normal,build",
               "--color", "never", "--prefix", "depth", "--format", "{p}|{f}"]
    output = subprocess.check_output(command, cwd=ROOT, timeout=120).decode("utf-8")
    chain = []
    graph = defaultdict(set)
    features = defaultdict(set)
    for index, line in enumerate(output.splitlines()):
        left, sep, right = line.removesuffix(" (*)").rpartition("|")
        item = re.fullmatch(r"(\d+)([a-z][a-z0-9_-]*) v([^ ]+)(?: \(.*\))?", left)
        check(item and sep, "Unexpected Cargo tree format")
        depth, name, version = int(item[1]), item[2], item[3]
        check(depth <= len(chain) and (depth > 0 or (index == 0 and name == package)),
              "Unexpected Cargo tree order")
        check(pins.get(name) == version, "Unexpected package version")
        if depth:
            graph[chain[depth - 1]].add(name)
        chain[depth:] = [name]
        names = right.split(",") if right else []
        check(all(re.fullmatch(r"[a-zA-Z0-9_+.-]+", n) for n in names), "Unexpected feature")
        features[name].update(names)
    check(package in features, "Missing build root")
    if package == GEOMETRY:
        check(len(features) == 1 and not features[GEOMETRY], "Review geometry dependencies")
    else:
        check(features.get("base64") == {"alloc", "std"}, "Review decoder feature selection")
        check(("libsqlite3-sys" in features) == (package == NOTES), "Review native database boundary")
    result = {k: dict(features=sorted(v), dependencies=sorted(graph[k]), version=pins[k])
              for k, v in features.items()}
    print(target, package, len(result), "packages", sum(map(len, graph.values())), "edges")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--candidate", type=Path, help="Create a comparison file at a new path")
    args = parser.parse_args()
    profiles = {target + "/" + package: inspect(target, package) for target, package in TARGETS}
    check(profiles[LINUX + "/" + SDK] | {
        k: v for k, v in profiles[LINUX + "/" + DESK].items() if k == DESK
    } == profiles[LINUX + "/" + DESK], "Review the starter dependency profile")
    data = dict(format=1, edges=["normal", "build"], profiles=profiles)
    content = (json.dumps(data, indent=2, sort_keys=True) + "\n").encode("ascii")
    if args.candidate:
        with args.candidate.open("xb") as stream:
            stream.write(content)
    else:
        check(content == PIN.read_bytes(), "Review changes to the native build profiles")
        print("Native build profiles agree.")


if __name__ == "__main__":
    main()
