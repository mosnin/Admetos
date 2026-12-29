"""Run the packed agent reader against a test-only Rust job owner.

The checked-in reference exercises both typed agents and model offers.
Change only the product binding, fixture origin, clock margin and module
location. Never write a bearer, private key or request transcript to disk.
"""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
DIGEST = "ff7b2bec34171588059aa82f715a1c4fcb358eeece0d278d3f690b48a3aa6503"


def overlay(platform):
    raw = (platform / "scripts/sdk-agent-read.mjs").read_bytes()
    if hashlib.sha256(raw).hexdigest() != DIGEST:
        raise ValueError("Review current resident host before running")
    code = raw.decode("utf-8")
    code = code.replace('join(root, "dist/contract.js")', 'join(root, "contract.ts")')
    code = code.replace('const { access, createService } = await import(pathToFileURL(join(root, "dist/server.js")));',
                        'import { spawn } from "node:child_process";\nimport { once } from "node:events";\n'
                        'import { createInterface } from "node:readline";')
    # Do not rely on wall-clock rounding between issuance and expiry.
    code = code.replace("await mockIssuer()", 'await mockIssuer("https://accounts.example.invalid")')
    code = code.replace('scope: "context:read", audience', 'scope: "context:read", audience, expiresIn: Math.floor(Date.now()/1000)+270')
    start = code.index("  const { installationId }")
    stop = code.index("  // Translate exactly", start)
    code = code[:start] + (HERE / "resident.inc.mjs").read_text() + "\n" + code[stop:]
    final = '  const tried = Number(dispatch);'
    code = code.replace(final, '  child.stdin.end("end\\n");\n  assert.deepEqual(await done,[0,null]);\n' + final)
    return code


def run(args, temp):
    consumer = args.consumer.resolve(strict=True)
    project = args.project.resolve(strict=True)
    node = Path(shutil.which("node")).resolve()
    path = Path(temp, "agent.mjs")
    path.write_text(overlay(args.platform.resolve(strict=True)))
    command = [
        "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv", "--cap-drop", "ALL",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
        "--tmpfs", "/home", "--dir", "/etc", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
        "--ro-bind", str(node), "/node", "--ro-bind", str(path), "/consumer/agent.mjs",
        "--ro-bind", str(consumer / "node_modules"), "/consumer/node_modules",
        "--ro-bind", str(project / "package.json"), "/consumer/package.json",
        "--ro-bind", str(project / "src/contract.ts"), "/consumer/contract.ts",
        "--ro-bind", str(args.native.resolve(strict=True)), "/agent-check",
    ]
    for item in ["PATH=/:/usr/bin:/bin", "HOME=/home", "TMPDIR=/tmp",
                 "LC_ALL=C.UTF-8", "CI=1", "NO_COLOR=1", "DO_NOT_TRACK=1"]:
        command += ["--setenv", *item.split("=", 1)]
    if args.http:
        command += ["--setenv", "TEST_HTTP", "yes"]
    command += ["--chdir", "/consumer", "/node", "--experimental-strip-types", "agent.mjs", "/consumer"]
    subprocess.run(command, env={}, check=True, timeout=300)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--http", action="store_true")
    for param in ["platform", "consumer", "project", "native"]:
        parser.add_argument(param, type=Path)
    with tempfile.TemporaryDirectory() as root:
        run(parser.parse_args(), root)
