"""Build or reproduce a local Admetos MCP target overlay. Never deploys."""
from __future__ import annotations

import argparse
import os
import re
import subprocess
import sys
from pathlib import Path

# Run with -I -B -S. Resolve only the trusted release's local modules.
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from target.inputs import (
    FILE_LIMIT,
    SERVICE_APPS,
    Invalid,
    example,
    pretty,
    products,
    read_local,
    require,
    schema,
)
from target.review import FORMAT, candidate, prepare_owners, prepare_records, publish_local, request_owner, summary, verify


class Parser(argparse.ArgumentParser):
    def error(self, message):
        raise Invalid("command arguments")


def run() -> dict:
    parser = Parser(description=__doc__, allow_abbrev=False)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--template", action="store_true", help="Print an isolated, synthetic example")
    mode.add_argument("--schema", action="store_true", help="Print the expected input shape for this source")
    mode.add_argument("--prepare-records", type=Path, metavar="NEW", help="Generate review files for new record Workers")
    mode.add_argument("--request-owner", type=Path, metavar="NEW", help="Write one scoped request for an independent Worker")
    mode.add_argument("--prepare-owners", type=Path, metavar="NEW", help="Measure inert owner inputs for review")
    mode.add_argument("--plan", action="store_true", help="Compile, check and print a redacted review with its id")
    mode.add_argument("--render", type=Path, metavar="NEW", help="Write a pinned overlay in a new directory")
    mode.add_argument("--check", type=Path, metavar="DIR", help="Reproduce and compare an existing pinned overlay")
    parser.add_argument("--records", metavar="APP,...", help="Include suspended record Workers in --template")
    parser.add_argument("--owned", metavar="APP,...", help="Include suspended independent Workers in --template")
    parser.add_argument("--app", help="The one app selected for --request-owner")
    parser.add_argument("--publisher", choices=("first-party", "independent"), help="Publisher selected for --request-owner")
    parser.add_argument("--owner-input", type=Path, metavar="DIR", help="Independent owners' immutable snapshot")
    parser.add_argument("--input", type=Path, metavar="JSON", help="Private file containing only the public target settings")
    parser.add_argument("--expect", metavar="ID", help="Independently approved sha256 review id for --render or --check")
    options = [word.split("=", 1)[0] for word in sys.argv[1:] if word.startswith("-")]
    require(len(options) == len(set(options)), "duplicate arguments")
    args = parser.parse_args()
    if args.request_owner:
        require(args.input and args.app and args.publisher and args.owner_input is None and args.expect is None
                and args.owned is None and args.records is None, "owner request arguments")
        return request_owner(read_local(args.input, FILE_LIMIT), args.request_owner, args.app, args.publisher)
    require(args.app is None and args.publisher is None, "owner request arguments")
    if args.template or args.schema:
        require(args.input is None and args.expect is None and args.owner_input is None, "command arguments")
        if args.records is not None or args.owned is not None:
            require(args.template and len(args.records or "") + len(args.owned or "") <= 41 * SERVICE_APPS, "command arguments")
            return example(products(), *(s.split(",") if s is not None else None for s in (args.records, args.owned)))
        return (example if args.template else schema)(products())
    require(args.input is not None and args.records is None and args.owned is None, "missing input or invalid options")
    if args.plan or args.prepare_records or args.prepare_owners:
        require(args.expect is None, "command arguments")
    else:
        require(args.expect is not None and re.fullmatch(r"sha256:[0-9a-f]{64}", args.expect), "required review id")
    content = read_local(args.input, FILE_LIMIT)
    if args.prepare_records:
        require(args.owner_input is None, "prepare record inputs separately")
        return prepare_records(content, args.prepare_records)
    if args.prepare_owners:
        return prepare_owners(content, args.prepare_owners, args.owner_input)
    review, files, checks = candidate(content, args.owner_input)
    if args.plan:
        return summary(review, checks, "plan")
    require(review["id"] == args.expect and read_local(args.input, FILE_LIMIT) == content, "review id or input changed")
    if args.render:
        publish_local(args.render, files)
        return summary(review, checks, "render")
    verify(args.check, files)
    return summary(review, checks, "check")


def main() -> int:
    os.umask(0o077)
    try:
        sys.stdout.buffer.write(pretty(run()))
        return 0
    except (OSError, ValueError, KeyError, AttributeError, IndexError, RuntimeError, TypeError, subprocess.SubprocessError) as exc:
        reason = str(exc) if isinstance(exc, Invalid) else "Missing, malformed or inaccessible input or output"
        sys.stdout.buffer.write(pretty({
            "format": FORMAT, "ok": False, "error": reason, "approved": False, "deployed": False, "verifiedLive": False,
        }))
        return 1


if __name__ == "__main__":
    sys.exit(main())
