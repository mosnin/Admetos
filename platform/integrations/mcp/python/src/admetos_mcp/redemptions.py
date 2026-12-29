"""One shared redemption primary, a local SQLite implementation and a fixture check."""

import asyncio
import re
import sqlite3
import time
from collections.abc import Awaitable, Callable
from contextlib import closing
from pathlib import Path
from typing import TypeVar
from uuid import uuid4

from ._codec import digest

_Redeem = Callable[[str, int], Awaitable[bool]]
_T = TypeVar("_T")

READ_REDEMPTIONS_SQL = """create table if not exists admetos_mcp_read_redemptions (
  ticket text primary key check (length(ticket) = 71 and substr(ticket, 1, 7) = 'sha256:'
    and substr(ticket, 8) not glob '*[^a-f0-9]*'),
  expires_at integer not null check (typeof(expires_at) = 'integer' and expires_at > 0)
) without rowid;
create index if not exists admetos_mcp_read_expiry on admetos_mcp_read_redemptions (expires_at);
create trigger if not exists admetos_mcp_read_cleanup after insert on admetos_mcp_read_redemptions
begin
  delete from admetos_mcp_read_redemptions where ticket in (
    select ticket from admetos_mcp_read_redemptions
    where expires_at <= unixepoch() - 600 order by expires_at limit 8
  );
end;"""

_REDEEM = """
insert into admetos_mcp_read_redemptions (ticket, expires_at)
select ?1, ?2 where ?2 > unixepoch() and ?2 <= unixepoch() + 65
on conflict (ticket) do nothing returning ticket
"""


def sqlite_read_redemptions(database: Path) -> _Redeem:
    """Bind to an existing, migrated database on a trusted local filesystem.

    A worker thread owns the connection and commits one atomic claim even
    if the waiting request disconnects. A timeout must never cause a retry.
    """
    uri = database.resolve(strict=True).as_uri() + "?mode=rw"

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


async def _parallel(count: int, action: Callable[[int], Awaitable[_T]]) -> list[_T]:
    async def run(index: int) -> _T:
        return await action(index)

    async with asyncio.TaskGroup() as group:
        tasks = [group.create_task(run(i)) for i in range(count)]
    return [task.result() for task in tasks]


async def verify_read_redemptions(
    open_client: Callable[[int], Awaitable[_Redeem]],
) -> dict[str, object]:
    """Run the shared store contract against a disposable primary only.

    Open a new redeem callback for each index, including one after the
    race. The caller owns teardown. The check writes real test rows.
    """
    protocol = "admetos.mcp-read-redemptions/v1"
    count = 32
    stage = "handles"

    def failed() -> dict[str, object]:
        return {"format": protocol, "approved": False, "ok": False, "stage": stage}

    try:
        async with asyncio.timeout(60):
            clients = await _parallel(count, open_client)
            if not all(callable(c) for c in clients):
                return failed()
            nonce = str(uuid4())
            first, second, *distinct = [digest([protocol, nonce, i]) for i in range(count + 2)]
            now = int(time.time())
            expires = now + 45
            stage = "deadline"
            if await clients[0](first, now) is not False or await clients[0](second, now + 3600) is not False:
                return failed()

            stage = "race"
            claims = await _parallel(count, lambda i: clients[i](first, expires))
            if sum(v is True for v in claims) != 1 or sum(v is False for v in claims) != count - 1:
                return failed()

            stage = "independent"
            claims = await _parallel(count, lambda i: clients[i](distinct[i], expires))
            if not all(v is True for v in claims):
                return failed()

            stage = "fresh-handle"
            last = await open_client(count)
            if (
                await last(second, expires) is not True
                or await clients[0](second, expires) is not False
                or await last(first, expires + 1) is not False
            ):
                return failed()
            claims = await _parallel(count, lambda i: last(distinct[i], expires))
            if not all(v is False for v in claims) or time.time() >= expires:
                return failed()
            return {
                "format": protocol,
                "approved": False,
                "ok": True,
                "contenders": count,
                "unique": count + 2,
                "repeats": count * 2 + 1,
            }
    except Exception:  # noqa: BLE001 - redact all fixture and database errors
        return failed()
