"""Compare the Rust preview to an installed, reviewed Admetos kit on Linux.

All application drivers run under bubblewrap with private synthetic fixtures.
Pass a verified kit with Field Notes built, and a Cargo profile directory built
with --workspace --all-features --bins --examples. No download or registration.
"""
import argparse
import hashlib
import json
from pathlib import Path
import re
import subprocess
import sys

HERE = Path(__file__).resolve().parent
FIELD = "ae8c45b4bf3fa951d4b63c00d4002714f1ada011dcc562fb3e886b346b5e5e19"
DESK = "ade4e7d4ae7f479a21dae67c670e242d8f8808596b5def58ad252be85c3023a1"


def check(value, context):
    if not value:
        raise ValueError(context)


def sha(path):
    check(path.is_file() and not path.is_symlink(), "missing or linked input")
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


def rows(raw):
    return [json.loads(line) for line in raw.splitlines() if line.startswith(b"{")]


def compare(kit, profile, examples=None, platform=None):
    consumer = kit / "field-notes"
    desk = kit / "job-desk"
    node = subprocess.check_output(["node", "-v"], timeout=30).decode().strip()
    check(re.fullmatch(r"v(22|24)\.\d+\.\d+", node), "use the reviewed Node major version")
    targets = examples or profile / "examples"
    programs = {"field-notes-host": profile / "field-notes-host"}
    for name in ["job-desk", "differential", "workload-check", "inspect-manifest",
                 "inspect-owners", "delivery-check"] + (["agent-check", "discovery-check"] if platform else []):
        programs[name] = targets / name
    drivers = ["field.sh", "project.sh", "project.mjs", "field.mjs", "clock.mjs", "desk.sh",
               "desk.mjs", "client.mjs", "publish.mjs", "delivery.mjs", "differential.mjs",
               "owners.py", "workload.mjs", "kit.py"]
    if platform:
        drivers += ["resident.py", "resident.inc.mjs", "discovery.py", "discovery.inc.mjs",
                    "stdio.sh", "stdio.mjs"]

    def inputs():
        return dict(kit=sha(kit / "SHA256SUMS"),
                    reservations=sha(HERE.parent / "sdk/src/status/reserved-apps.v1.json"), binaries={n: sha(f) for n, f in programs.items()},
                    checks={f: sha(HERE / f) for f in drivers}, exporter=sha(HERE.parent / "bridge/export.mjs"))

    before = inputs()
    result = dict(version=1, node=node, inputs=before)
    receipts = {}

    def run(name, driver, *args):
        prefix = [sys.executable, "-IBS"] if driver.endswith(".py") else ["bash"]
        print("checking", name, file=sys.stderr, flush=True)
        call = subprocess.run([*prefix, HERE / driver, *args], stdout=subprocess.PIPE,
                              stderr=subprocess.PIPE, stdin=subprocess.DEVNULL, timeout=1200)
        # Child diagnostics and traces remain private. Report only the phase on failure.
        check(call.returncode == 0, name + " failed with status " + str(call.returncode))
        check(0 < len(call.stdout) <= 1024 * 1024, name + " unexpected output size")
        if name == "desk":
            record = f"Job Desk {node} sha256:{DESK} 4160".encode()
            check(call.stderr.splitlines().count(record) == 1, "different Job Desk export")
            result["deskExport"] = DESK
        receipts[name] = hashlib.sha256(call.stdout).hexdigest()
        return call.stdout

    def field(name, program="field-notes-host"):
        return run(name, "field.sh", consumer, programs[program], name)

    exported = run("project", "project.sh", consumer)
    check(len(exported) == 14069 and receipts["project"] == FIELD, "different Field Notes export")
    compared = run("desk", "desk.sh", consumer, desk, programs["job-desk"])
    check(b"declare the same contract" in compared, "unexpected Job Desk declaration")
    clock, = rows(field("clock", "inspect-manifest"))
    check(clock["node"] == node and clock["records"] == [
        dict(delta=n, seconds=300, accepted=True) for n in [0, 998, 999, 1000]
    ], "the installed test issuer needs the single-clock correction")
    result["clock"] = clock["records"]
    check(b"recovery and replay" in field("field"), "unconfirmed Field Notes run")
    for case, name in [("differential", "differential"), ("workload", "workload-check"),
                       ("delivery", "delivery-check"), ("client", "field-notes-host"),
                       ("publish", "field-notes-host")]:
        proof = rows(field(case, name))[-1]
        check(proof.get("node", proof.get("runtime", node)) == node, "different Node runtime")
        result[case] = proof
    owners = rows(run("owners", "owners.py", consumer, programs["inspect-owners"]))
    check([r["suite"] for r in owners] == ["owners", "ranges"], "missing owner run")
    result["owners"] = owners
    if platform:
        sessions, = rows(run("stdio", "stdio.sh", platform, programs["field-notes-host"]))
        check(sessions["node"] == node and sessions["calls"] == 48 and sessions["sessions"] == 12,
              "incomplete independent client checks")
        result["stdio"] = sessions
        discovery = rows(run("discovery", "discovery.py", platform, consumer, programs["discovery-check"]))
        check(len(discovery) == 4 and all(r["node"] == node and r["productCalls"] == 0 and r["reference"]
                                          for r in discovery), "unexpected discovery checks")
        result["discovery"] = discovery
        for kind, flags in [("stream", []), ("http", ["--http"])]:
            observed = json.loads(run(kind, "resident.py", *flags, platform, consumer, desk, programs["agent-check"]))
            check(observed["version"] == 1 and len(observed["observations"]) == 12, "agent trial incomplete")
            result[kind] = observed["observations"]
        check(result["stream"] == result["http"], "different agent results between transports")
    check(before == inputs(), "artifacts changed during comparison")
    result["receipts"] = receipts
    return result


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("kit", type=Path)
    parser.add_argument("profile", type=Path)
    parser.add_argument("--examples", type=Path, help="Override the profile's examples directory")
    parser.add_argument("--platform", type=Path, help="Also run independent clients, discovery and agent tests")
    opts = parser.parse_args()
    report = compare(**{k: p.resolve(strict=True) if p else p for k, p in vars(opts).items()})
    print(json.dumps(report, sort_keys=True, separators=(",", ":")))
