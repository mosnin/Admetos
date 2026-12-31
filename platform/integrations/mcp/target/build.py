"""Measure JavaScript from a reproduced target. No deployment or secrets."""
from __future__ import annotations

import os
import re
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import preflight
from target import owners, review
from target.compile import Parser
from target.inputs import (
    ADAPTERS,
    FILE_LIMIT,
    SOURCE,
    Invalid,
    canonical,
    digest,
    pretty,
    products,
    read_local,
    require,
    validate_policy,
)

INVENTORY_LIMIT = 16 * 1024 * 1024
ID = r"sha256:[a-f0-9]{64}"
COMPILER = "integrations/mcp/target/build.mjs"


def stage(root: Path, sources: dict[str, str], files: dict[str, bytes]) -> dict[str, str]:
    # Regenerate the overlay rather than copying anything from --check.
    # Include all workspace package manifests to reproduce the frozen
    # install. No local node_modules, environment files or user hooks.
    selected = {"package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml", "tsconfig.base.json", "e2e/package.json",
                "e2e/workerd/components.mjs", "apps/candor/scripts/licences.ts", "packages/site-kit/ecosystem.json", COMPILER}
    original = {}
    for name, expected in sources.items():
        if name in files:
            continue
        if name in selected or re.fullmatch(r"(apps|packages)/[^/]+/(package.json|tsconfig.json|(src|worker|migrations|public)/.+)", name):
            content = read_local(SOURCE / name, 16 * 1024 * 1024)
            require(digest(content) == expected, "selected source changed")
            original[name] = content
    require(selected <= original.keys(), "build source inventory")
    # Keep even registration metadata from independent operators out of
    # the compiler workspace. The reviewed registry and descriptor suffice.
    excluded = {name.removesuffix("owner-binding.json") + "admetos.app.json" for name in files
                if name.endswith("/owner-binding.json")}
    copied = {**original, **{k: v for k, v in files.items() if k not in excluded}}
    review.stage_files(root, copied)
    # The SPA has its own build and evidence. Keep the directory empty,
    # even when the developer checkout has an existing licensed build.
    (root / "apps/web/dist").mkdir()
    return {name: digest(content) for name, content in copied.items()}


def verify_copy(root: Path, measured: dict[str, str]) -> None:
    for name, expected in measured.items():
        require(digest(read_local(root / name, INVENTORY_LIMIT)) == expected, "build input changed")


def execute(command: list[str], root: Path, home: Path, timeout: int, problem: str) -> bytes:
    result = subprocess.run(command, cwd=root, stdin=subprocess.DEVNULL, capture_output=True, check=False,
                            timeout=timeout, env={
                                "PATH": os.environ["PATH"], "HOME": str(home), "TMPDIR": str(home),
                                "CI": "1", "NO_COLOR": "1", "DO_NOT_TRACK": "1", "COREPACK_ENABLE_NETWORK": "0",
                                "WRANGLER_SEND_METRICS": "false", "WRANGLER_LOAD_DOT_ENV": "false",
                                "MCPJAM_TELEMETRY_DISABLED": "1", "npm_config_offline": "true",
                            })
    require(result.returncode == 0, problem)
    return result.stdout


def measure(record: dict, files: dict[str, bytes], store: Path, base: Path) -> bytes:
    apps = products()
    workers = sorted(set(apps) | ADAPTERS | set(record.get("recordServices", {}).get("apps", [])))
    pinned = review.sources(apps)
    require(record["sourceDigest"] == digest(canonical(pinned)), "reviewed source changed")
    root, home, bundles = (base / name for name in ("workspace", "home", "bundles"))
    for folder in (root, home, bundles):
        folder.mkdir(mode=0o700)
    measured = stage(root, pinned, files)
    require(execute(["pnpm", "--version"], root, home, 20, "local package manager").strip() == b"10.28.0",
            "pnpm version")
    execute(["pnpm", "install", "--frozen-lockfile", "--offline", "--ignore-scripts", "--ignore-pnpmfile",
             "--package-import-method=copy", "--store-dir", str(store.parent)],
            root, home, 240, "offline package cache or frozen install")
    verify_copy(root, measured)
    data = execute(["node", COMPILER, str(bundles), record["id"], *workers], root, home, 600,
                   "isolated Wrangler dry-run or materials")
    verify_copy(root, measured)
    require(review.sources(apps) == pinned, "source changed during build")
    bom = preflight.document(data.decode(), INVENTORY_LIMIT)
    require(bom["bomFormat"] == "CycloneDX" and bom["specVersion"] == "1.6", "inventory type")
    require(sorted(row["bom-ref"] for row in bom["components"] if row["type"] == "file") ==
            ["worker:" + app for app in workers], "Worker coverage")
    require({"name": "com.admetos.mcp:targetReviewId", "value": record["id"]} in bom["metadata"]["properties"],
            "inventory target")
    validate_owners(record, bom)
    return data


