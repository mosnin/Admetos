"""Read-only check of a prepared Cargo directory source for Admetos Rust 0.1.0-preview.2.

Use Python 3.11+ on a trusted, static Linux filesystem. Authenticate this script
and the SDK independently. The program reads the two lockfiles and a local copy
of the dependency tree. It never invokes Cargo or executes any dependency.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import stat
import sys
import tomllib

RUST = Path(__file__).resolve().parents[2] / "rust"
LOCKS = {
    "Cargo.lock": ("b4a5891f1930ffebbd644bfbeb36c75483ffa271d1e6642e3b6bede4e823f3d9", 72),
    "starter/Cargo.lock": ("276029eddcb2c5b9c76cc91c72af584844d4015055964a8f509b93815d715c24", 54),
}
# Digest of each complete, sorted file list, including Cargo's own metadata.
TREES = {
    "bf100145b266d13b549b0242492369071567667042b2143e34a309e1e2ac3563": ("1.101.0", 3776, 50441768),
    "089f8344b5db63263bb3e92356b43ca50dc20737568981c24d09736c5c961ed9": ("1.89.0", 3777, 50431072),
}
FOLDERS = "1874101e8af0d31162045a1c13da5d42f95740f8b70cfad435c9216080eae2fc"
MAX_FILE = 12 * 1024 * 1024
MAX_BYTES = 52 * 1024 * 1024
SOURCE = "registry+https://github.com/rust-lang/crates.io-index"


def require(ok, description):
    if not ok:
        raise ValueError(description)


def sha(data):
    return hashlib.sha256(data).hexdigest()


def directory(root):
    require(root.absolute() == root.resolve(strict=True) and stat.S_ISDIR(root.lstat().st_mode),
            "Use a physical directory with no links or parent traversal")


def check_size(info, maximum):
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and 0 <= info.st_size <= maximum,
            "Unexpected file type, link count or size")


def file_hash(path):
    check_size(path.lstat(), MAX_FILE)
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def dependencies():
    packages = {}
    for label, (pin, count) in LOCKS.items():
        path = RUST / label
        check_size(path.lstat(), 65536)
        raw = path.read_bytes()
        require(sha(raw) == pin, "Different lockfile")
        selected = {}
        for row in tomllib.loads(raw.decode())["package"]:
            if "source" not in row:
                continue
            key = row["name"] + "-" + row["version"]
            checksum = row["checksum"]
            require(row["source"] == SOURCE and re.fullmatch(r"[-+.0-9A-Za-z_]+", key)
                    and re.fullmatch(r"[a-f0-9]{64}", checksum)
                    and key not in selected and packages.setdefault(key, checksum) == checksum,
                    "Inconsistent source or version")
            selected[key] = checksum
        require(len(selected) == count, "Different package population")
    require(len(packages) == 72, "Unexpected dependency set")
    return packages


def inspect(root, packages):
    directory(root)
    files = {}
    folders = []
    size = 0
    pending = [root]
    while pending:
        parent = pending.pop()
        for path in parent.iterdir():
            relative = path.relative_to(root)
            key = relative.as_posix()
            require(relative.parts[0] in packages and len(key) <= 240 and len(relative.parts) <= 24
                    and re.fullmatch(r"[-A-Za-z0-9.@_+/]+", key), "Unexpected source path")
            info = path.lstat()
            if stat.S_ISDIR(info.st_mode):
                require(len(folders) < 711, "Too many directories")
                folders.append(key)
                pending.append(path)
                continue
            check_size(info, MAX_FILE)
            size += info.st_size
            require(size <= MAX_BYTES and len(files) < 3777, "Directory exceeds the review bounds")
            files[key] = file_hash(path)
    layout = sha(("".join(s+"\n" for s in sorted(folders))).encode("ascii"))
    require(layout == FOLDERS, "Unexpected directory layout")
    listing = "".join(f"{value}  ./{key}\n" for key, value in sorted(files.items()))
    fingerprint = sha(listing.encode("ascii"))
    require(fingerprint in TREES, "Directory differs from both reviewed materializations")
    version, members, total = TREES[fingerprint]
    require(len(files) == members and size == total, "Tree size mismatch")
    return dict(vendorLayout=version, files=members, bytes=size, digest=fingerprint,
                packages=len(packages), starter=LOCKS["starter/Cargo.lock"][1])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path, help="Directory produced by cargo vendor --versioned-dirs")
    parser.add_argument("--archives", type=Path, help="Optional directory containing the original .crate files")
    args = parser.parse_args()
    packages = dependencies()
    report = inspect(args.registry, packages)
    if args.archives is not None:
        directory(args.archives)
        for key, checksum in packages.items():
            require(file_hash(args.archives / (key + ".crate")) == checksum, "Unexpected crate archive")
        report["archives"] = len(packages)
    print(json.dumps(report, sort_keys=True))


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        sys.exit(f"Refused. {error}")
    except (RuntimeError, OSError, LookupError):
        sys.exit("Refused. Incomplete or unreadable inputs.")
