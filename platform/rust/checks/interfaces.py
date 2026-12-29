"""Compare the installed TypeScript declarations and wheel sources to their platform snapshots.

Requires Linux, bubblewrap, Python 3.11+, a verified kit, and the matching
platform sources. Use a private Field Notes install with TypeScript 5.9.3.
The library packages are parsed, without loading their implementations.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import zipfile

JS = "fafb3e3bb83b72892614bbe03cae6316e79613a44e8453e88474dd3775ef3322"
PY = "ac8f57df9429e81c0a935d7cfe4bc2a42abb16d701569163bff4e97889367f23"


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(file):
    with file.open("rb") as raw:
        return hashlib.file_digest(raw, "sha256").hexdigest()


def ts_reader(file):
    check(sha(file) == JS, "Review the current package reader")
    raw = file.read_text()
    # pnpm has already expanded publishConfig into the package in the archive.
    # Inspect those effective paths directly, using the existing compiler and printer.
    test = "  assert.deepEqual(Object.keys(pkg.exports).sort(), Object.keys(pkg.publishConfig.exports).sort());"
    check(raw.count(test) == 1 and raw.count("pkg.publishConfig.") == 3, "Unexpected export reader")
    return raw.replace(test, "").replace("pkg.publishConfig.", "pkg.")


def python_reader(file, folder, wheel):
    check(sha(file) == PY, "Review the current Python reader")
    names = set()
    with zipfile.ZipFile(wheel) as z:
        check(len(z.infolist()) <= 128 and sum(m.file_size for m in z.infolist()) < 4 * 1024**2,
              "Unexpected wheel profile")
        for member in z.infolist():
            path = member.filename
            if not path.startswith("admetos_agent/"):
                continue
            check(re.fullmatch(r"admetos_agent/[a-z_]+\.(py|typed|json)", path) and path not in names,
                  "Unexpected wheel layout")
            names.add(path)
            (folder / path.split("/")[1]).write_bytes(z.read(member))
    return len(names)


def compare(platform, kit, temp):
    lib = kit / "field-notes/node_modules"
    pkg = lib / "@admetos"
    check(json.loads((lib / "typescript/package.json").read_bytes())["version"] == "5.9.3",
          "Install the field notes compiler version")
    snapshots = platform / "docs/sdk/v1"
    wheel, = (kit / "python").glob("admetos_agent-*.whl")
    reader = platform / "scripts/sdk-python-api.py"
    data = temp / "admetos_agent"
    data.mkdir()
    members = python_reader(reader, data, wheel)
    ts = temp / "reader.mjs"
    ts.write_text(ts_reader(platform / "scripts/sdk-api.mjs"))
    node = Path(shutil.which("node")).resolve(strict=True)
    version = subprocess.check_output([node, "-v"], text=True, timeout=20).strip()
    check(re.fullmatch(r"v(22|24)\.\d+\.\d+", version), "Use the supported Node runtime")
    command = [
        "bwrap", "--unshare-all", "--die-with-parent", "--new-session", "--clearenv", "--cap-drop", "ALL",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp", "--tmpfs", "/home",
        "--dir", "/etc", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache", "--ro-bind", node, "/node",
        "--ro-bind", ts, "/root/scripts/read.mjs", "--ro-bind", reader, "/root/scripts/read.py",
        "--ro-bind", lib, "/root/node_modules", "--ro-bind", pkg, "/root/packages",
        "--ro-bind", data, "/root/python/src/admetos_agent",
        "--ro-bind", platform / "python/pyproject.toml", "/root/python/pyproject.toml",
        "--ro-bind", snapshots / "api.json", "/root/docs/sdk/v1/api.json",
        "--ro-bind", snapshots / "python-api.json", "/root/docs/sdk/v1/python-api.json",
        "--setenv", "HOME", "/home", "--setenv", "PATH", "/usr/bin:/bin", "--setenv", "LC_ALL", "C.UTF-8",
        "--chdir", "/root",
    ]
    subprocess.run(command + ["/node", "scripts/read.mjs"], check=True, timeout=1200)
    subprocess.run(command + ["/usr/bin/python3", "-IBS", "scripts/read.py"], check=True, timeout=120)
    return dict(node=version, kit=sha(kit / "SHA256SUMS"), wheel=sha(wheel), members=members,
                api=sha(snapshots / "api.json"), companion=sha(snapshots / "python-api.json"),
                reader=sha(ts), typescript=sha(lib / "typescript/lib/typescript.js"))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", type=Path)
    parser.add_argument("kit", type=Path)
    args = parser.parse_args()
    with tempfile.TemporaryDirectory() as directory:
        result = compare(args.platform.resolve(strict=True), args.kit.resolve(strict=True), Path(directory))
    print(json.dumps(result, sort_keys=True, separators=(",", ":")))
