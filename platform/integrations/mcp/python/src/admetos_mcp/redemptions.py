"""One shared redemption primary, a local SQLite implementation and a fixture check."""

import asyncio
import re
import sqlite3
import time
from collections import deque
from collections.abc import Awaitable, Callable
from contextlib import closing
from pathlib import Path
from threading import Lock
from typing import TypeVar
from uuid import uuid4
from weakref import WeakValueDictionary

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


_CHUNK = 32
_PENDING = 512
_Entry = tuple[str, int, asyncio.Future[bool]]


def _write(uri: str, claims: list[tuple[str, int]]) -> list[bool]:
    # One SQLite writer, one commit, one result per fingerprint. There
    # are no domain reads here. A worker never touches the ASGI futures.
    with closing(sqlite3.connect(uri, uri=True, isolation_level=None, timeout=1)) as conn:
        # A single RETURNING statement already commits on exhaustion.
        # Keep its autocommit path for quiet services.
        if len(claims) > 1:
            conn.execute("begin immediate")
        accepted = [
            conn.execute(_REDEEM, (ticket, expires)).fetchall() == [(ticket,)] for ticket, expires in claims
        ]
        if len(claims) > 1:
            conn.execute("commit")
        if conn.in_transaction:
            raise sqlite3.DatabaseError("Unknown ticket commit")
    return accepted


def _live(expires: int) -> bool:
    now = int(time.time())
    return now < expires <= now + 65


class _Writer:
    """One event loop serializes only its own writes to this file."""

    def __init__(self, loop: asyncio.AbstractEventLoop, uri: str):
        self.loop = loop
        self.uri = uri
        self.waiting: deque[_Entry] = deque()
        self.busy = False
        self.active = 0

    async def submit(self, ticket: str, expires: int) -> bool:
        if self.active + len(self.waiting) >= _PENDING:
            return False
        reply = self.loop.create_future()
        self.waiting.append((ticket, expires, reply))
        if not self.busy:
            self.busy = True
            self.loop.call_soon(self._start)
        # Cancellation drops an unselected entry. Once the worker has
        # the batch, it can commit even if every requester disconnects.
        return await reply and _live(expires)

    def _start(self) -> None:
        entries: list[_Entry] = []
        while self.waiting and len(entries) < _CHUNK:
            entry = self.waiting.popleft()
            _, expires, reply = entry
            if reply.done():
                continue
            if not _live(expires):
                reply.set_result(False)
                continue
            entries.append(entry)
        if not entries:
            self.busy = False
            return
        self.active = len(entries)
        claims = [(ticket, expires) for ticket, expires, _ in entries]
        try:
            work = self.loop.run_in_executor(None, _write, self.uri, claims)
        except (RuntimeError, OSError):
            # The executor can stop while an ASGI process drains.
            self._finish(entries, [])
            return
        work.add_done_callback(lambda done: self._complete(entries, done))

    def _complete(self, entries: list[_Entry], work: asyncio.Future[list[bool]]) -> None:
        # Observe failures even if all waiters have gone away. A missing
        # acknowledgement never leads to a second insert.
        failed = work.cancelled() or work.exception() is not None
        self._finish(entries, [] if failed else work.result())

    def _finish(self, entries: list[_Entry], accepted: list[bool]) -> None:
        self.active = 0
        for i, (_, _, reply) in enumerate(entries):
            if not reply.done():
                reply.set_result(len(accepted) == len(entries) and accepted[i] is True)
        if self.waiting:
            self.loop.call_soon(self._start)
        else:
            self.busy = False


_writers: WeakValueDictionary[tuple[asyncio.AbstractEventLoop, str], _Writer] = WeakValueDictionary()
_lock = Lock()


def _writer(uri: str) -> _Writer:
    loop = asyncio.get_running_loop()
    key = (loop, uri)
    # Share across independently opened handles. The registry holds no
    # idle writer, connection, token, identity or authorization decision.
    with _lock:
        writer = _writers.get(key)
        if writer is None:
            writer = _Writer(loop, uri)
            _writers[key] = writer
    return writer


def sqlite_read_redemptions(database: Path) -> _Redeem:
    """Bind to an existing, migrated database on a trusted local filesystem.

    Up to 32 queued claims share a commit. SQLite remains the authority
    across event loops and processes. Never retry a missing response.
    """
    uri = database.resolve(strict=True).as_uri() + "?mode=rw"

    async def redeem(ticket: str, expires: int) -> bool:
        return (
            type(ticket) is str
            and re.fullmatch(r"sha256:[a-f0-9]{64}", ticket) is not None
            and type(expires) is int
            and _live(expires)
            and await _writer(uri).submit(ticket, expires)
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
