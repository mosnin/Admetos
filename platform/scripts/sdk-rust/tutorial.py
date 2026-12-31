"""Compile the documented host and Queue Watch edits, never shell from Markdown.

Use only on a trusted checkout, with Cargo's frozen offline dependencies.
All changes and build outputs go to a new temporary directory or the caller's
explicit target directory. The source checkout must remain stable.
"""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile

PLATFORM = Path(__file__).resolve().parents[2]
RUST = PLATFORM / "rust"
GUIDE = PLATFORM / "docs/sdk/rust/first-read-1.27.md"
JOB = "sha256:1bc297664a54d4d7cc593433764695e1d73afbaac304c9607e549db86158586a"
QUEUE = "sha256:42a1a31cae52eeac5a3adff275f8b7bc4cf54a5cfdf65f3ba989c693ce9c7633"


def check(value, message):
    if not value:
        raise ValueError(message)


def replace(path, before, after):
    text = path.read_text()
    check(text.count(before) == 1, "Review the original " + path.name)
    path.write_text(text.replace(before, after))


def copy_starter(destination):
    for name in ("Cargo.toml", "Cargo.lock"):
        shutil.copyfile(RUST / "starter" / name, destination / name)
    for folder in ("src", "tests"):
        shutil.copytree(RUST / "starter" / folder, destination / folder)


def exercise(base):
    guide = GUIDE.read_text()
    check(guide.count(QUEUE) == guide.count(JOB) == 1, "Review the tutorial digests")
    host, product = re.findall(r"^```rust\n(.+?)\n```$", guide, re.M | re.S)
    dependency, = re.findall(r"^```toml\n(.+?)\n```$", guide, re.M | re.S)
    source = RUST / "starter"
    project = base / "queue-watch"
    project.mkdir()
    preview = base / "preview/platform"
    preview.mkdir(parents=True)
    (preview / "rust").symlink_to(RUST, target_is_directory=True)
    copy_starter(project)
    old, = re.findall(r"^admetos-sdk = .*?$", (source / "Cargo.toml").read_text(), re.M)
    check(dependency == old.replace("../sdk", "../preview/platform/rust/sdk"),
          "Review the documented SDK version and path")
    replace(project / "Cargo.toml", old, dependency)
    original, = re.findall(r"^pub const PRODUCT: .*?^};$", (source / "src/lib.rs").read_text(), re.M | re.S)
    replace(project / "src/lib.rs", original, product)
    replace(project / "tests/proposal.rs", JOB, QUEUE)
    (project / "tests/guide.rs").write_text(host + "\n")
    env = {**os.environ, "CARGO_NET_OFFLINE": "true"}
    if env.get("CARGO_TARGET_DIR"):
        env["CARGO_TARGET_DIR"] = str(Path(env["CARGO_TARGET_DIR"]).resolve())

    def cargo(*args, success=True):
        result = subprocess.run(["cargo", *args], cwd=project, env=env, stdout=subprocess.PIPE,
                                stderr=None if success else subprocess.PIPE)
        if not success:
            check(result.returncode == 1 and b"Proposal check failed." in result.stderr
                  and JOB.encode() not in result.stderr and QUEUE.encode() not in result.stderr,
                  "Expected a neutral refusal of the old digest")
        if (result.returncode == 0) != success:
            if args[0] == "fmt":
                print(result.stdout.decode("utf-8", errors="replace"))
            raise ValueError("Unexpected tutorial result for " + args[0])
        return result.stdout

    cargo("fmt", "--all", "--check")
    run = ("run", "--quiet", "--frozen", "--")
    proposal = cargo(*run, "contract")
    check(len(proposal) == 2609 and "sha256:" + sha256(proposal).hexdigest() == QUEUE,
          "Review the Queue Watch contract")
    message = json.loads(proposal)
    check(message["manifest"]["id"] == "queue-watch" and "agents" not in message["manifest"]["auth"]
          and message["handlers"][0]["agents"] is False, "Review the person-only policy")
    check(cargo(*run, "digest").decode("ascii") == QUEUE + "\n", "Wrong digest")
    check(cargo(*run, "verify", JOB, success=False) == b"", "Old pin produced output")
    cargo(*run, "verify", QUEUE)
    cargo("test", "--frozen")
    cargo("clippy", "--all-targets", "--frozen", "--", "-D", "warnings")
    check((project / "Cargo.lock").read_bytes() == (source / "Cargo.lock").read_bytes(),
          "Tutorial lock drift")
    print("Compiled the host functions and checked Queue Watch, including refusal of the old digest.")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="admetos-quickstart-") as work:
        exercise(Path(work))
