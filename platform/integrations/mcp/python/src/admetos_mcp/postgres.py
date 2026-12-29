"""Optional PostgreSQL primary for single-use product reads. No driver import."""

import re
import time
from collections.abc import Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from typing import Protocol

from .redemptions import _Redeem

# These two strings have an installed-wheel parity check against @admetos/sdk.
POSTGRES_READ_REDEMPTIONS_SQL = """create schema if not exists admetos_mcp;
revoke all on schema admetos_mcp from public;
create table admetos_mcp.read_redemptions (
  ticket text collate "C" primary key check (ticket ~ '^sha256:[0-9a-f]{64}$'),
  expires_at bigint not null check (expires_at > 0)
);
revoke all on table admetos_mcp.read_redemptions from public;
create index mcp_read_expiry on admetos_mcp.read_redemptions (expires_at);
alter table admetos_mcp.read_redemptions enable row level security;
create policy ticket_read on admetos_mcp.read_redemptions for select using (true);
create policy ticket_start on admetos_mcp.read_redemptions for insert with check
  (expires_at > extract(epoch from statement_timestamp())
  and expires_at <= floor(extract(epoch from statement_timestamp())) + 65);
create policy ticket_prune on admetos_mcp.read_redemptions for delete using
  (expires_at <= extract(epoch from statement_timestamp()) - 600);"""

_CLAIM = """with pruned as (
        delete from admetos_mcp.read_redemptions where ticket in (
          select ticket from admetos_mcp.read_redemptions
          where expires_at <= extract(epoch from statement_timestamp()) - 600
          order by expires_at, ticket limit 8
        )
      ) insert into admetos_mcp.read_redemptions (ticket, expires_at)
        select $1, $2::bigint where $2::bigint > extract(epoch from statement_timestamp())
          and $2::bigint <= floor(extract(epoch from statement_timestamp())) + 65
        on conflict (ticket) do nothing returning ticket"""


class _Connection(Protocol):
    def is_in_transaction(self) -> bool: ...

    async def fetch(self, query: str, ticket: str, expires: int, /) -> Sequence[Mapping[str, object]]: ...


class _Pool(Protocol):
    def acquire(self) -> AbstractAsyncContextManager[_Connection]: ...


def _live(expires: int) -> bool:
    now = int(time.time())
    return type(expires) is int and now < expires <= now + 65


def postgres_read_redemptions(pool: _Pool) -> _Redeem:
    """Bind one asyncpg-compatible pool to a durable primary.

    The product owns the pool, its timeouts and shutdown. Each acquisition
    must provide a dedicated idle connection in autocommit mode. Commit
    failures and cancellation propagate. Never retry an uncertain claim.
    """
    if not callable(getattr(pool, "acquire", None)):
        raise TypeError("Supply a primary connection pool")

    async def redeem(ticket: str, expires: int) -> bool:
        if (
            type(ticket) is not str
            or re.fullmatch(r"sha256:[a-f0-9]{64}", ticket) is None
            or not _live(expires)
        ):
            return False
        accepted = False
        async with pool.acquire() as db:
            if db.is_in_transaction() is not False or not _live(expires):
                return False
            rows = await db.fetch(_CLAIM, ticket, expires)
            accepted = (
                db.is_in_transaction() is False
                and len(rows) == 1
                and tuple(rows[0].keys()) == ("ticket",)
                and type(rows[0]["ticket"]) is str
                and rows[0]["ticket"] == ticket
            )
        return accepted and _live(expires)

    return redeem
