"""Check read-only Rust discovery against the real, bundled MCP gateway.

All manifests, principals, downstream app servers and tokens are local
fixtures. Refuse unrecognized harness versions. Require Linux + bwrap.
"""
import argparse
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile

HERE = Path(__file__).resolve().parent
DRIVER = Path("e2e/scripts/sdk-discovery.mjs")
FIXTURE = Path("e2e/test/discovery.ts")


def checked(platform, name, digest):
    raw = (platform / name).read_bytes()
    if hashlib.sha256(raw).hexdigest() != digest:
        raise ValueError("Review current fixture before running " + str(name))
    return raw.decode("utf-8")


def overlay(platform):
    driver = checked(platform, DRIVER, "5064dfcf42f62454f6e1f529d85b94cd3f8dae13aec6ce1d13f7c1f3a4ccbd13")
    fixture = checked(platform, FIXTURE, "c6fb86f57c1cc792e0115f39e0e37cb83ee7e74e673a835ddc3b1ecf0fca620c")
    driver = driver.replace("const { report }", "const { workspace, catalogApp, requireCatalogMatch }").replace(
        "  console.log(JSON.stringify(await report(), null, 2));",
        "  await review(workspace, catalogApp, requireCatalogMatch);")
    driver += "\n" + (HERE / "discovery.inc.mjs").read_text()
    fixture = 'import { mcp20260728 } from "@admetos/sdk/mcp";\n' + fixture
    fixture = fixture.replace('= "core",\n)', '= "core", modern = false,\n)').replace(
        "createGateway({", "createGateway({ ...(modern ? { mcp: mcp20260728 } : {}),").replace(
        "    client, policy,", "    client, gateway, policy,")
    fixture += "\nexport { requireCatalogMatch };\n"
    return {DRIVER: driver, FIXTURE: fixture}


def run(args, temp):
    platform = args.platform.resolve(strict=True)
    consumer = args.consumer.resolve(strict=True)
    node = Path(shutil.which("node")).resolve()
    command = [
        "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv", "--cap-drop", "ALL",
        "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/bin", "/bin", "--dev", "/dev", "--proc", "/proc", "--tmpfs", "/tmp",
        "--tmpfs", "/home", "--dir", "/etc", "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
        "--ro-bind", str(node), "/node", "--ro-bind", str(platform), "/runner",
        "--ro-bind", str(consumer / "node_modules"), "/consumer/node_modules",
        "--ro-bind", str(consumer / "dist"), "/consumer/dist",
        "--ro-bind", str(args.native.resolve(strict=True)), "/discovery-check",
    ]
    for relative, content in overlay(platform).items():
        path = Path(temp, relative.name)
        path.write_text(content)
        command += ["--ro-bind", str(path), "/runner/" + str(relative)]
    for item in ["PATH=/:/usr/bin:/bin", "HOME=/home", "TMPDIR=/tmp",
                 "LC_ALL=C.UTF-8", "CI=1", "NO_COLOR=1", "DO_NOT_TRACK=1"]:
        command += ["--setenv", *item.split("=", 1)]
    command += ["--chdir", "/runner/e2e", "/node", "/runner/" + str(DRIVER), "/consumer"]
    subprocess.run(command, env={}, check=True, timeout=360)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    for param in ["platform", "consumer", "native"]:
        parser.add_argument(param, type=Path)
    with tempfile.TemporaryDirectory() as root:
        run(parser.parse_args(), root)
