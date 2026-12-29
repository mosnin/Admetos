"""Build and verify an installed wheel, then exercise the local TypeScript gateway."""

import argparse
import base64
import csv
import hashlib
import io
import os
import shutil
import subprocess
import sys
import tomllib
from email.parser import BytesParser
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

HERE = Path(__file__).resolve().parent
PLATFORM = HERE.parents[2]


# Match Flit's default timestamp for generated metadata. Source mtimes
# and local build paths must not change the distributed bytes.
EPOCH = "1451606400"
MODULES = (
    "__init__.py",
    "_codec.py",
    "catalog.py",
    "identity.py",
    "local.py",
    "postgres.py",
    "product.py",
    "redemptions.py",
    "py.typed",
)


def verify_wheel(wheel: Path) -> None:
    project = tomllib.loads((HERE / "pyproject.toml").read_text(encoding="utf-8"))["project"]
    stem = "admetos_mcp-" + project["version"]
    if wheel.name != stem + "-py3-none-any.whl":
        raise ValueError("Unexpected wheel name")
    info = stem + ".dist-info/"
    files = {"admetos_mcp/" + name: HERE / "src" / "admetos_mcp" / name for name in MODULES}
    files[info + "licenses/LICENSE"] = HERE / "LICENSE"
    manifest = info + "RECORD"
    expected = {*files, manifest, info + "WHEEL", info + "METADATA"}
    with ZipFile(wheel) as archive:
        if sorted(archive.namelist()) != sorted(expected):
            raise ValueError("Unexpected or duplicate wheel entries")
        for entry in archive.infolist():
            if entry.date_time != (2016, 1, 1, 0, 0, 0):
                raise ValueError("Wheel has a local timestamp")
        if any(archive.read(name) != path.read_bytes() for name, path in files.items()):
            raise ValueError("Released content differs from source")
        if (
            archive.read("admetos_mcp/py.typed")
            or archive.read(info + "licenses/LICENSE") != (PLATFORM / "packages/sdk/LICENSE").read_bytes()
        ):
            raise ValueError("Unexpected type marker or license")
        wheel_data = BytesParser().parsebytes(archive.read(info + "WHEEL"))
        for field, value in {
            "Wheel-Version": "1.0",
            "Root-Is-Purelib": "true",
            "Tag": "py3-none-any",
        }.items():
            if wheel_data.get_all(field) != [value]:
                raise ValueError("Unexpected wheel platform or format")
        raw = archive.read(info + "METADATA")
        if raw.partition(b"\n\n")[2] != (HERE / project["readme"]).read_bytes() + b"\n":
            raise ValueError("Published description differs from source")
        metadata = BytesParser().parsebytes(raw)
        for field, value in {
            "Name": project["name"],
            "Version": project["version"],
            "Summary": project["description"],
            "Description-Content-Type": "text/markdown",
            "License-Expression": project["license"],
            "License-File": "LICENSE",
            "Requires-Python": project["requires-python"],
        }.items():
            if metadata.get_all(field) != [value]:
                raise ValueError("Unexpected wheel metadata")
        urls = sorted(f"{key}, {value}" for key, value in project["urls"].items())
        if sorted(metadata.get_all("Project-URL", [])) != urls:
            raise ValueError("Unexpected project reference")
        if sorted(metadata.get_all("Requires-Dist", [])) != sorted(project["dependencies"]):
            raise ValueError("Published dependency requirements differ from source")
        rows = csv.reader(io.StringIO(archive.read(manifest).decode("utf-8"), newline=""), strict=True)
        for name, digest, size in rows:
            if name not in expected:
                raise ValueError("Unexpected or duplicate RECORD entry")
            expected.remove(name)
            if name == manifest:
                if digest or size:
                    raise ValueError("Invalid RECORD self entry")
                continue
            content = archive.read(name)
            actual = base64.urlsafe_b64encode(hashlib.sha256(content).digest()).rstrip(b"=").decode("ascii")
            if digest != "sha256=" + actual or size != str(len(content)):
                raise ValueError("Wheel record does not match content")
        if expected:
            raise ValueError("Incomplete wheel record")


