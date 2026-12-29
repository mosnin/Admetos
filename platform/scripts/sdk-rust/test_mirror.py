"""Exercise the private Cargo directory check with a verified, static input.

Use a prechecked registry tree and a private temporary folder with 70 MiB free.
The test mutates its own copy only. No package code runs.
"""
from pathlib import Path
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile

CHECK = Path(__file__).with_name("check_mirror.py").resolve(strict=True)


def run(mirror, expected, label, check=CHECK):
    job = subprocess.run([sys.executable, "-IBSO", check, mirror], timeout=240,
                         stdin=subprocess.DEVNULL, capture_output=True, cwd=check.parent)
    if expected:
        if job.returncode != 0 or job.stderr:
            raise ValueError(f"Verification failed for {label}")
        return json.loads(job.stdout)
    if job.returncode != 1 or job.stdout or not job.stderr.startswith(b"Refused."):
        raise ValueError(f"Unexpected result for {label}")
    return None


def exercise(original, temp):
    pin = run(original, True, "input")
    directory = temp / "registry"
    shutil.copytree(original, directory, symlinks=True)
    if run(directory, True, "clean copy") != pin:
        raise ValueError("Inconsistent copy")

    check = temp / "platform/scripts/sdk-rust/check_mirror.py"
    check.parent.mkdir(parents=True)
    shutil.copyfile(CHECK, check)
    for lock in ("Cargo.lock", "starter/Cargo.lock"):
        dest = temp / "platform/rust" / lock
        dest.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(CHECK.parents[2] / "rust" / lock, dest)
    if run(directory, True, "relocated tools", check) != pin:
        raise ValueError("Inconsistent relocated copy")
    with dest.open("ab") as stream:
        stream.write(b"\n")
    run(directory, False, "different starter lock", check)

    shortcut = temp / "link"
    shortcut.symlink_to(directory, target_is_directory=True)
    run(shortcut, False, "indirect path")

    package = min(directory.iterdir())
    entry = package / "Cargo.toml"
    original_bytes = entry.read_bytes()
    entry.write_bytes(original_bytes + b"\n")
    run(directory, False, "changed file")
    entry.write_bytes(original_bytes)
    side = package / ".cargo-checksum.json"
    old = side.read_bytes()
    side.write_bytes(old + b"\n")
    run(directory, False, "changed metadata")
    side.write_bytes(old)

    shadow = temp / "copy"
    entry.rename(shadow)
    run(directory, False, "missing source")
    entry.symlink_to(shadow)
    run(directory, False, "linked source")
    entry.unlink()
    entry.hardlink_to(shadow)
    run(directory, False, "shared source")
    entry.unlink()
    shadow.rename(entry)

    extra = package / "unused"
    extra.mkdir()
    run(directory, False, "extra folder")
    extra.rmdir()
    os.mkfifo(extra)
    run(directory, False, "non-file")
    extra.unlink()
    with extra.open("xb") as stream:
        stream.truncate(12 * 1024 * 1024 + 1)
    run(directory, False, "oversized file")
    extra.unlink()
    if run(directory, True, "restored copy") != pin or run(original, True, "source recheck") != pin:
        raise ValueError("Changed original or copy")
    print("Verified five clean reads and ten refusals.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("registry", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as tmp:
        exercise(args.registry.absolute(), Path(tmp).resolve())
