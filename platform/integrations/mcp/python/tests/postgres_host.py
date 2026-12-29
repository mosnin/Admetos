"""Private fixture. The companion Node test owns the disposable Unix socket."""

import asyncio
import json
import os
import re
import sys
import time
from contextlib import AsyncExitStack, asynccontextmanager
from pathlib import Path

import asyncpg

from admetos_mcp import POSTGRES_READ_REDEMPTIONS_SQL, postgres_read_redemptions, verify_read_redemptions
from admetos_mcp.postgres import _CLAIM


async def main(directory):
    # No DSN, remote address, production credentials or ambient configuration.
    root = Path(directory)
    if (
        not re.fullmatch(r"/tmp/admetos-mcp-[a-zA-Z0-9]{6}", directory)
        or root.resolve() != root
        or root.stat().st_uid != os.getuid()
        or root.stat().st_mode & 0o077
        or not (root / ".s.PGSQL.5432").is_socket()
    ):
        raise ValueError("Expected a private test socket")
    data = json.loads(sys.stdin.buffer.read(16384))
    async with AsyncExitStack() as stack:

        async def open_pool(size):
            return await stack.enter_async_context(
                asyncpg.create_pool(
                    host=directory,
                    port=5432,
                    database="postgres",
                    user="product",
                    ssl=False,
                    min_size=1,
                    max_size=size,
                    timeout=5,
                    command_timeout=10,
                    server_settings={"application_name": "python-redemptions", "statement_timeout": "8000"},
                )
            )

        pool = await open_pool(8)
        redeem = postgres_read_redemptions(pool)
        expiry = int(time.time()) + 60
        # Both languages queue this wave behind one test-only database lock.
        results = await asyncio.gather(*(redeem(ticket, expiry) for ticket in data["shared"]))
        previous = await asyncio.gather(*(redeem(ticket, expiry) for ticket in data["spent"]))

        class Transaction:
            @asynccontextmanager
            async def acquire(self):
                async with pool.acquire() as db, db.transaction():
                    yield db

        refused = await postgres_read_redemptions(Transaction())(data["outer"], expiry)

        async def connect(_):
            return postgres_read_redemptions(await open_pool(1))

        report = await verify_read_redemptions(connect)
        print(
            json.dumps(
                {
                    "schema": POSTGRES_READ_REDEMPTIONS_SQL,
                    "statement": _CLAIM,
                    "report": report,
                    "shared": results,
                    "refusedOuter": refused is False,
                    "spent": previous,
                }
            )
        )


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
