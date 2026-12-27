"""Build and verify an installed wheel, then exercise the local TypeScript gateway."""

import argparse
import os
import shutil
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
PLATFORM = HERE.parents[2]


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, help="create a new directory for the verified wheel")
    parser.add_argument(
        "--wheelhouse", type=Path, help="read pinned wheels here instead of using a package index"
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
        subprocess.run(
            [*pip, "install", *source, "--only-binary=:all:", "--require-hashes", "-r", str(HERE / "ci.txt")],
            check=True,
        )
        subprocess.run(
            [*pip, "wheel", "--no-index", "--no-build-isolation", "--no-deps", "-w", work, str(HERE)],
            check=True,
        )
        (wheel,) = dest.glob("admetos_mcp-*.whl")
        subprocess.run([*pip, "install", "--no-index", "--no-deps", str(wheel)], check=True)
        subprocess.run([*pip, "check"], check=True)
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
        print("Verified", wheel.name)


if __name__ == "__main__":
    main()