def build(pip: list[str], source: Path, target: Path) -> Path:
    target.mkdir()
    subprocess.run(
        [
            *pip,
            "wheel",
            "--no-deps",
            "--no-index",
            "--no-cache-dir",
            "--no-build-isolation",
            "-w",
            str(target),
            str(source),
        ],
        env={**os.environ, "SOURCE_DATE_EPOCH": EPOCH},
        check=True,
    )
    (wheel,) = target.glob("*.whl")
    verify_wheel(wheel)
    return wheel


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, help="create a new directory for the verified wheel")
    parser.add_argument(
        "--wheelhouse", type=Path, help="read pinned wheels here instead of using a package index"
    )
    parser.add_argument(
        "--postgres", action="store_true", help="also race Python and Node on a disposable PostgreSQL primary"
    )
    args = parser.parse_args()
    if sys.version_info < (3, 11):  # noqa: UP036 - standalone environment check
        parser.error("Use Python 3.11 or later")
    if args.out is not None and args.out.exists():
        parser.error("Choose a new output directory")
    source = []
    if args.wheelhouse is not None:
        if not args.wheelhouse.is_dir():
            parser.error("Expected a trusted wheel directory")
        source = ["--no-index", "--find-links", str(args.wheelhouse.resolve())]
    with TemporaryDirectory(prefix="admetos-python-") as work:
        dest = Path(work)
        subprocess.run([sys.executable, "-I", "-m", "venv", str(dest)], check=True)
        python = str(dest / ("Scripts/python.exe" if os.name == "nt" else "bin/python"))
        pip = [python, "-I", "-m", "pip", "--disable-pip-version-check"]
        requirements = ["-r", str(HERE / "ci.txt")]
        if args.postgres:
            requirements.extend(["-r", str(HERE / "ci-postgres.txt")])
        subprocess.run(
            [*pip, "install", *source, "--only-binary=:all:", "--require-hashes", *requirements],
            check=True,
        )
        wheel = build(pip, HERE, dest / "source-build")
        clean = dest / "inputs"
        folder = clean / "src" / "admetos_mcp"
        folder.mkdir(parents=True)
        for doc in ("pyproject.toml", "LICENSE", "README.md"):
            shutil.copyfile(HERE / doc, clean / doc)
        for name in MODULES:
            path = folder / name
            shutil.copyfile(HERE / "src" / "admetos_mcp" / name, path)
            os.utime(path, (946684800, 946684800))
        rebuilt = build(pip, clean, dest / "clean-build")
        if rebuilt.read_bytes() != wheel.read_bytes():
            raise ValueError("Wheel reproduction failed")
        subprocess.run([*pip, "install", "--no-index", "--no-deps", str(wheel)], check=True)
        subprocess.run([*pip, "check"], check=True)
        if args.postgres:
            subprocess.run(
                ["pnpm", "mcp:check:postgres", "--silent=false", "--reporter=verbose"],
                cwd=PLATFORM,
                check=True,
                env={**os.environ, "MCP_PYTHON_POSTGRES": python, "MCP_EVIDENCE": "1"},
            )
        subprocess.run(
            [python, "-I", "-B", "-m", "unittest", "discover", "-s", str(HERE / "tests")],
            check=True,
            cwd=work,
        )
        subprocess.run(
            [
                "pnpm",
                "--filter",
                "@admetos/e2e",
                "exec",
                "vitest",
                "run",
                "test/mcp-python.test.ts",
                "--silent=false",
                "--reporter=verbose",
            ],
            cwd=PLATFORM,
            check=True,
            env={**os.environ, "MCP_PYTHON": python, "MCP_EVIDENCE": "1"},
        )
        if args.out is not None:
            args.out.mkdir(mode=0o700)
            with wheel.open("rb") as f, (args.out / wheel.name).open("xb") as out:
                shutil.copyfileobj(f, out)
        print("Verified", wheel.name, "sha256:" + hashlib.sha256(wheel.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
