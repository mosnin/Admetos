"""Bind a verified request to an application's current, tenant-qualified read."""

import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any, Generic, Literal

from ._codec import SAFE_INTEGER
from .catalog import Catalog, Input, Output, Read, Record
from .identity import Delegation, Principal, PublicKeys
from .product import Access, Invocation, Product

_RANK = {"member": 0, "admin": 1, "owner": 2}


def _identifier(value: str) -> bool:
    return (
        type(value) is str
        and 0 < len(value) <= 256
        and value.strip() == value
        and value[0] != "\ufeff"
        and value[-1] != "\ufeff"
        and not any(ord(c) < 32 or ord(c) == 127 or 0xD800 <= ord(c) <= 0xDFFF for c in value)
        and len(value.encode("utf-16-le")) <= 512
    )


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalKey:
    """Look up this exact tuple. A missing or ambiguous match must deny."""

    issuer: str
    app: str
    workspace: str
    kind: str
    subject: str
    client_id: str


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalGrant:
    """One current snapshot. Change revision on any authority change."""

    key: LocalKey
    workspace_id: str
    actor_id: str
    grant_id: str
    revision: str
    role: str
    membership_version: int | None
    active: bool
    tools: frozenset[str]


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalRecordTarget:
    """A validated local tool and ID. Keep these out of logs."""

    tool: str
    record_id: str


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalRecordGrant:
    """One joined membership and record decision from the product primary."""

    grant: LocalGrant
    tool: str
    record_id: str
    minimum_role: str
    granted: bool


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalContext:
    """Only product-local identity and granted operation reach a record handler."""

    workspace_id: str
    actor_id: str
    grant_id: str
    revision: str
    kind: str
    role: str
    tool: str


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalResult(Generic[Output]):
    """Derive every field from the same authorized query as the public projection."""

    workspace_id: str
    actor_id: str
    grant_id: str
    revision: str
    tool: str
    granted: bool
    value: Output | Mapping[str, Any]
    record_id: str | None = None
    minimum_role: str | None = None


async def _unbound(_: Principal, __: Record) -> Record:
    raise PermissionError("This read requires a local grant")


@dataclass(frozen=True, slots=True, kw_only=True)
class LocalRead(Generic[Input, Output]):
    name: str
    description: str
    scopes: tuple[str, ...]
    principals: tuple[str, ...]
    arguments: type[Input]
    result: type[Output]
    authorize: Callable[[LocalContext, Input], Awaitable[bool]]
    query: Callable[[LocalContext, Input], Awaitable[LocalResult[Output] | None]]
    read_ticket: Literal["single-use", "fixed-single-use"] | None
    person_roles: tuple[str, ...] | None = None
    record_id_field: str | None = None

    def _definition(self) -> Read[Any, Any]:
        if not callable(self.authorize) or not callable(self.query):
            raise TypeError("Provide a record check and authorized query")
        name = self.record_id_field
        if name is not None:
            if type(name) is not str or not re.fullmatch(r"[A-Za-z][A-Za-z0-9_]{0,63}", name):
                raise TypeError("Select a required string record ID")
            field = self.arguments.model_fields.get(name)
            if (
                field is None
                or field.annotation is not str
                or not field.is_required()
                or field.validation_alias is not None
            ):
                raise TypeError("Use a required string field without a validation alias")
        return Read(
            name=self.name,
            description=self.description,
            scopes=self.scopes,
            principals=self.principals,
            arguments=self.arguments,
            result=self.result,
            person_roles=self.person_roles,
            read_ticket=self.read_ticket,
            execute=_unbound,
        )


def _matches(grant: LocalGrant, key: LocalKey, principal: Principal, catalog: Catalog) -> str | None:
    if (
        type(grant) is not LocalGrant
        or grant.active is not True
        or type(grant.key) is not LocalKey
        or any(
            type(v) is not str
            for v in (
                grant.key.issuer,
                grant.key.app,
                grant.key.workspace,
                grant.key.kind,
                grant.key.subject,
                grant.key.client_id,
            )
        )
        or grant.key != key
        or not all(
            _identifier(v) for v in (grant.workspace_id, grant.actor_id, grant.grant_id, grant.revision)
        )
        or type(grant.role) is not str
        or type(grant.tools) is not frozenset
        or not 1 <= len(grant.tools) <= len(catalog.tools)
        or not all(type(tool) is str and tool in catalog.tools for tool in grant.tools)
        or grant.membership_version != principal.membership_version
    ):
        return None
    if principal.kind == "agent":
        return (
            "agent" if grant.role == principal.role == "agent" and grant.membership_version is None else None
        )
    version = grant.membership_version
    if version is not None and (type(version) is not int or not 1 <= version <= SAFE_INTEGER):
        return None
    if principal.kind != "person" or principal.role not in _RANK or grant.role not in _RANK:
        return None
    return min(principal.role, grant.role, key=_RANK.__getitem__)


