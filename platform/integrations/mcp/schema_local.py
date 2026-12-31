"""Run every checked-in migration against disposable local D1. No remote mode."""
from __future__ import annotations

import os
from pathlib import Path
import subprocess
import sys
import tempfile

from schema_check import SOURCE, encode, run


def command_timeout(action: str, migrations: int) -> int:
    # Wrangler starts local Worker runtimes across the full migration
    # history. The final read-only comparison still runs once per service.
    if action == "migrations":
        return min(900, max(180, 60 + 12 * migrations))
    return 180


def main() -> int:
    if len(sys.argv) != 1:
        print("This local rehearsal takes no arguments.", file=sys.stderr)
        return 2
    wrangler = SOURCE / "e2e/node_modules/wrangler/bin/wrangler.js"
    if not wrangler.is_file():
        print("Install the frozen platform workspace before running the D1 rehearsal.", file=sys.stderr)
        return 2
    with tempfile.TemporaryDirectory(prefix="admetos-schema-") as directory:
        state = Path(directory)
        plan = state / "plan"
        inputs = run("plan", plan)
        environment = {
            "PATH": os.environ["PATH"], "HOME": str(state), "CI": "1",
            "DO_NOT_TRACK": "1", "WRANGLER_SEND_METRICS": "false",
            "CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV": "false",
        }
        for spec in inputs["databases"]:
            service = spec["service"]
            print("Checking local D1 for", service, file=sys.stderr, flush=True)
            d1 = ["node", str(wrangler), "d1"]
            shared = [spec["binding"], "--local", "--persist-to", str(state / service)]
            statement = (plan / (service + ".sql")).read_text(encoding="utf-8")
            try:
                for command in [
                    ["migrations", "apply", *shared],
                    ["execute", *shared, "--command", statement, "--json"],
                ]:
                    timeout = command_timeout(command[0], spec["migrations"])
                    reply = subprocess.run(d1 + command, cwd=SOURCE / "apps" / service, env=environment,
                                           capture_output=True, stdin=subprocess.DEVNULL, timeout=timeout, check=True)
                (plan / (service + ".json")).write_bytes(reply.stdout)
            except subprocess.TimeoutExpired:
                print("Local D1 exceeded", timeout, "seconds for", service, command[0], file=sys.stderr)
                return 2
            except (OSError, subprocess.SubprocessError):
                print("Local D1 failed for", service, command[0], file=sys.stderr)
                return 2
        result = run("check", plan)
        print(encode({**result, "mode": "local"}))
        return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
