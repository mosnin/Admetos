"""Validate the exact public Rust source list independently of the renderer.

Default mode requires a trusted Git checkout. Candidate mode prints changed
paths and a digest for review. Neither mode edits a manifest or an input.
"""
import argparse
from hashlib import sha256
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
PLATFORM = HERE.parents[1]
RELEASE = "0.1.0-preview.2"
ARCHITECTURE = "1.27"
NATIVE_FILES = 174
RUST_DIGEST = "94c926758e2fcd437a9d6a784a7a63c19315b60a1350980905e5773a07ce3245"


def require(valid, message):
    if not valid:
        raise ValueError(message)


def fixed(parent, relative):
    item = parent / relative
    require(item.is_relative_to(parent) and item.resolve(strict=True) == item and item.is_file(), "Bad source")
    require(item.stat().st_size <= 4 * 1024**2, "Unexpected size")
    return item.read_bytes()


def names():
    raw = fixed(HERE, "native-files.txt").decode("utf-8")
    result = raw.splitlines()
    require(len(result) == NATIVE_FILES and result == sorted(set(result)), "Bad file list")
    require(raw == "".join(name + "\n" for name in result), "Unrecognized line endings")
    return ["rust/" + name for name in result]


def fingerprint(files):
    text = "".join(f"{sha256(files[key]).hexdigest()}  ./{key[5:]}\n" for key in sorted(files))
    return sha256(text.encode()).hexdigest()


def native(platform):
    # Only paths in the reviewed list can enter the handbook. This path
    # works for extracted source bundles and requires no Git installation.
    files = {key: fixed(platform, key) for key in names()}
    require(fingerprint(files) == RUST_DIGEST, "Native file inventory changed")
    return files


def checkout(candidate):
    paths = subprocess.check_output(["git", "ls-files", "-z", "--cached", "--", "rust"], cwd=PLATFORM)
    tracked = paths.decode("utf-8").removesuffix("\0").split("\0")
    require(tracked == sorted(set(tracked)) and all(key.startswith("rust/") for key in tracked),
            "Resolve the tracked files before comparison")
    expected = names()
    if candidate:
        for key in sorted(set(tracked) ^ set(expected)):
            print("+" if key in tracked else "-", key)
        files = {key: fixed(PLATFORM, key) for key in tracked}
    else:
        require(tracked == expected, "A tracked source is missing or the handbook includes an extra source")
        files = native(PLATFORM)
    print(len(files), "Rust files", fingerprint(files))


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    cli.add_argument("--candidate", action="store_true", help="Print a proposed digest for the tracked tree")
    checkout(cli.parse_args().candidate)
