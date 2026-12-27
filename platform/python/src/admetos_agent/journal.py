"""A dedicated private SQLite caller log shared with @admetos/sdk/records."""

import os
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from ._wire import canonical, decode, integer, invalid, mapping, shape
from .errors import AdmetosError
from .records import _OP, Agent, Expected, Source, instant, latest, parts, pattern

_TABLE = (
    "CREATE TABLE admetos_sdk_v1 (k TEXT PRIMARY KEY, v TEXT NOT NULL, queue TEXT, at INTEGER) WITHOUT ROWID"
)
_INDEX = "CREATE INDEX admetos_sdk_due_v1 ON admetos_sdk_v1(queue, at, k) WHERE queue IS NOT NULL"
# Bound bytes, preserving embedded NULs for the strict JSON reader.
_READ = "SELECT substr(CAST(v AS BLOB),1,65537),typeof(v),queue,at FROM admetos_sdk_v1 WHERE k=?"


@dataclass(frozen=True, slots=True, repr=False)
class Hold:
    """Private handle. It neither authorizes execution nor identifies a public endpoint."""

    id: str
    expires_at: str

    def __post_init__(self) -> None:
        pattern(self.id, r"apr_[0-9a-z]{26}")
        instant(self.expires_at)


@dataclass(frozen=True, slots=True, repr=False)
class Attempt:
    """An existing claim, even if the original process stopped before sending."""

    expected: Expected
    untrusted: Source | None
    hold: Hold | None = None
    continued: bool = False


@dataclass(frozen=True, slots=True)
class Claim:
    kind: Literal["claimed", "observe", "conflict"]
    attempt: Attempt | None = None


def _entry(data: object) -> Attempt:
    row = mapping(data)
    version = integer(row.get("attemptVersion"), 1, 2)
    if version == 1:
        shape(row, "attemptVersion expected", "untrusted approval")
        # Older logs may have only an approval id. Leave them intact. Without
        # the expiry and proposal binding, never surface a resumable hold.
        if "approval" in row:
            pattern(row["approval"], r"apr_[0-9a-z]{26}")
        hold = None
    else:
        shape(
            row, "attemptVersion expected approval approvalExpiresAt", "untrusted proposalLabel continuation"
        )
        if "continuation" in row and row["continuation"] != "claimed":
            invalid()
        if "proposalLabel" in row:
            Source.parse(row["proposalLabel"])
        hold = Hold(row["approval"], row["approvalExpiresAt"])
    source = Source.parse(row["untrusted"]) if "untrusted" in row else None
    return Attempt(Expected.parse(row["expected"]), source, hold, "continuation" in row)


def _encode(
    expected: Expected, source: Source | None, hold: Hold | None = None, proposal: Source | None = None
) -> str:
    data: dict[str, object] = {"attemptVersion": 1, "expected": expected.wire()}
    if source is not None:
        data["untrusted"] = source.wire()
    if hold is not None:
        data.update(attemptVersion=2, approval=hold.id, approvalExpiresAt=hold.expires_at)
        if proposal is not None:
            data["proposalLabel"] = proposal.wire()
    return canonical(data, limit=65536)


