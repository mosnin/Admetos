"""One primary SQLite file shared by every process of a local product."""

import asyncio
import re
import sqlite3
import time
from collections.abc import Awaitable, Callable
from contextlib import closing
from pathlib import Path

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


def sqlite_read_redemptions(database: Path) -> Callable[[str, int], Awaitable[bool]]:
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
