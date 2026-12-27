#!/usr/bin/env python3
"""Compare a client ZIP with a fresh offline build from this trusted checkout."""
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path
import stat
import subprocess
import sys
from tempfile import TemporaryDirectory

from pack import PLUGINS, archive_bytes, checked_files


def compare(file: Path, expected: bytes) -> bool:
    # Never use a parser, extract or execute any part of the supplied ZIP.
    # Only the locally built reference controls how many bytes we read.
    info = file.lstat()
    if not stat.S_ISREG(info.st_mode) or info.st_size != len(expected):
        return False
    with file.open("rb") as stream:
        return stream.read(len(expected) + 1) == expected


def verify(args: argparse.Namespace) -> int:
    with TemporaryDirectory(prefix="admetos-mcp-review-") as tmp:
        trusted = Path(__file__).resolve().parent
        directory = Path(tmp) / "reference"
        subprocess.run([
            "node", str(trusted / "build.mjs"), "--out", str(directory),
            "--workspace", args.workspace, "--issuer", args.issuer, "--base", args.base,
            "--surface", args.surface,
            *[flag for name in args.product for flag in ("--product", name)],
        ], cwd=trusted, check=True, capture_output=True, timeout=30)
        files, version = checked_files(directory)
        if args.client == "kit":
            files["SHA256SUMS"] = (directory / "SHA256SUMS").read_bytes()
        expected = archive_bytes(files, args.client)
        if not compare(args.file, expected):
            print("Package does not match the selected build. Do not install it.", file=sys.stderr)
            return 1
        print(json.dumps({
            "verified": True, "client": args.client, "version": version, "surface": args.surface,
            "bytes": len(expected), "sha256": hashlib.sha256(expected).hexdigest(),
        }, sort_keys=True))
        return 0


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("file", type=Path)
    parser.add_argument("--client", choices=(*PLUGINS, "kit"), required=True)
    parser.add_argument("--workspace", required=True)
    parser.add_argument("--base", required=True)
    parser.add_argument("--issuer", required=True)
    parser.add_argument("--product", action="append", default=[], help="One selected product guide per flag")
    parser.add_argument("--surface", choices=("core", "all"), required=True)
    try:
        sys.exit(verify(parser.parse_args()))
    except (OSError, ValueError, subprocess.SubprocessError):
        print("Could not verify the package. Check the trusted tools, settings and file.", file=sys.stderr)
        sys.exit(2)
