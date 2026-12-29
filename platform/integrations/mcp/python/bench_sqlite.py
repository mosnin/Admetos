"""Compare the current SQLite writer with rc7's independent-connection pattern.

Run this script with the reviewed interpreter and the installed rc8 wheel.
Only randomly named temporary files and synthetic fingerprints are used.
"""

import argparse
import asyncio
import json
import platform
import re
import sqlite3
import time
from collections.abc import Callable
from contextlib import closing
from importlib.metadata import version
from pathlib import Path
from statistics import median
from tempfile import TemporaryDirectory
from typing import Any

from admetos_mcp import READ_REDEMPTIONS_SQL, sqlite_read_redemptions
from admetos_mcp._codec import digest
from admetos_mcp.redemptions import _CHUNK, _REDEEM, _Redeem


def independent(path: Path) -> _Redeem:
    uri = path.resolve(strict=True).as_uri() + "?mode=rw"

    def claim(ticket: str, expires: int) -> bool:
        with closing(sqlite3.connect(uri, uri=True, isolation_level=None, timeout=1)) as conn:
            rows = conn.execute(_REDEEM, (ticket, expires)).fetchall()
            return rows == [(ticket,)] and not conn.in_transaction

    async def redeem(ticket: str, expires: int) -> bool:
        now = int(time.time())
        return (
            type(ticket) is str
            and re.fullmatch(r"sha256:[a-f0-9]{64}", ticket) is not None
            and type(expires) is int
            and now < expires <= now + 65
            and await asyncio.to_thread(claim, ticket, expires)
            and time.time() < expires
        )

    return redeem


async def measure(factory: Callable[[Path], _Redeem], count: int) -> dict[str, int]:
    with TemporaryDirectory() as directory:
        path = Path(directory) / "primary.sqlite"
        with closing(sqlite3.connect(path)) as db:
            db.executescript(READ_REDEMPTIONS_SQL)
            handles = [factory(path) for _ in range(count)]
            tickets = [digest(["synthetic", i]) for i in range(count)]
            expires = int(time.time()) + 60
            begin = time.perf_counter_ns()
            answers = await asyncio.gather(
                *(client(ticket, expires) for client, ticket in zip(handles, tickets, strict=True)),
                return_exceptions=True,
            )
            elapsed = (time.perf_counter_ns() - begin) // 1000
            rows = {r[0] for r in db.execute("select ticket from admetos_mcp_read_redemptions")}
            granted = {key for key, ok in zip(tickets, answers, strict=True) if ok is True}
            if rows != granted or not rows.issubset(tickets):
                raise RuntimeError("Writer and durable rows disagree")
            for result in answers:
                if type(result) is bool:
                    continue
                if isinstance(result, sqlite3.OperationalError) and result.sqlite_errorcode in (
                    sqlite3.SQLITE_BUSY,
                    sqlite3.SQLITE_LOCKED,
                ):
                    continue
                raise RuntimeError("Unexpected failure in synthetic round")
            return {"us": elapsed, "stored": len(rows), "refused": count - len(rows)}


async def main(repeats: int, *, single: bool) -> dict[str, Any]:
    rounds: list[dict[str, Any]] = []
    modes = {"independent": independent, "queued": sqlite_read_redemptions}
    widths = [1] if single else [1, 8, 32, 64, 128]
    for factory in modes.values():
        await measure(factory, widths[0] if single else 8)
    for i in range(repeats):
        for j, width in enumerate(widths if i % 2 == 0 else reversed(widths)):
            order = list(modes) if (i + j) % 2 == 0 else list(reversed(modes))
            rounds.append(
                {"width": width, "order": order, **{k: await measure(modes[k], width) for k in order}}
            )
    totals: list[dict[str, Any]] = []
    for width in widths:
        samples = [item for item in rounds if item["width"] == width]
        totals.append(
            {
                "width": width,
                **{
                    mode: {
                        "medianUs": median(r[mode]["us"] for r in samples),
                        "refused": sum(r[mode]["refused"] for r in samples),
                    }
                    for mode in modes
                },
            }
        )
    result = {
        "format": "admetos.mcp-sqlite-claims/v1",
        "approved": False,
        "python": platform.python_version(),
        "sqlite": sqlite3.sqlite_version,
        "package": version("admetos-mcp"),
        "chunk": _CHUNK,
        "repetitions": repeats,
        "totals": totals,
        "rounds": rounds,
    }
    if any(row["queued"]["refused"] for row in totals):
        raise RuntimeError("The queued writer refused an independent claim")
    return result


async def record() -> dict[str, Any]:
    singles = await main(100, single=True)
    groups = await main(8, single=False)
    return {
        "format": "admetos.mcp-sqlite-trials/v1",
        **{k: groups[k] for k in ("approved", "python", "sqlite", "package", "chunk")},
        "fields": ["width", "first", "independentUs", "queuedUs", "independentRows", "queuedRows"],
        "pairs": [
            [
                r["width"],
                r["order"][0],
                r["independent"]["us"],
                r["queued"]["us"],
                r["independent"]["stored"],
                r["queued"]["stored"],
            ]
            for r in singles["rounds"] + groups["rounds"]
        ],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--record", action="store_true", help="run the fixed single and burst release comparison"
    )
    parser.add_argument("--single", action="store_true", help="only compare individual claims")
    parser.add_argument("--repetitions", type=int, default=8, help="paired rounds per width, 1 to 100")
    options = parser.parse_args()
    if not 1 <= options.repetitions <= 100:
        parser.error("Choose 1 to 100 paired rounds")
    if options.record and (options.single or options.repetitions != 8):
        parser.error("Run --record alone")
    output = asyncio.run(record() if options.record else main(options.repetitions, single=options.single))
    print(json.dumps(output, indent=2))
