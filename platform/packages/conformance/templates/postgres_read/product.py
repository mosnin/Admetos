"""Person-only PostgreSQL reads. Mount service() on the exact product URL."""

import json
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextlib import AbstractAsyncContextManager
from hashlib import sha256
from pathlib import Path
from typing import Any, Protocol
from urllib.parse import urlsplit

import rfc8785
from admetos_mcp import (
    LocalContext,
    LocalProduct,
    LocalRead,
    LocalResult,
    PublicKeys,
    Record,
    postgres_read_redemptions,
)
from pydantic import ConfigDict, Field

from .record_store import Reader, RecordStore

HERE = Path(__file__).resolve().parent
SETTINGS = json.loads((HERE / "service.json").read_bytes())
MANIFEST = json.loads((HERE / "admetos.app.json").read_bytes())
ISSUER, APP, URL = (SETTINGS[key] for key in ("issuer", "appId", "url"))
TOOL = "get_record"
FILES = (
    "product.mjs",
    "store.mjs",
    "__init__.py",
    "product.py",
    "record_store.py",
    "migrations/01-links.sql",
    "migrations/02-product.sql",
    "migrations/03-api.sql",
    "migrations/04-tickets.sql",
    "migrations/05-grants.sql",
)
HASHES = [[name, sha256((HERE / name).read_bytes()).hexdigest()] for name in FILES]


class Connection(Protocol):
    def is_in_transaction(self) -> bool: ...
    async def fetch(self, query: str, ticket: str, expires: int, /) -> Sequence[Mapping[str, object]]: ...


class Tickets(Protocol):
    def acquire(self) -> AbstractAsyncContextManager[Connection]: ...


class Closed:
    async def fetch(self, query: str, /, *args: object) -> Sequence[Mapping[str, Any]]:
        raise PermissionError()


async def _unavailable() -> PublicKeys:
    raise PermissionError()


async def _refuse(_: str, __: int) -> bool:
    return False


class WireRecord(Record):
    model_config = ConfigDict(json_schema_extra={"$schema": "https://json-schema.org/draft/2020-12/schema"})


class Lookup(WireRecord):
    id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,80}$")


class Title(WireRecord):
    title: str = Field(min_length=1, max_length=160)


def _build(
    reader: Reader, keys: Callable[[], Awaitable[PublicKeys]], redeem: Callable[[str, int], Awaitable[bool]]
) -> LocalProduct:
    store = RecordStore(reader, ISSUER, APP, TOOL, Title)

    async def allow(c: LocalContext, args: Lookup) -> bool:
        # The assignment was checked in resolve_record. Add further rules here.
        return c.kind == "person" and c.tool == TOOL and bool(args.id)

    async def query(c: LocalContext, args: Lookup) -> LocalResult[Title] | None:
        return await store.project(c, args.id)

    read = LocalRead(
        name=TOOL,
        description="Read the title of one assigned workspace record.",
        arguments=Lookup,
        result=Title,
        record_id_field="id",
        scopes=("context:read",),
        principals=("person",),
        read_ticket="fixed-single-use",
        authorize=allow,
        query=query,
    )
    return LocalProduct(
        APP,
        URL,
        [read],
        version="1.0.0",
        issuer=ISSUER,
        keys=keys,
        redeem=redeem,
        resolve=store.resolve,
        resolve_record=store.resolve_record,
    )


def review() -> dict[str, Any]:
    catalog = _build(Closed(), _unavailable, _refuse).catalog
    if (
        MANIFEST["id"] != APP
        or MANIFEST["mcp"] != catalog.mcp
        or urlsplit(ISSUER).path
        or urlsplit(URL).netloc == urlsplit(ISSUER).netloc
    ):
        raise ValueError("Check the product identity, ticket minimum and issuer")
    body = ["admetos.postgres-read/v1", SETTINGS, MANIFEST, catalog.listing["tools"], HASHES]
    return {"pin": "sha256:" + sha256(rfc8785.dumps(body)).hexdigest(), "approved": False, "hashes": HASHES}


def service(
    *, expected: str, reader: Reader, tickets: Tickets, keys: Callable[[], Awaitable[PublicKeys]]
) -> LocalProduct:
    if review()["pin"] != expected or id(reader) == id(tickets):
        raise ValueError("Supply a reviewed release and separate primary pools")
    return _build(reader, keys, postgres_read_redemptions(tickets))
