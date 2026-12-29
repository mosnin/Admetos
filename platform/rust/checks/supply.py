"""Offline version check for this preview's lockfile using two public release catalogs.

No network access, builds, archive extraction, package-name queries or claims of
exploitability. Inputs are stationary, independently verified local catalog files.
This checks only the version forms used here. An unsupported range stops the run.
"""
from pathlib import Path
import argparse
import hashlib
import json
import re
import sys
import tarfile
import tomllib
import zipfile

ROOT = Path(__file__).resolve().parent.parent


def require(ok):
    if not ok:
        raise ValueError("Unexpected lock, range, metadata or archive")


def digest(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def number(raw):
    if raw == "0":
        return 0, 0, 0, 1
    # Only stable releases are in the lock, so a prerelease compares below
    # the release of that same triple. No two prereleases are compared here.
    m = re.fullmatch(r"([0-9]+)\.([0-9]+)\.([0-9]+)(?:-([a-zA-Z0-9.-]+))?", raw)
    require(m)
    return (*map(int, m.groups()[:3]), int(m[4] is None))


def matches(v, clause):
    terms = clause.split(",")
    results = []
    for term in terms:
        m = re.fullmatch(r"(>=|<|=|\^)?\s*(\S+)", term.strip())
        require(m)
        fixed = number(m[2])
        if m[1] == "=":
            require(fixed[-1] == 1)
            results.append(v == fixed)
        elif m[1] == ">=":
            results.append(v >= fixed)
        elif m[1] == "<":
            results.append(v < fixed)
        else:
            require(m[1] in (None, "^") and fixed[-1] == 1)
            major, minor, patch, _ = fixed
            prefix = 1 if major else 2 if minor else 3
            results.append(v >= fixed and v[:prefix] == fixed[:prefix])
    return all(results)


def check_interval(v, span):
    require(span["type"] == "SEMVER" and span["events"])
    start = None
    match = False
    for update in span["events"]:
        require(len(update) == 1)
        (event, value), = update.items()
        bound = number(value)
        if event == "introduced":
            require(start is None)
            start = bound
        else:
            require(start is not None and event in ("fixed", "last_affected", "limit"))
            upper = v <= bound if event == "last_affected" else v < bound
            match |= start <= v and upper
            start = None
    return match or start is not None and start <= v


def check_osv(path, locked):
    result = []
    with zipfile.ZipFile(path) as db:
        files = db.infolist()
        require(1000 <= len(files) <= 100_000 and len(set(db.namelist())) == len(files))
        require(sum(x.file_size for x in files) <= 500_000_000)
        for f in files:
            require(f.filename.endswith(".json") and 0 < f.file_size <= 4_000_000)
            entry = json.loads(db.read(f))
            if entry.get("withdrawn"):
                continue
            for rec in entry.get("affected", []):
                name = rec["package"]["name"]
                if name not in locked or rec["package"]["ecosystem"] != "crates.io":
                    continue
                ranges = rec.get("ranges", [])
                versions = rec.get("versions", [])
                require(ranges or versions)
                v = number(locked[name])
                hits = [check_interval(v, span) for span in ranges]
                hit = any(hits) or locked[name] in versions
                result.append((entry["id"], name, hit))
    require(result)
    return sorted(result)


def check_rustsec(path, locked):
    result = []
    with tarfile.open(path, mode="r|gz") as db:
        for i, row in enumerate(db):
            require(i < 100_000)
            item = re.fullmatch(r"[^/]+/crates/([^/]+)/(RUSTSEC-\d{4}-\d{4})\.md", row.name)
            if not item or item[1] not in locked:
                continue
            require(row.isreg() and 0 < row.size <= 1_000_000)
            text = db.extractfile(row).read().decode()
            spec = re.search(r"```toml\s*([\s\S]+?)\n```", text)
            require(spec)
            data = tomllib.loads(spec[1])
            adv = data["advisory"]
            require(adv["package"] == item[1] and adv["id"] == item[2])
            if adv.get("withdrawn"):
                continue
            v = number(locked[item[1]])
            rules = data["versions"]
            require(rules.keys() <= {"patched", "unaffected"})
            safe = [matches(v, rule) for group in rules.values() for rule in group]
            result.append((adv["id"], adv["package"], not any(safe)))
    require(result)
    return sorted(result)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("osv", type=Path)
    parser.add_argument("rustsec", type=Path)
    args = parser.parse_args()
    lockfile = ROOT / "Cargo.lock"
    lock = tomllib.loads(lockfile.read_text())["package"]
    packages = {}
    for item in lock:
        if "source" not in item:
            require(item["name"] in {"admetos-geometry", "admetos-sdk", "field-notes-host"})
            continue
        require(item["source"] == "registry+https://github.com/rust-lang/crates.io-index")
        require(re.fullmatch("[0-9a-f]{64}", item["checksum"]))
        require(item["name"] not in packages and number(item["version"])[-1] == 1)
        packages[item["name"]] = item["version"]
    osv = check_osv(args.osv, packages)
    rustsec = check_rustsec(args.rustsec, packages)
    hits = sorted(set((i, n) for i, n, hit in osv + rustsec if hit))
    print(json.dumps(dict(format=1, lock=digest(lockfile), versions=packages, hits=hits,
                          osv=dict(sha256=digest(args.osv), comparisons=osv),
                          rustsec=dict(sha256=digest(args.rustsec), comparisons=rustsec)),
                     sort_keys=True, indent=2))
    return int(bool(hits))


if __name__ == "__main__":
    sys.exit(main())
