"""Mount the returned Product under your ASGI HTTP router at this exact HTTPS endpoint."""

from collections.abc import Awaitable, Callable
from typing import Any, Protocol

from pydantic import Field

from admetos_mcp import Access, Catalog, IssuerKeys, Principal, Product, Read, Record


class GetNote(Record):
    note_id: str = Field(min_length=1, max_length=100)


class Title(Record):
    title: str = Field(max_length=200)


class Notes(Protocol):
    async def can_list(self, workspace: str, person: str) -> bool:
        """Require active membership and the product read capability."""
        ...

    async def can_read(self, workspace: str, person: str, note: str) -> bool:
        """Require current membership and permission on this note."""
        ...

    async def visible_title(self, workspace: str, person: str, note: str) -> str | None:
        """Constrain the final query to this tenant, current person and authorized row."""
        ...


def build(
    notes: Notes,
    load_public_keys: Callable[[], Awaitable[dict[str, Any]]],
    *,
    redeem: Callable[[str, int], Awaitable[bool]],
) -> Product:
    async def lookup(actor: Principal, args: GetNote) -> Title:
        value = await notes.visible_title(actor.workspace, actor.id, args.note_id)
        if value is None:
            raise PermissionError()
        return Title(title=value)

    async def authorize(actor: Principal, access: Access) -> frozenset[str]:
        if actor.kind != "person" or access.names != ("get_note",):
            return frozenset()
        allowed = False
        if access.purpose == "list":
            allowed = await notes.can_list(actor.workspace, actor.id)
        elif access.purpose == "call" and isinstance(access.arguments, GetNote):
            allowed = await notes.can_read(actor.workspace, actor.id, access.arguments.note_id)
        return frozenset(access.names) if allowed is True else frozenset()

    read = Read(
        name="get_note",
        description="Read one note title the current person can see.",
        scopes=("context:read",),
        principals=("person",),
        read_ticket="fixed-single-use",
        arguments=GetNote,
        result=Title,
        execute=lookup,
    )
    catalog = Catalog("notes", "https://notes.example.org/mcp", [read])
    return Product(
        catalog,
        version="1.0.0",
        issuer="https://accounts.example.org",
        keys=IssuerKeys(load_public_keys),
        authorize=authorize,
        redeem=redeem,
    )
