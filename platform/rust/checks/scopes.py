"""Check one installed scope registry against the reviewed Rust test fixtures."""
import argparse
import hashlib
import json
from pathlib import Path
import shutil
import subprocess

HERE = Path(__file__).resolve().parent
FIXTURES = HERE.parent / "sdk/tests/fixtures"


def observe(kit):
    node = Path(shutil.which("node")).resolve(strict=True)
    command = [
        "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv", "--cap-drop", "ALL",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/home",
        "--dir", "/etc", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache", "--ro-bind", node, "/node",
        "--ro-bind", kit / "field-notes/node_modules", "/project/node_modules",
        "--ro-bind", HERE / "scopes.mjs", "/project/read.mjs",
        "--setenv", "LC_ALL", "C.UTF-8", "--setenv", "HOME", "/home",
        "--chdir", "/project", "/node", "read.mjs",
    ]
    value = json.loads(subprocess.check_output(command, timeout=180))
    raw = (json.dumps(value, ensure_ascii=True, sort_keys=True, indent=2) + "\n").encode("ascii")
    return value, raw


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("kit", type=Path)
    p.add_argument("--candidate", type=Path, help="Write a separate registry for review, without altering the pin")
    args = p.parse_args()
    data, content = observe(args.kit.resolve(strict=True))
    version = data["version"]
    if args.candidate:
        with args.candidate.open("xb") as target:
            target.write(content)
    elif version not in {"0.10.0", "0.10.0-rc.1"} or (FIXTURES / ("scopes-" + version + ".json")).read_bytes() != content:
        raise SystemExit("Review the changed scopes and every affected issuer before adoption.")
    print(version, len(data["names"]), "scopes", len(data["personal"]), "personal", hashlib.sha256(content).hexdigest())
