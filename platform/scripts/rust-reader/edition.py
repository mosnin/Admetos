"""Validate the exact public Rust source list independently of the renderer.

Default mode requires a trusted Git checkout. Candidate mode prints changed
paths and a digest for review. Neither mode edits a manifest or an input.
"""
import argparse
from dataclasses import dataclass
from hashlib import sha256
import json
from pathlib import Path
import subprocess

HERE = Path(__file__).resolve().parent
PLATFORM = HERE.parents[1]
RELEASE = "0.1.0-preview.2"
ARCHITECTURE = "1.27"
NATIVE_FILES = 174
RUST_DIGEST = "94c926758e2fcd437a9d6a784a7a63c19315b60a1350980905e5773a07ce3245"


@dataclass(frozen=True)
class Reference:
    line: str
    docs: str
    schemas: str
    inputs: str


# The kit takes both complete Git trees. The offline handbook can also
# build without Git, using just the same four public reference documents.
REFERENCES = {
    "0.10.0": Reference("primary", "766a27bc7e6d74544392152d411994c6c9dfa9f0",
                        "558faa4cb45d42eddb119d9529b5576bc825333d",
                        "05b9a63020e2e324d30aad8959468d0da1faddcdaa6de414eb08516993e66862"),
    "0.10.0-rc.1": Reference("launch", "d0bb85fa37c712a787e4383d40160c3f5fd40e07",
                             "4bc784f7bccbff8a165faa6806f79d7ddea1edf9",
                             "1dcd23aa19bc9efcb82cd16452cdcacf8104bf58fcc05ceb6a8b4c92a2f87e2d"),
}
DOCUMENTS = tuple("docs/sdk/v1/" + name for name in ("README.md", "api.json", "interop.json", "python-api.json"))


def reference(files):
    version = json.loads(files["docs/sdk/v1/api.json"])["packages"]["@admetos/sdk"]["version"]
    require(version in REFERENCES, "Review the application release")
    ref = REFERENCES[version]
    text = "".join(f"{sha256(files[k]).hexdigest()}  {k}\n" for k in DOCUMENTS)
    require(sha256(text.encode()).hexdigest() == ref.inputs, "Mixed or changed application documents")
    return ref.line, version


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
