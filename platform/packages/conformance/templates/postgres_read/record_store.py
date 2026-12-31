"""Product-side reader using asyncpg's default UUID and jsonb codecs."""

import re
from collections.abc import Mapping, Sequence
from typing import Any, Generic, Protocol, TypeVar
from uuid import UUID

from admetos_mcp import (
    LocalContext,
    LocalGrant,
    LocalKey,
    LocalRecordGrant,
    LocalRecordTarget,
    LocalResult,
    Record,
)

LINK = "select * from admetos_read.identify($1,$2,$3,$4,$5,$6)"
ADMIT = "select * from admetos_read.admit($1,$2,$3,$4,$5,$6,$7,$8)"
PROJECT = "select * from admetos_read.project($1::uuid,$2,$3,$4,$5::bigint,$6)"

Output = TypeVar("Output", bound=Record)
Row = Mapping[str, Any]


class Reader(Protocol):
    async def fetch(self, query: str, /, *args: object) -> Sequence[Row]: ...


def identity(k: LocalKey) -> tuple[str, ...]:
    return (k.issuer, k.app, k.workspace, k.kind, k.subject, k.client_id)


def grant(row: Row | None) -> LocalGrant | None:
    if row is None or row["kind"] != "person":
        return None
    version = row["membership_version"]
    if type(version) is not str or not re.fullmatch(r"[1-9][0-9]{0,15}", version) or int(version) >= 2**53:
        return None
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
        revision=row["revision"],
        membership_version=int(version),
        tools=frozenset([row["tool"]]),
        active=row["active"],
        role=row["role"],
    )


class RecordStore(Generic[Output]):
    def __init__(self, primary: Reader, issuer: str, app: str, tool: str, result: type[Output]):
        if not callable(getattr(primary, "fetch", None)):
            raise TypeError("Supply the product reader")
        self.primary = primary
        self.issuer = issuer
        self.app = app
        self.tool = tool
        self.result = result

    async def _one(self, sql: str, *args: object) -> Row | None:
        rows = await self.primary.fetch(sql, *args)
        return rows[0] if len(rows) == 1 and rows[0]["tool"] == self.tool else None

    def _accepts(self, key: LocalKey) -> bool:
        return key.kind == "person" and key.app == self.app and key.issuer == self.issuer

    async def resolve(self, key: LocalKey) -> LocalGrant | None:
        if not self._accepts(key):
            return None
        return grant(await self._one(LINK, *identity(key)))

    async def resolve_record(self, key: LocalKey, target: LocalRecordTarget) -> LocalRecordGrant | None:
        if not self._accepts(key) or target.tool != self.tool:
            return None
        row = await self._one(ADMIT, *identity(key), target.tool, target.record_id)
        link = grant(row)
        if row is None or link is None or row["object_id"] != target.record_id:
            return None
        return LocalRecordGrant(
            grant=link,
            tool=row["tool"],
            record_id=row["object_id"],
            minimum_role=row["minimum_role"],
            granted=row["granted"],
        )

    async def project(self, c: LocalContext, record_id: str) -> LocalResult[Output] | None:
        if c.kind != "person" or c.tool != self.tool:
            return None
        row = await self._one(
            PROJECT, UUID(c.grant_id), c.workspace_id, c.actor_id, c.tool, int(c.revision), record_id
        )
        if row is None or row["object_id"] != record_id or type(row["document"]) is not str:
            return None
        return LocalResult(
            workspace_id=row["workspace_id"],
            actor_id=row["actor_id"],
            grant_id=row["grant_id"],
            revision=row["revision"],
            tool=row["tool"],
            record_id=row["object_id"],
            minimum_role=row["minimum_role"],
            granted=row["granted"],
            value=self.result.model_validate_json(row["document"], strict=True, extra="forbid"),
        )
