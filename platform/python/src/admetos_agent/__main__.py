"""Generate or check an application-specific, typed Python client."""

import argparse
import os
import sys
import tempfile
from pathlib import Path

from ._generate import generate
from .contract import Application
from .errors import AdmetosError


def main() -> int:
    parser = argparse.ArgumentParser(
        prog="python -m admetos_agent", description="Generate a typed client from a private Admetos contract."
    )
    parser.add_argument("contract", type=Path, help="reviewed contract.v1.json")
    parser.add_argument(
        "--tool",
        dest="tools",
        action="append",
        required=True,
        help="select one approved local name, repeat for up to 25",
    )
    parser.add_argument("--output", type=Path, required=True, help="generated Python module")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--check", action="store_true", help="verify existing bytes without writing")
    mode.add_argument("--replace", action="store_true", help="replace an earlier generated module")
    args = parser.parse_args()
    out: Path = args.output
    try:
        app = Application.load(args.contract, tools=args.tools)
        data = generate(app).encode("utf-8")
        if args.check:
            with out.open("rb") as file:
                if file.read(len(data) + 1) != data:
                    print("The generated module differs from the reviewed selection.", file=sys.stderr)
                    return 1
        else:
            if out.suffix != ".py" or out.is_symlink() or out.absolute() == args.contract.absolute():
                raise AdmetosError("invalid_argument")
            with tempfile.NamedTemporaryFile(dir=out.parent, delete=False) as file:
                tmp = Path(file.name)
                try:
                    file.write(data)
                    file.close()
                    if args.replace:
                        os.replace(tmp, out)
                    else:
                        os.link(tmp, out)
                finally:
                    tmp.unlink(missing_ok=True)
    except FileExistsError:
        print("Output exists. Use --check to compare or --replace to regenerate.", file=sys.stderr)
        return 1
    except AdmetosError as error:
        print(
            f"Cannot generate bindings ({error.code}). Check the local build and selected tools.",
            file=sys.stderr,
        )
        return 1
    except OSError:
        print("Check input and output paths and permissions.", file=sys.stderr)
        return 1
    print(app.contract_digest)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
