"""Pack the three reviewed SDK projects and check every member before installation.

Run from the platform tree after build:packages and the API checks. This assumes
a trusted, stationary local build and toolchain. It never extracts an archive.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import tarfile
import tempfile

ROOT = Path(__file__).resolve().parents[1]
NAMES = ("contracts", "sdk", "conformance")
MAX_FILE = 4 * 1024 * 1024
MAX_PACK = 32 * 1024 * 1024


def require(ok, message):
    if not ok:
        raise ValueError(message)


def distinct(pairs):
    result = dict(pairs)
    require(len(result) == len(pairs), "Duplicate package metadata")
    return result


def source(path):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_FILE, "Unexpected build file")
    require(path.resolve(strict=True) == path, "Symlink in build path")
    return path.read_bytes()


def metadata(path):
    return json.loads(source(path), object_pairs_hook=distinct)


def encode(obj):
    return json.dumps(obj, indent=2, ensure_ascii=False, allow_nan=False).encode("utf-8")


def published(folder, api):
    """Derive the intended export, without accepting any data from the tarball."""
    part = folder.name
    package = metadata(folder / "package.json")
    name = "@admetos/" + part
    version = api["version"]
    require(package["name"] == name and package["version"] == version and
            re.fullmatch(r"\d+\.\d+\.\d+(?:-rc\.\d+)?", version), "Unexpected SDK release")
    require(set(package["scripts"]) <= {"test", "typecheck", "build", "schemas"}, "Unexpected package script")
    package["scripts"] = package.pop("scripts")
    config = package["publishConfig"]
    for field in ("bin", "exports"):
        if field in config:
            package[field] = config.pop(field)
    require(config == {"registry": "https://npm.pkg.github.com"}, "Review changed publication configuration")
    require(package.get("bin", {}) == api["bin"], "Changed binary entry points")
    require(not ({"devDependencies", "optionalDependencies", "peerDependencies",
                  "bundledDependencies", "bundleDependencies"} & package.keys()), "Review new dependency field")
    dependencies = package["dependencies"]
    # Match the explicit pack hook, independently of the order pnpm uses.
    links = {"@admetos/" + k for k in NAMES[:NAMES.index(part)]}
    require({k for k, v in dependencies.items() if v == "workspace:*"} == links, "Review workspace dependencies")
    require(set(dependencies) - links == ({"zod"} if part == "contracts" else {"zod", "jose"}),
            "Review external dependencies")
    ordered = sorted(set(dependencies) - links) + sorted(links)
    package["dependencies"] = {k: version if k in links else dependencies[k] for k in ordered}
    return encode(package)


def plan(part, api, templates):
    folder = ROOT / "packages" / part
    expected = {"package.json": (published(folder, api), 0o644)}
    members = ["README.md", "LICENSE"]
    for decl in api["declarations"]:
        require(decl.endswith(".d.ts"), "Unexpected declaration")
        members.extend(["dist/" + decl, "dist/" + decl.removesuffix(".d.ts") + ".js"])
    if part == "conformance":
        members.extend("templates/" + name for name in templates)
    executables = {p.removeprefix("./") for p in api["bin"].values()}
    require(executables <= set(members), "Missing CLI")
    for path in members:
        require(path not in expected and all(re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9_.-]*", component)
                                             for component in path.split("/")), "Unexpected SDK path")
        expected[path] = (source(folder / path), 0o755 if path in executables else 0o644)
    require(len({n.casefold() for n in expected}) == len(expected), "Ambiguous SDK paths")
    return expected


def verify(path, expected):
    require(path.is_file() and not path.is_symlink() and path.stat().st_size <= MAX_PACK, "Missing SDK tarball")
    seen = set()
    with tarfile.open(path, "r:gz") as archive:
        for entry in archive:
            name = entry.name.removeprefix("package/")
            require(entry.name == "package/" + name and name in expected and name not in seen,
                    "Unexpected or duplicate SDK member")
            body, mode = expected[name]
            require(entry.type == tarfile.REGTYPE and not entry.sparse and entry.mode == mode and
                    entry.size == len(body), "SDK member type, mode or size changed")
            with archive.extractfile(entry) as data:
                require(data.read(MAX_FILE + 1) == body, "SDK member differs from the build " + name)
            seen.add(name)
    require(seen == set(expected), "Incomplete SDK tarball")
    return hashlib.sha256(path.read_bytes()).hexdigest()


def pack(out, check_only):
    inventory = metadata(ROOT / "docs/sdk/v1/api.json")["packages"]
    require(set(inventory) == {"@admetos/" + part for part in NAMES} and
            len({spec["version"] for spec in inventory.values()}) == 1, "Release versions disagree")
    template_list = """
      import { templateFiles } from './packages/conformance/dist/project.js';
      console.log(JSON.stringify([...templateFiles('notes'), ...templateFiles('read'), 'notes/tsconfig.json']));
    """
    templates = json.loads(subprocess.check_output(
        ["node", "--input-type=module", "--eval", template_list], cwd=ROOT))
    builds = {}
    for part in NAMES:
        api = inventory["@admetos/" + part]
        files = plan(part, api, templates)
        builds[f"admetos-{part}-{api['version']}.tgz"] = (part, files)

    if check_only:
        require(out.is_dir() and not out.is_symlink(), "Missing package directory")
        require({p.name for p in out.iterdir()} - {"vendor"} == set(builds), "Unexpected package inventory")
        for name, (_, files) in builds.items():
            print(verify(out / name, files), name)
        return

    require(not out.exists() and not out.is_symlink(), "Choose a new package directory")
    # Run without lifecycle hooks. The explicit beforePacking hook applies only
    # here, leaving normal installs, existing lockfiles and projects untouched.
    hook = ROOT / "scripts/sdk-dependency-order.cjs"
    with tempfile.TemporaryDirectory(dir=out.parent) as staging:
        for attempt in ("first", "repeat"):
            directory = Path(staging) / attempt
            directory.mkdir()
            for name, (part, files) in builds.items():
                subprocess.run([
                    "pnpm", "--config.ignore-scripts=true", "--config.ignore-pnpmfile=false",
                    "--config.pnpmfile=" + str(hook), "pack", "--pack-destination", str(directory)
                ], cwd=ROOT / "packages" / part, check=True)
                verify(directory / name, files)
            require(set(builds) == {f.name for f in directory.iterdir()}, "Unexpected pack output")
        first = Path(staging) / "first"
        for name, (_, files) in builds.items():
            checksum = verify(first / name, files)
            require(checksum == verify(directory / name, files), "Non-reproducible SDK tarball " + name)
            print(checksum, name, len(files), "members verified twice")
        out.mkdir()
        for name in builds:
            (first / name).rename(out / name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--check", action="store_true", help="Check an existing packs directory without building")
    parser.add_argument("directory", type=Path)
    args = parser.parse_args()
    pack(args.directory.absolute(), args.check)
