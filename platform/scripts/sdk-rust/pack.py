"""Create or compare a deterministic, source-only Rust kit from a trusted Git HEAD.

No Cargo, package install, code generation, network access or unpacking.
Verify only against an independently authenticated checkout at the same commit.
"""
import argparse
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
from zipfile import ZipFile, ZipInfo

HERE = Path(__file__).resolve().parent
PLATFORM = HERE.parents[1]
sys.path.insert(0, str(PLATFORM / "scripts/rust-reader"))
from edition import ARCHITECTURE, RELEASE, RUST_DIGEST, fingerprint, names, require

# The two existing platform lines have different contracts and scopes.
# Compare complete reviewed Git trees before including the references.
REFERENCES = {
    "0.10.0": ("primary", "766a27bc7e6d74544392152d411994c6c9dfa9f0",
               "558faa4cb45d42eddb119d9529b5576bc825333d"),
    "0.10.0-rc.1": ("launch", "d0bb85fa37c712a787e4383d40160c3f5fd40e07",
                    "4bc784f7bccbff8a165faa6806f79d7ddea1edf9"),
}
DECISIONS = ["0079-application-sdk", "0080-gateway-approval-continuity",
             "0081-native-application-sdk", "0082-assigned-reads"]
TOOLS = ["review.sh", "tutorial.py", "check_mirror.py", "test_mirror.py", "compare_queue.mjs", "offline.toml"]
GUIDES = ["README.md", "adoption-1.26.md", "interfaces-1.26.md", "operations-1.26.md",
          "migration-1.27.md", "capacity-1.27.md", "verification-1.27.md"] + [
    f"{guide}-{revision}.md" for guide in ("first-read", "offline", "architecture")
    for revision in ("1.26", "1.27")
]
META = "scripts/sdk-rust/kit-readme.txt"
LIMIT = 32 * 1024**2


def git(*args, stdin=b""):
    return subprocess.check_output(["git", "--no-replace-objects", *args], input=stdin, timeout=90,
                                   cwd=PLATFORM.parent, env={**os.environ, "GIT_NO_LAZY_FETCH": "1"})


def identify(commit, name):
    return git("rev-parse", "--verify", commit + ":platform/" + name).decode("ascii").strip()


def contents(commit):
    paths = ["rust", "docs/sdk/v1", "schemas", META]
    paths += ["docs/adr/" + name + ".md" for name in DECISIONS]
    paths += ["docs/sdk/rust/" + name for name in GUIDES]
    paths += ["scripts/sdk-rust/" + name for name in TOOLS]
    listing = git("ls-tree", "-rlz", commit + ":platform", "--", *paths)
    objects = {}
    for line in listing.removesuffix(b"\0").split(b"\0"):
        detail, key = line.split(b"\t")
        mode, kind, oid, length = detail.split()
        name = key.decode("ascii")
        require(mode in {b"100644", b"100755"} and kind == b"blob", "Expected regular files")
        require(re.fullmatch(r"[A-Za-z0-9._/-]+", name) and not name.startswith("/")
                and all(part not in ("", ".", "..") for part in name.split("/")), "Review the path")
        require(name not in objects and int(length) <= 4 * 1024**2, "Unexpected source")
        objects[name] = (oid, int(length))
    require(set(paths[3:]) <= objects.keys(), "Missing release document or tool")
    require([k for k in objects if k.startswith("rust/")] == names(), "Different Rust source list")
    require(len(objects) == len({key.lower() for key in objects}), "Case-insensitive name conflict")
    require(sum(size for _, size in objects.values()) <= LIMIT, "Review the release size")
    batch = b"".join(oid + b"\n" for oid, _ in objects.values())
    stream = BytesIO(git("cat-file", "--batch", stdin=batch))
    files = {}
    for key, (oid, size) in objects.items():
        require(stream.readline().split() == [oid, b"blob", str(size).encode()], "Unknown blob")
        data = stream.read(size)
        require(len(data) == size and stream.read(1) == b"\n", "Incomplete blob")
        files[key] = data
    require(not stream.read(1), "Unexpected trailing content")
    return files


def render(commit):
    package = json.loads(git("show", commit + ":platform/packages/sdk/package.json"))
    require(package.get("name") == "@admetos/sdk" and package["version"] in REFERENCES,
            "Review the reference release")
    version = package["version"]
    line, docs, schemas = REFERENCES[version]
    require(identify(commit, "docs/sdk/v1") == docs and identify(commit, "schemas") == schemas,
            "Review the application documents and schema snapshots")
    files = contents(commit)
    rust = {key: data for key, data in files.items() if key.startswith("rust/")}
    require(fingerprint(rust) == RUST_DIGEST, "Review the native tree")
    root = "admetos-rust-" + RELEASE + "-" + line
    intro = files.pop(META).decode("utf-8")
    for key, value in [("RELEASE", RELEASE), ("REVISION", ARCHITECTURE), ("LINE", line), ("TYPESCRIPT", version)]:
        require("@" + key + "@" in intro, "Incomplete kit readme")
        intro = intro.replace("@" + key + "@", value)
    source = {
        "architecture": ARCHITECTURE, "cargo": RELEASE, "revision": commit, "role": "internal source preview",
        "rust": {"tree": identify(commit, "rust"), "files": len(rust), "listDigest": RUST_DIGEST},
        "reference": {"line": line, "typescript": version, "documentsTree": docs, "schemasTree": schemas},
    }
    bundle = {"platform/" + name: data for name, data in files.items()}
    bundle["README.md"] = intro.encode("utf-8")
    bundle["SOURCE.json"] = (json.dumps(source, indent=2, sort_keys=True) + "\n").encode("ascii")
    bundle["SHA256SUMS"] = "".join(
        f"{sha256(bundle[key]).hexdigest()}  {key}\n" for key in sorted(bundle)
    ).encode("ascii")
    # Stored bytes avoid zlib variation. Paths, modes, order and time are fixed.
    out = BytesIO()
    with ZipFile(out, "w", allowZip64=False) as archive:
        for key in sorted(bundle):
            member = ZipInfo(root + "/" + key, date_time=(1980, 1, 1, 0, 0, 0))
            member.create_system = 3
            member.external_attr = (stat.S_IFREG | 0o644) << 16
            archive.writestr(member, bundle[key])
    return root + ".zip", out.getvalue()


def main():
    cli = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    action = cli.add_mutually_exclusive_group(required=True)
    action.add_argument("--write", type=Path, metavar="DIRECTORY", help="Use an existing private directory")
    action.add_argument("--verify", type=Path, metavar="ARCHIVE", help="Compare the complete byte stream")
    args = cli.parse_args()
    commit = git("rev-parse", "--verify", "HEAD^{commit}").decode("ascii").strip()
    git("diff", "--quiet", commit, "--", "platform/scripts/sdk-rust", "platform/scripts/rust-reader",
        "platform/rust", "platform/docs/sdk/rust", "platform/docs/adr/0082-assigned-reads.md")
    name, raw = render(commit)
    if args.write:
        with (args.write.resolve(strict=True) / name).open("xb") as out:
            out.write(raw)
    else:
        info = args.verify.lstat()
        require(stat.S_ISREG(info.st_mode) and info.st_size == len(raw), "Different archive size or type")
        with args.verify.open("rb") as incoming:
            require(incoming.read(len(raw) + 1) == raw, "Different archive content")
    print(sha256(raw).hexdigest(), name, commit)


if __name__ == "__main__":
    os.umask(0o077)
    main()