@dataclass(frozen=True, slots=True, repr=False, init=False)
class Journal:
    """Open an existing caller database. First use requires explicit create().

    Each method takes one short local transaction on a fresh connection.
    Share one private file with every host for this logical caller. No
    automatic re-creation, truncation, retry or authorization is provided.
    """

    agent: Agent
    _path: Path
    _file: tuple[int, int]

    def __init__(self, path: str | Path, agent: Agent) -> None:
        if type(agent) is not Agent:
            invalid()
        path = Path(path).absolute()
        try:
            if not path.is_file() or path.is_symlink():
                raise AdmetosError("storage")
            st = path.stat()
        except OSError:
            raise AdmetosError("storage") from None
        object.__setattr__(self, "agent", agent)
        object.__setattr__(self, "_path", path)
        object.__setattr__(self, "_file", (st.st_dev, st.st_ino))
        with self._transaction() as db:
            actual = [
                (r[1], r[2].upper(), r[3], r[5]) for r in db.execute("PRAGMA table_info(admetos_sdk_v1)")
            ]
            if actual != [
                ("k", "TEXT", 1, 1),
                ("v", "TEXT", 1, 0),
                ("queue", "TEXT", 0, 0),
                ("at", "INTEGER", 0, 0),
            ]:
                raise AdmetosError("storage")

    @classmethod
    def create(cls, path: str | Path, agent: Agent) -> "Journal":
        """Create exactly once in a private directory. Fail if the path exists."""
        if type(agent) is not Agent:
            invalid()
        path = Path(path).absolute()
        try:
            os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_RDWR, 0o600))
            db = sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, isolation_level=None)
            try:
                db.execute("PRAGMA synchronous=FULL")
                db.execute("BEGIN IMMEDIATE")
                db.execute(_TABLE)
                db.execute(_INDEX)
                db.execute("COMMIT")
            finally:
                db.close()
        except (OSError, sqlite3.Error):
            raise AdmetosError("storage") from None
        return cls(path, agent)

    @contextmanager
    def _transaction(self, *, write: bool = False) -> Iterator[sqlite3.Connection]:
        try:
            db = sqlite3.connect(
                self._path.as_uri() + "?mode=rw", uri=True, isolation_level=None, timeout=2.0
            )
            try:
                st = self._path.stat()
                # SQLite sidecars are named from the file path. A hard link
                # can route writers to two different sets of sidecars.
                if st.st_nlink != 1 or self._file != (st.st_dev, st.st_ino) or self._path.is_symlink():
                    raise AdmetosError("storage")
                db.execute("PRAGMA trusted_schema=OFF")
                db.execute("PRAGMA synchronous=FULL")
                db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
                yield db
                db.execute("COMMIT")
            finally:
                # An interrupted transaction rolls back on close. Never turn
                # a lost commit return into a fresh dispatch right.
                db.close()
        except (OSError, sqlite3.Error) as error:
            if isinstance(error, sqlite3.OperationalError) and (
                getattr(error, "sqlite_errorcode", 0) & 255
            ) in (sqlite3.SQLITE_BUSY, sqlite3.SQLITE_LOCKED):
                raise AdmetosError("storage_busy") from None
            raise AdmetosError("storage") from None

    def _slot(self, subject: str, operation: str) -> str:
        parts(subject)
        return canonical(
            [
                "admetos",
                1,
                "attempt",
                self.agent.org_id,
                subject,
                "agent",
                self.agent.agent_id,
                pattern(operation, _OP),
            ],
            limit=4096,
        )

    def _prior(self, db: sqlite3.Connection, key: str, operation: str) -> Attempt | None:
        record = db.execute(_READ, (key,)).fetchone()
        if record is None:
            return None
        if type(record[0]) is not bytes or record[1:] != ("text", None, None):
            raise AdmetosError("storage")
        try:
            result = _entry(decode(record[0], limit=65536))
            expected = result.expected
            expected.check_operation(operation)
            if (
                expected.org_id != self.agent.org_id
                or expected.agent_id != self.agent.agent_id
                or (self._slot(expected.subject, operation) != key)
            ):
                invalid()
        except AdmetosError:
            raise AdmetosError("storage") from None
        return result

    def lookup(self, subject: str, operation: str) -> Attempt | None:
        key = self._slot(subject, operation)
        with self._transaction() as db:
            return self._prior(db, key, operation)

    def claim(self, expected: Expected, operation: str, untrusted: Source | None = None) -> Claim:
        """Reserve a first send. Existing claims are permanently observation-only."""
        if type(expected) is not Expected or (untrusted is not None and type(untrusted) is not Source):
            invalid()
        if expected.org_id != self.agent.org_id or expected.agent_id != self.agent.agent_id:
            invalid()
        expected.check_operation(operation)
        key = self._slot(expected.subject, operation)
        with self._transaction(write=True) as db:
            previous = self._prior(db, key, operation)
            if previous is not None:
                return Claim("observe", previous) if previous.expected == expected else Claim("conflict")
            db.execute("INSERT INTO admetos_sdk_v1(k,v) VALUES (?,?)", (key, _encode(expected, untrusted)))
            return Claim("claimed", Attempt(expected, untrusted))

    def _finish(self, first: Attempt, operation: str, label: Source | None, hold: Hold | None) -> Attempt:
        """Update only an unchanged original claim. Never revive a removed row."""
        source = latest(first.untrusted, label)
        if hold is None and first.untrusted == source:
            return first
        key = self._slot(first.expected.subject, operation)
        before = _encode(first.expected, first.untrusted)
        after = _encode(first.expected, source, hold, first.untrusted)
        with self._transaction(write=True) as db:
            changed = db.execute(
                "UPDATE admetos_sdk_v1 SET v=? WHERE k=? AND v=? AND queue IS NULL AND at IS NULL",
                (after, key, before),
            )
            if changed.rowcount != 1:
                raise AdmetosError("storage")
        return Attempt(first.expected, source, hold)
