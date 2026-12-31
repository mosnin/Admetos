"""Single-host Notes example for a service with its own authoritative ACL.

Use the companion schema on a disposable primary. No database path, grant
coordinate, host or credential comes from an argument supplied by the caller.
"""

import asyncio
import sqlite3
from collections.abc import Awaitable, Callable
from contextlib import closing
from pathlib import Path
from typing import Any

from pydantic import Field

from admetos_mcp import (
    IssuerKeys,
    LocalContext,
    LocalGrant,
    LocalKey,
    LocalProduct,
    LocalRead,
    LocalRecordGrant,
    LocalRecordTarget,
    LocalResult,
    Record,
)


class GetNote(Record):
    note_id: str = Field(min_length=1, max_length=100)


class Title(Record):
    title: str = Field(max_length=200)


_LINK = """
SELECT issuer, app, workspace, kind, subject, client_id, workspace_id, actor_id, grant_id,
       role, membership_version, active, tool, revision
FROM note_links
WHERE issuer = ? AND app = ? AND workspace = ? AND kind = ?
  AND subject = ? AND client_id = ? AND active = 1
"""
# Each explicit assignment in this example admits a person with at
# least the member role. Bind the record ID through the tenant's link.
_JOINED = """
SELECT g.issuer, g.app, g.workspace, g.kind, g.subject, g.client_id, g.workspace_id, g.actor_id, g.grant_id,
       g.role, g.membership_version, g.active, g.tool, g.revision, n.note_id, 'member' AS minimum_role
FROM note_links AS g
JOIN note_acl AS a USING (workspace_id, actor_id, grant_id)
JOIN notes AS n USING (workspace_id, note_id)
WHERE g.issuer = ? AND g.app = ? AND g.workspace = ? AND g.kind = ?
  AND g.subject = ? AND g.client_id = ? AND g.active = 1
  AND g.tool = ? AND n.note_id = ?
"""
_VISIBLE = """
FROM note_links AS g
JOIN note_acl AS a USING (workspace_id, actor_id, grant_id)
JOIN notes AS n USING (workspace_id, note_id)
WHERE g.workspace_id = ? AND g.actor_id = ? AND g.grant_id = ?
  AND g.revision = ? AND g.kind = ? AND g.tool = ? AND g.active = 1
  AND n.note_id = ?
"""
_TITLE = (
    """
SELECT g.workspace_id, g.actor_id, g.grant_id, g.revision, g.tool, g.active,
       n.note_id, 'member' AS minimum_role, n.title
"""
    + _VISIBLE
)


def build(
    primary: Path,
    load_public_keys: Callable[[], Awaitable[dict[str, Any]]],
    *,
    redeem: Callable[[str, int], Awaitable[bool]],
) -> LocalProduct:
    uri = primary.resolve(strict=True).as_uri() + "?mode=ro"

    def one(statement: str, parameters: tuple[str, ...]) -> sqlite3.Row | None:
        with closing(sqlite3.connect(uri, uri=True, timeout=0.25)) as db:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA trusted_schema=OFF")
            rows = db.execute(statement, parameters).fetchmany(2)
            return rows[0] if len(rows) == 1 else None

    def identity(key: LocalKey) -> tuple[str, ...]:
        return key.issuer, key.app, key.workspace, key.kind, key.subject, key.client_id

    def grant(row: sqlite3.Row) -> LocalGrant:
        return LocalGrant(
            key=LocalKey(
                issuer=row["issuer"],
                app=row["app"],
                workspace=row["workspace"],
                kind=row["kind"],
                subject=row["subject"],
                client_id=row["client_id"],
            ),
            workspace_id=row["workspace_id"],
            actor_id=row["actor_id"],
            grant_id=row["grant_id"],
            active=row["active"] == 1,
            revision=str(row["revision"]),
            role=row["role"],
            membership_version=row["membership_version"],
            tools=frozenset([row["tool"]]),
        )

    async def resolve(key: LocalKey) -> LocalGrant | None:
        row = await asyncio.to_thread(one, _LINK, identity(key))
        return grant(row) if row is not None else None

    async def resolve_record(key: LocalKey, target: LocalRecordTarget) -> LocalRecordGrant | None:
        row = await asyncio.to_thread(one, _JOINED, (*identity(key), target.tool, target.record_id))
        if row is None:
            return None
        return LocalRecordGrant(
            grant=grant(row),
            tool=row["tool"],
            record_id=row["note_id"],
            minimum_role=row["minimum_role"],
            granted=row["active"] == 1,
        )

    def predicates(c: LocalContext, args: GetNote) -> tuple[str, ...]:
        return c.workspace_id, c.actor_id, c.grant_id, c.revision, c.kind, c.tool, args.note_id

    async def authorize(c: LocalContext, args: GetNote) -> bool:
        # The joined resolver already checked the assignment. Apply any
        # additional input or effective-role policy here before the debit.
        return c.kind == "person" and c.tool == "get_note" and bool(args.note_id)

    async def query(c: LocalContext, args: GetNote) -> LocalResult[Title] | None:
        # Authorization can change during redemption. Get the source fields
        # and the approved public title in the same fresh SQL statement.
        row = await asyncio.to_thread(one, _TITLE, predicates(c, args))
        if row is None:
            return None
        return LocalResult(
            workspace_id=row["workspace_id"],
            actor_id=row["actor_id"],
            grant_id=row["grant_id"],
            revision=str(row["revision"]),
            tool=row["tool"],
            granted=row["active"] == 1,
            record_id=row["note_id"],
            minimum_role=row["minimum_role"],
            value=Title(title=row["title"]),
        )

    read = LocalRead(
        name="get_note",
        description="Read one note title the current person can see.",
        scopes=("context:read",),
        principals=("person",),
        read_ticket="fixed-single-use",
        arguments=GetNote,
        result=Title,
        record_id_field="note_id",
        authorize=authorize,
        query=query,
    )
    return LocalProduct(
        "notes",
        "https://notes.example.org/mcp",
        [read],
        version="1.0.0",
        issuer="https://accounts.example.org",
        keys=IssuerKeys(load_public_keys),
        resolve=resolve,
        resolve_record=resolve_record,
        redeem=redeem,
    )
