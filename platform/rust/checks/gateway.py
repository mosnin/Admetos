#!/usr/bin/env python3
"""Run the platform's Python + TypeScript recovery test against either writer.

Needs the matching built/installed checkout, an isolated test venv containing
the matching wheel and digest-pinned dependencies, and the optional Rust
gateway-check binary. No network or live services. Platform files stay read-only.
"""
import argparse
import hashlib
import re
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
PINS = {
    "e2e/test/demo.test.ts": "6dda675161bd9b92413582ae7d5f19292f6f2c05e73ee422e2c79777ac6f26ae",
    "e2e/test/sdk-python.ts": "aa0c3383dc04dd9da2610545b5b2fc12e1b04042452dc56f264112db39c4c17a",
    "e2e/test/agent-host.py": "3ba47136a34c32a0237596c70af53c61d80d8f74ffba913177e39da2f34e67b8",
    "packages/conformance/templates/notes/src/contract.ts": "63998fbd91e456a27f385fe428cf7b8899e0e14ff06198fb078a167abc198785",
    "packages/conformance/templates/notes/src/agent.ts": "287c507440abf9fc1e1650aab8acd77a9c34c067431c50884c5ac8f7f5df69d6",
}
GENERATED = "89f414e1f5704629fa5d75bd64be0d927a9e94f3aeb4c1670c51a0ff56313c1e"


def replace(text, old, new):
    if text.count(old) != 1:
        raise ValueError("test layout changed")
    return text.replace(old, new)


def load(platform, native, person=False):
    sources = {}
    for path, expected in PINS.items():
        data = (platform / path).read_bytes()
        if hashlib.sha256(data).hexdigest() != expected:
            raise ValueError(path)
        sources[path] = data.decode("utf8")
    if not native:
        return {}
    demo, host, caller, contract, _ = PINS
    sources[contract] = replace(replace(sources[contract], '"fieldnotes"', '"field-notes"'),
                                "https://fieldnotes.example.com", "https://notes.example.org")
    if hashlib.sha256(sources[contract].encode()).hexdigest() != GENERATED:
        raise ValueError("wrong generated application")
    if person:
        sources[demo] = replace(sources[demo],
            "await pythonExample(w, installation!, AGENT.id, process.env.ADMETOS_AGENT_PYTHON!);",
            "await directBrowser(w, owner, product, installation!);")
        sources[demo] = replace(sources[demo],
            "passes a held edit between Python and TypeScript over one journal",
            "checks direct sign in and logout against the Rust application")
        sources[demo] += "\n" + (HERE / "person.inc.ts").read_text()
        return sources
    sources[caller] = sources[caller].replace("fieldnotes", "field-notes")
    sources[demo] = replace(sources[demo], "return { env, bus, realtime,",
                            "return { governId: govern.clientId, env, bus, realtime,")
    sources[demo] = replace(sources[demo], "pythonExample(w, installation!, AGENT.id,",
                            "pythonExample(w, installation!, AGENT.id, product,")
    code = sources[host].replace("fieldnotes", "field-notes")
    code = replace(code, "agentId: string, executable: string",
                   "agentId: string, product:{clientId:string;clientSecret?:string}, executable: string")
    start = code.index("  const store = memoryStore();")
    end = code.index("  const root = mkdtempSync", start)
    code = code[:start] + (HERE / "gateway.inc.ts").read_text() + "\n" + code[end:]
    code = replace(code, "    await run(\"first\", 6);", '    await startNative(keys);\n    await run("first", 6);')
    code = replace(code, "    expect([saves, drops]).toEqual([2, 1]);",
                   "    expect([saves, drops]).toEqual([2, 1]);\n    await finishNative();")
    code = replace(code, "    rmSync(root,", "    await stopNative();\n    rmSync(root,")
    sources[host] = code
    return sources


