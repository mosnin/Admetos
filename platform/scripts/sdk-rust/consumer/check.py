"""Run the guide's Queue Watch as a downstream Rust product.

Pass an authenticated platform checkout or extracted native kit. The example
and guide are compiled and executed, so use an isolated, credential-free host.
"""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import tomllib

HERE = Path(__file__).resolve().parent
PACKAGE = "admetos-queue-check"


def packages(path):
    data = tomllib.loads(path.read_text(encoding="utf-8"))
    return sorted(data["package"], key=lambda p: (p["name"], p["version"]))


def expected_packages(platform, product):
    # The synthetic issuer enables the SDK's getrandom development feature.
    # All registry packages must already be in the starter. The three test
    # edges also have to match the SDK workspace lock exactly.
    expected = packages(product / "Cargo.lock")
    workspace = {p["name"]: p for p in packages(platform / "rust/Cargo.lock") if "source" in p}
    extra = {"crypto-bigint": "getrandom", "crypto-common": "getrandom", "getrandom": "rand_core"}
    for item in expected:
        if "source" in item:
            name = item["name"]
            if name in extra:
                item["dependencies"] = sorted([*item["dependencies"], extra[name]])
            if item != workspace.get(name):
                raise ValueError("Review the test-only dependency edges for " + name)
    return expected


def run(platform):
    sys.path.insert(0, str(platform / "scripts/sdk-rust"))
    import tutorial

    with tempfile.TemporaryDirectory(prefix="admetos-consumer-") as work:
        base = Path(work)
        # Build the product from the documented edits. Do not substitute a
        # second copy of its declaration, host functions or implementation.
        tutorial.exercise(base)
        product = base / "queue-watch"
        project = base / "test"
        project.mkdir()
        lock = project / "Cargo.lock"
        shutil.copyfile(product / "Cargo.lock", lock)
        shutil.copyfile(HERE / "test.toml", project / "Cargo.toml")
        shutil.copyfile(HERE / "queue.rs", project / "queue.rs")
        env = dict(os.environ, CARGO_NET_OFFLINE="true")
        if env.get("CARGO_TARGET_DIR"):
            env["CARGO_TARGET_DIR"] = str(Path(env["CARGO_TARGET_DIR"]).resolve())

        def cargo(*args):
            output = subprocess.DEVNULL if args[0] == "metadata" else None
            subprocess.run(["cargo", *args], cwd=project, env=env, check=True, stdout=output)

        # Resolve metadata offline, compare every package, then build frozen.
        cargo("metadata", "--offline", "--format-version=1")
        actual = packages(lock)
        roots = [p for p in actual if p["name"] == PACKAGE]
        if len(roots) != 1 or "source" in roots[0]:
            raise ValueError("Expected a single local test package")
        actual.remove(roots[0])
        if actual != expected_packages(platform, product):
            raise ValueError("Unexpected consumer test dependency graph")
        cargo("fmt", "--all", "--check")
        cargo("clippy", "--all-targets", "--frozen", "--", "-D", "warnings")
        cargo("test", "--test", "queue", "--frozen")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", type=Path)
    run(parser.parse_args().platform.resolve(strict=True))