def validate_owners(record: dict, bom: dict) -> None:
    expected = record.get("ownerServices", {}).get("artifacts", {})
    services = preflight.unique(bom.get("services", []), "name")
    active = expected.keys() - set(record["suspended"])
    if "policyService" in record:
        authority = record["policyService"]
        validate_policy(authority)
        require("policy" in services and "policy" not in expected, "missing or shared policy service")
        policy = services.pop("policy")
        props = preflight.unique(policy["properties"], "name")
        require(policy["bom-ref"] == "service:policy" and props["com.admetos.mcp:active"]["value"] == "true"
                and all(props["com.admetos.mcp:" + key]["value"] == authority[key]
                        for key in ("releaseId", "conformanceId")), "policy service identity")
        active.add("policy")
    require(expected.keys() == services.keys(), "owner service inventory")
    gateway = preflight.unique(bom["dependencies"], "ref")["worker:mcp"]
    refs = [ref for ref in gateway["dependsOn"] if ref.startswith("service:")]
    require(len(refs) == len(active) and set(refs) == {"service:" + app for app in active}, "active service dependencies")
    for app, service in services.items():
        props = preflight.unique(service["properties"], "name")
        require(service["bom-ref"] == "service:" + app and
                props["com.admetos.mcp:active"]["value"] == str(app in active).lower() and
                props["com.admetos.mcp:artifactId"]["value"] == expected[app], "owner service identity")


def run() -> dict:
    parser = Parser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--check", required=True, type=Path, metavar="DIR")
    parser.add_argument("--input", required=True, type=Path, metavar="JSON")
    parser.add_argument("--owner-input", type=Path, metavar="DIR", help="Independent owners' immutable snapshot")
    parser.add_argument("--expect", required=True, metavar="REVIEW_ID")
    parser.add_argument("--store", required=True, type=Path, metavar="PNPM_STORE_PATH")
    parser.add_argument("--sbom", type=Path, metavar="NEW")
    parser.add_argument("--expect-sbom", metavar="BUILD_ID")
    options = [word.split("=", 1)[0] for word in sys.argv[1:] if word.startswith("-")]
    require(len(options) == len(set(options)), "duplicate arguments")
    args = parser.parse_args()
    require(re.fullmatch(ID, args.expect) and (args.expect_sbom is None or re.fullmatch(ID, args.expect_sbom))
            and (args.sbom or args.expect_sbom), "review or inventory arguments")
    require(args.store.is_absolute() and args.store.name == "v10" and args.store.resolve(strict=True) == args.store
            and args.store.is_dir(), "local v10 store path")
    if args.sbom:
        require(args.sbom.parent.absolute() == args.sbom.parent.resolve(strict=True) and not args.sbom.exists()
                and not args.sbom.is_symlink() and not args.sbom.absolute().is_relative_to(args.check.resolve(strict=True)),
                "new inventory path outside the target tree")
    source = read_local(args.input, FILE_LIMIT)
    record, files, _ = review.candidate(source, args.owner_input)
    require(record["id"] == args.expect, "review id")
    review.verify(args.check, files)
    with TemporaryDirectory() as temp:
        data = measure(record, files, args.store, Path(temp))
    build_id = digest(data)
    require(args.expect_sbom is None or args.expect_sbom == build_id, "inventory digest")
    require(read_local(args.input, FILE_LIMIT) == source, "input changed")
    if args.owner_input is not None:
        owners.capture(preflight.document(source.decode(), FILE_LIMIT), args.owner_input)
    review.verify(args.check, files)
    if args.sbom:
        with args.sbom.open("xb") as handle:
            handle.write(data)
    return subject(record, build_id)


def subject(record: dict, build_id: str) -> dict:
    return {
        "targetId": record["id"], "buildId": build_id, "tier": record["tier"],
        "products": sorted(({"app": row["app"], "releaseId": row["releaseId"]}
                            for row in record["releases"] if row["enabled"]), key=lambda row: row["app"]),
    }


def main() -> int:
    os.umask(0o077)
    try:
        sys.stdout.buffer.write(pretty(run()))
        return 0
    except (OSError, ValueError, TypeError, KeyError, RuntimeError, IndexError, AttributeError, subprocess.SubprocessError) as exc:
        reason = str(exc) if isinstance(exc, Invalid) else "Missing or inaccessible build input or output"
        sys.stdout.buffer.write(pretty({"ok": False, "error": reason, "approved": False, "deployed": False}))
        return 1


if __name__ == "__main__":
    sys.exit(main())