def run(args, temp):
    platform, venv = args.platform.resolve(), args.venv.resolve()
    python = venv / "bin/python3"
    base = Path(subprocess.check_output(
        [python, "-IBc", "import sys;print(sys.base_prefix)"], text=True, env={}).strip())
    node = Path(shutil.which("node")).resolve()
    print("writer", "Rust" if args.native else "TypeScript",
          subprocess.check_output([node, "-v"], text=True).strip(), flush=True)
    command = [
        "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv", "--cap-drop", "ALL",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
        "--tmpfs", "/home", "--dir", "/etc", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
        "--ro-bind", str(node), "/node", "--ro-bind", str(platform), "/runner",
        "--ro-bind", str(venv), "/venv",
    ]
    if not base.is_relative_to("/usr"):
        if base in (Path("/"), Path("/home")) or not (base / "bin").is_dir():
            raise ValueError("requires a standalone Python runtime")
        command += ["--ro-bind", str(base), str(base)]
    if args.sqlite:
        # The detached platform might be prepared for a different Node ABI.
        # Change only the build of the identical locally pinned dependency.
        root = Path("node_modules/.pnpm/better-sqlite3@12.11.1/node_modules/better-sqlite3")
        addon = root / "build/Release/better_sqlite3.node"
        matching = args.sqlite.resolve()
        if ((matching / root / "package.json").read_bytes() != (platform / root / "package.json").read_bytes()
                or not (platform / addon).is_file()):
            raise ValueError("SQLite package versions differ")
        command += ["--ro-bind", str(matching / addon), "/runner/" + str(addon)]
        print("SQLite build", hashlib.sha256((matching / addon).read_bytes()).hexdigest(), flush=True)
    sources = load(platform, args.native, args.person)
    if args.native:
        command += ["--ro-bind", str(args.native.resolve()), "/gateway-check"]
    for path, code in sources.items():
        out = temp / Path(path).name
        out.write_bytes(code.encode("utf8"))
        command += ["--ro-bind", str(out), "/runner/" + path]
    command += [
        "--setenv", "PATH", "/:/usr/bin:/bin", "--setenv", "HOME", "/home",
        "--setenv", "TMPDIR", "/tmp", "--setenv", "LC_ALL", "C.UTF-8", "--setenv", "CI", "1",
        "--setenv", "NO_COLOR", "1", "--setenv", "DO_NOT_TRACK", "1",
        "--setenv", "ADMETOS_AGENT_PYTHON", "/venv/bin/python3", "--chdir", "/runner/e2e",
        "/node", "/runner/node_modules/vitest/vitest.mjs", "run", "test/demo.test.ts", "-t",
        ("checks direct sign in and logout against the Rust application" if args.person else
         "passes a held edit between Python and TypeScript over one journal"),
        "--configLoader", "native", "--no-file-parallelism", "--maxWorkers=1", "--no-cache",
        "--passWithNoTests=false", "--reporter=verbose",
    ]
    result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=300)
    # Only test counts and synthetic diagnostics leave the sandbox.
    log = result.stdout.decode("utf8", "replace")
    for line in log.splitlines():
        if line.strip().startswith(("Tests ", "Test Files ", "Duration ", "Gateway check ",
                                    "Private gateway check stopped ", "Python host failed at ", "Direct check ")):
            print(line[:240], flush=True)
    if "ERR_DLOPEN_FAILED" in log or "NODE_MODULE_VERSION" in log:
        raise SystemExit("build better-sqlite3 for this Node runtime")
    if result.returncode or not re.search(r"^\s*Tests\s+1 passed \| \d+ skipped \(\d+\)", log, re.M) or "✓" not in log or (
            args.person and "Direct check complete " not in log) or (
            args.native and not args.person and ("Gateway check complete " not in log or '"fanouts":2' not in log)):
        raise SystemExit("isolated gateway exercise failed")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("platform", type=Path)
    parser.add_argument("venv", type=Path)
    parser.add_argument("--native", type=Path)
    parser.add_argument("--person", action="store_true", help="test the installed client and verified end notice")
    parser.add_argument("--sqlite", type=Path, help="same platform prepared for this Node ABI")
    args = parser.parse_args()
    if args.person and not args.native:
        parser.error("--person requires --native")
    with tempfile.TemporaryDirectory() as directory:
        run(args, Path(directory))
