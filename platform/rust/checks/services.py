"""Verify a prepared local platform and a matching Python consumer against Rust.

Linux only. Start with trusted, locked local installs, including the Node addon
for this Node ABI. Runs with synthetic identities and no external services. The
JSON report includes counts, fixture versions, claim names and hashes only.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys
import zipfile

HERE = Path(__file__).resolve().parent


def check(ok, message):
    if not ok:
        raise ValueError(message)


def sha(path):
    check(path.is_file() and not path.is_symlink(), "expected a regular file")
    with path.open("rb") as raw:
        return hashlib.file_digest(raw, "sha256").hexdigest()


def wheel(kit, venv):
    archive, = (kit / "python").glob("admetos_agent-*.whl")
    directory, = (venv / "lib").glob("python*/site-packages/admetos_agent")
    installed = {p.relative_to(directory).as_posix(): sha(p) for p in directory.rglob("*")
                 if p.is_file() and "__pycache__" not in p.parts}
    with zipfile.ZipFile(archive) as z:
        selected = [m for m in z.infolist() if m.filename.startswith("admetos_agent/") and not m.is_dir()]
        check(0 < len(selected) == len(installed) <= 128 and sum(m.file_size for m in selected) < 4 * 1024**2,
              "verify the Python installation")
        expected = {m.filename.split("/", 1)[1]: hashlib.sha256(z.read(m)).hexdigest() for m in selected}
        check(expected == installed, "the installed agent must match the supplied wheel")
    return dict(digest=sha(archive), members=len(expected))


def run(platform, kit, venv, profile, examples=None):
    node = subprocess.check_output(["node", "-v"], text=True, timeout=30).strip()
    check(re.fullmatch(r"v(22|24)\.\d+\.\d+", node), "unexpected Node version")
    programs = examples or profile / "examples"
    native = programs / "native-check"
    gateway = programs / "gateway-check"
    addon = "node_modules/.pnpm/better-sqlite3@12.11.1/node_modules/better-sqlite3/build/Release/better_sqlite3.node"
    files = ["pnpm-lock.yaml", "packages/conformance/dist/issuer.js", "apps/accounts/test/installations.test.ts",
             "e2e/test/demo.test.ts", "e2e/test/sdk-python.ts", "e2e/test/agent-host.py"]
    drivers = ["services.py", "accounts.sh", "accounts.test.ts", "events.py", "gateway.py", "person.inc.ts",
               "gateway.inc.ts"]

    def inputs():
        return dict(kit=sha(kit / "SHA256SUMS"), python=wheel(kit, venv), sqlite=sha(platform / addon),
                    binaries={p.name: sha(p) for p in (native, gateway)},
                    platform={p: sha(platform / p) for p in files}, checks={p: sha(HERE / p) for p in drivers})

    before = inputs()
    digest = {}

    def capture(phase, name, *args):
        print("checking", phase, file=sys.stderr, flush=True)
        prefix = [sys.executable, "-IBS"] if name.endswith(".py") else ["bash"]
        reply = subprocess.run([*prefix, HERE / name, platform, *args], timeout=1200,
                               stdin=subprocess.DEVNULL, capture_output=True)
        if reply.returncode:
            # Never replay child diagnostics. These fixed categories contain no fixture data.
            raw = reply.stdout + reply.stderr
            labels = [
                label for label, marker in (
                    ("worker deadline", b"TimeoutExpired"), ("test deadline", b"TestTimeoutError"),
                    ("producer stopped", b"Private gateway check stopped"),
                    ("consumer stopped", b"Python host failed"), ("transport stopped", b"Gateway check transport"),
                    ("client stopped", b"Direct check stopped"), ("SQLite ABI", b"build better-sqlite3"),
                    ("test failed", b" failed |"), ("no comparison", b"no tests"),
                ) if marker in raw
            ]
            detail = ", ".join(labels) or "no confirmation"
            raise ValueError(f"{phase} failed with status {reply.returncode} ({detail})")
        check(0 < len(reply.stdout) <= 512 * 1024, phase + " produced unexpected output")
        digest[phase] = hashlib.sha256(reply.stdout).hexdigest()
        return reply.stdout.decode("utf-8").splitlines()

    def samples(lines, prefix):
        return [json.loads(line.strip()[len(prefix):]) for line in lines if line.strip().startswith(prefix)]

    accounts = samples(capture("accounts", "accounts.sh", native), "__ISSUER_MATCH__")
    # Record the public profile only if every field matches its known vocabulary.
    shared = dict(algorithm="ES256", header=["alg", "kid", "typ"], keys=[["alg", "crv", "kid", "kty", "x", "y"]])
    check(accounts == [
        dict(**shared, kind="person", minutes=15, audiences=2, workspace=["id", "membershipVersion", "name", "role", "slug"],
             claims="app aud azp client_id exp iat iss jti org scope sid sub".split()),
        dict(**shared, kind="agent", minutes=5, audiences=1, workspace=["id", "name", "role", "slug"],
             claims="agent app aud client_id exp iat iss jti org scope sub".split()),
    ], "unreviewed identity comparison")
    event, = capture("removal", "events.py", native)
    check(event == "One signed Accounts removal matched the local Events delivery and native receiver",
          "missing removal check")
    # Run the unchanged Python + TypeScript fixture first. Count it separately from the Rust host.
    capture("baseline", "gateway.py", venv)
    direct, = samples(capture("direct", "gateway.py", venv, "--native", gateway, "--person"),
                      "Direct check complete ")
    bridge, = samples(capture("gateway", "gateway.py", venv, "--native", gateway), "Gateway check complete ")
    check(direct == dict(commits=1, inspected=True, replay=True, denied=4, events=1, logout=True),
          "unexpected direct observation")
    check(set(bridge) == {"exchanges", "sessions", "frames", "saves", "drops", "publication", "outbox"} and
          all(type(bridge[k]) is int and 1 <= bridge[k] <= 64 for k in ("exchanges", "sessions", "frames")) and
          bridge["saves"] == bridge["outbox"] == 2 and bridge["drops"] == 1 and
          bridge["publication"] == dict(mints=3, posts=3, accepted=2, retry=1, fanouts=2),
          "unexpected recovery observation")
    check(inputs() == before, "an input changed during verification")
    return dict(version=1, node=node, inputs=before, accounts=accounts, removal=1, baseline=1,
                direct=direct, gateway=bridge, captures=digest)


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("platform", type=Path)
    cli.add_argument("kit", type=Path)
    cli.add_argument("venv", type=Path)
    cli.add_argument("profile", type=Path)
    cli.add_argument("--examples", type=Path)
    result = run(**{k: v.resolve(strict=True) if v else v for k, v in vars(cli.parse_args()).items()})
    print(json.dumps(result, sort_keys=True, separators=(",", ":")))