def _project(
    item: LocalResult[Any] | None, context: LocalContext, record_id: str | None, minimum_role: str | None
) -> Record | Mapping[str, Any]:
    if (
        type(item) is not LocalResult
        or item.granted is not True
        or type(item.record_id) is not type(record_id)
        or item.record_id != record_id
        or type(item.minimum_role) is not type(minimum_role)
        or item.minimum_role != minimum_role
        or any(
            type(actual) is not str or actual != expected
            for actual, expected in (
                (item.workspace_id, context.workspace_id),
                (item.actor_id, context.actor_id),
                (item.grant_id, context.grant_id),
                (item.revision, context.revision),
                (item.tool, context.tool),
            )
        )
    ):
        raise PermissionError("Record not granted")
    return item.value


class LocalProduct(Product):
    """Resolve one fresh product grant per eligible page or call.

    The resolver never receives credentials, unvalidated arguments or a
    product URL. The final query must enforce current membership, grant
    revision, tool and record predicates even after ticket redemption.
    """

    def __init__(
        self,
        app: str,
        url: str,
        reads: Sequence[LocalRead[Any, Any]],
        *,
        version: str,
        issuer: str,
        keys: Callable[[], Awaitable[PublicKeys]],
        resolve: Callable[[LocalKey], Awaitable[LocalGrant | None]],
        resolve_record: Callable[[LocalKey, LocalRecordTarget], Awaitable[LocalRecordGrant | None]]
        | None = None,
        redeem: Callable[[str, int], Awaitable[bool]] | None = None,
        timeout: float = 5,
    ) -> None:
        if (
            not callable(resolve)
            or not 1 <= len(reads) <= 500
            or any(type(t) is not LocalRead for t in reads)
        ):
            raise TypeError("Supply a grant resolver and typed local reads")
        definitions = tuple(reads)
        uses_records = any(t.record_id_field is not None for t in definitions)
        if uses_records != (resolve_record is not None) or (uses_records and not callable(resolve_record)):
            raise TypeError("Match record ID fields to one dedicated record resolver")
        catalog = Catalog(app, url, [t._definition() for t in definitions])
        self._reads = MappingProxyType({t.name: t for t in definitions})
        self._resolve = resolve
        self._resolve_record = resolve_record
        super().__init__(
            catalog,
            version=version,
            issuer=issuer,
            keys=keys,
            authorize=self._list,
            redeem=redeem,
            timeout=timeout,
        )

    async def _local(
        self, principal: Principal, tool: str = "", record_id: str | None = None
    ) -> tuple[LocalGrant, str, str | None] | None:
        if not all(_identifier(v) for v in (principal.workspace, principal.id, principal.client_id)):
            return None
        key = LocalKey(
            issuer=self._issuer,
            app=self.catalog.app,
            workspace=principal.workspace,
            kind=principal.kind,
            subject=principal.id,
            client_id=principal.client_id,
        )
        minimum = None
        grant: LocalGrant | None
        if record_id is None:
            grant = await self._resolve(key)
        else:
            if self._resolve_record is None:
                return None
            target = LocalRecordTarget(tool=tool, record_id=record_id)
            checked = await self._resolve_record(key, target)
            if (
                type(checked) is not LocalRecordGrant
                or checked.granted is not True
                or type(checked.tool) is not str
                or checked.tool != tool
                or type(checked.record_id) is not str
                or checked.record_id != record_id
                or type(checked.minimum_role) is not str
            ):
                return None
            grant = checked.grant
            minimum = checked.minimum_role
        if grant is None:
            return None
        role = _matches(grant, key, principal, self.catalog)
        if role is None:
            return None
        if minimum is not None:
            if role == "agent":
                if minimum != "agent":
                    return None
            elif minimum not in _RANK or _RANK[role] < _RANK[minimum]:
                return None
        return grant, role, minimum

    def _admitted(self, grant: LocalGrant, role: str, name: str) -> bool:
        # The signed principal has already cleared the catalog floor. A
        # local role can take away access but can never add a candidate.
        required = self.catalog.tools[name].person_roles
        return name in grant.tools and (role == "agent" or required is None or role in required)

    async def _list(self, principal: Principal, access: Access) -> frozenset[str]:
        if access.purpose != "list":
            return frozenset()
        local = await self._local(principal)
        if not local:
            return frozenset()
        grant, role, _ = local
        return frozenset(n for n in access.names if self._admitted(grant, role, n))

    def _record_id_field(self, name: str) -> str | None:
        return self._reads[name].record_id_field

    async def _prepare(self, auth: Delegation, read: Read[Any, Any], arguments: Record) -> Invocation | None:
        if not auth.live():
            return None
        operation = self._reads[read.name]
        record_id = None
        if operation.record_id_field is not None:
            value = getattr(arguments, operation.record_id_field, None)
            if type(value) is not str or not _identifier(value):
                return None
            record_id = value
        local = await self._local(auth.principal, read.name, record_id)
        if not local or not auth.live():
            return None
        grant, role, minimum = local
        if not self._admitted(grant, role, read.name):
            return None
        context = LocalContext(
            workspace_id=grant.workspace_id,
            actor_id=grant.actor_id,
            grant_id=grant.grant_id,
            revision=grant.revision,
            kind=auth.principal.kind,
            role=role,
            tool=read.name,
        )
        if await operation.authorize(context, arguments.model_copy(deep=True)) is not True:
            return None

        # A request-local closure, never a map keyed by actor or by token.
        # Product calls this only after any required atomic redemption.
        async def invoke() -> Record | Mapping[str, Any]:
            return _project(await operation.query(context, arguments), context, record_id, minimum)

        return invoke
