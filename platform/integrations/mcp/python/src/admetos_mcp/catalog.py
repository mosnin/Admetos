"""Immutable, reviewable read definitions with closed Pydantic schemas."""

import re
from collections.abc import Awaitable, Callable, Mapping, Sequence
from dataclasses import dataclass, field
from types import MappingProxyType
from typing import Any, Generic, Literal, TypeVar
from urllib.parse import urlsplit

from pydantic import BaseModel, ConfigDict

from ._codec import (
    MAX_LIST,
    MAX_TOOL,
    PROTOCOL,
    SLUG,
    TOOL,
    digest,
    dumps,
    loads,
    safe_output,
)
from .identity import Principal

READ_SCOPES = (
    "org:read",
    "events:read",
    "collab:read",
    "collab:inbox",
    "context:read",
    "agents:read",
    "wallet:read",
    "billing:summary",
    "drive:read",
    "connections:read",
    "messaging:read",
)
ROLES = ("owner", "admin", "member")


class Record(BaseModel):
    """Use for each input and public output. Disable silent field coercion."""

    model_config = ConfigDict(
        extra="forbid", frozen=True, strict=True, validate_default=True, allow_inf_nan=False
    )


Input = TypeVar("Input", bound=Record)
Output = TypeVar("Output", bound=Record)


def _subset(values: tuple[str, ...], allowed: tuple[str, ...]) -> bool:
    return type(values) is tuple and 0 < len(values) == len(set(values)) and all(v in allowed for v in values)


def _schema(model: type[Record], *, output: bool = False) -> dict[str, Any]:
    if (
        not issubclass(model, Record)
        or not model.model_config.get("strict")
        or not model.model_config.get("frozen")
    ):
        raise ValueError("Use a strict, frozen Record")
    schema = model.model_json_schema(mode="serialization" if output else "validation")
    if (
        schema.get("type") != "object"
        or schema.get("additionalProperties") is not False
        or not isinstance(schema.get("properties"), dict)
    ):
        raise ValueError("Use a closed object schema")
    if not output and {"idempotencyKey", "admetosOperationKey"}.intersection(schema["properties"]):
        raise ValueError("Do not use operation keys in a read")
    nodes = 0

    def visit(value: Any, depth: int) -> None:
        nonlocal nodes
        nodes += 1
        if depth > 64 or nodes > 16_384:
            raise ValueError("Schema too complex")
        if isinstance(value, list):
            for child in value:
                visit(child, depth + 1)
        elif isinstance(value, dict):
            if value.get("type") == "object" and value.get("additionalProperties") is not False:
                raise ValueError("Open nested schema")
            for key, item in value.items():
                if key == "x-mcp-header" or (
                    key in {"$ref", "$dynamicRef", "$recursiveRef"}
                    and not (isinstance(item, str) and item.startswith("#"))
                ):
                    raise ValueError("Nonportable schema")
                visit(item, depth + 1)

    visit(schema, 0)
    return schema


@dataclass(frozen=True, slots=True, kw_only=True)
class Read(Generic[Input, Output]):
    name: str
    description: str
    scopes: tuple[str, ...]
    principals: tuple[str, ...]
    arguments: type[Input]
    result: type[Output]
    execute: Callable[[Principal, Input], Awaitable[Output | Mapping[str, Any]]]
    person_roles: tuple[str, ...] | None = None
    read_ticket: Literal["single-use", "fixed-single-use"] | None = None
    _wire: bytes = field(init=False, repr=False)

    def __post_init__(self) -> None:
        if (
            not TOOL.fullmatch(self.name)
            or not self.description.strip()
            or len(self.description.encode("utf-16-le")) > 8192
            or not callable(self.execute)
        ):
            raise ValueError("Invalid name, description or handler")
        if not _subset(self.scopes, READ_SCOPES) or not _subset(self.principals, ("person", "agent")):
            raise ValueError("Specify pilot read scopes and principals")
        if self.person_roles is not None and (
            "person" not in self.principals or not _subset(self.person_roles, ROLES)
        ):
            raise ValueError("Invalid person roles")
        if self.read_ticket is not None and (
            type(self.read_ticket) is not str or self.read_ticket not in ("single-use", "fixed-single-use")
        ):
            raise ValueError("Invalid read ticket requirement")
        wire = dumps(
            {
                "name": self.name,
                "description": self.description,
                "inputSchema": _schema(self.arguments),
                "outputSchema": _schema(self.result, output=True),
                "annotations": {
                    "readOnlyHint": True,
                    "destructiveHint": False,
                    "openWorldHint": False,
                    "idempotentHint": False,
                },
                "_meta": {"com.admetos/scopes": list(self.scopes)},
            }
        )
        if len(wire) > MAX_TOOL or not safe_output(wire):
            raise ValueError("Invalid public definition")
        object.__setattr__(self, "_wire", wire)

    def eligible(self, principal: Principal) -> bool:
        return (
            principal.kind in self.principals
            and principal.scopes.issuperset(self.scopes)
            and (
                principal.kind == "agent" or self.person_roles is None or principal.role in self.person_roles
            )
        )

    @property
    def declaration(self) -> dict[str, Any]:
        access = {"scopes": list(self.scopes), "principals": list(self.principals)}
        if self.person_roles is not None:
            access["personRoles"] = list(self.person_roles)
        return {
            "name": self.name,
            "effect": "read",
            "output": "untrusted",
            "access": access,
            **({"readTicket": self.read_ticket} if self.read_ticket else {}),
        }

    @property
    def wire(self) -> dict[str, Any]:
        decoded: dict[str, Any] = loads(self._wire)
        return decoded


def _portable(app: str, name: str) -> bool:
    if "." in name:
        name = name.replace("-", "--").replace("_", "-u").replace(".", "_")
        app = "D_" + app
    return len(f"{app}_{name}") <= 64


def endpoint(url: str) -> tuple[str, str]:
    # Intentionally canonical HTTPS subset. No forwarded host, re-encoding,
    # credentials, variable port, path traversal or trailing-dot equivalence.
    if len(url) > 2048 or not re.fullmatch(r"https://[a-z0-9.-]+(?:/[a-zA-Z0-9._~-]*)*", url):
        raise ValueError("Expected canonical HTTPS address")
    parts = urlsplit(url)
    if (
        len(parts.netloc) > 253
        or "." not in parts.netloc
        or parts.netloc[-1:].isdigit()
        or any(not re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", s) for s in parts.netloc.split("."))
        or any(segment in (".", "..") for segment in parts.path.split("/"))
        or "//" in parts.path
    ):
        raise ValueError("Invalid issuer or product address")
    return parts.netloc, parts.path


@dataclass(frozen=True, slots=True, init=False)
class Catalog:
    app: str
    url: str
    tools: Mapping[str, Read[Any, Any]]
    host: str
    path: str
    destination: str
    namespace: str
    names: tuple[str, ...]

    def __init__(self, app: str, url: str, tools: Sequence[Read[Any, Any]]) -> None:
        host, path = endpoint(url)
        if app == "admetos" or not SLUG.fullmatch(app) or not path or not 1 <= len(tools) <= 500:
            raise ValueError("Invalid product catalog")
        ordered = {t.name: t for t in sorted(tools, key=lambda x: x.name)}
        if (
            len(ordered) != len(tools)
            or not all(_portable(app, name) for name in ordered)
            or sum(len(t._wire) for t in tools) > MAX_LIST
        ):
            raise ValueError("Duplicate, nonportable or oversized tools")
        object.__setattr__(self, "app", app)
        object.__setattr__(self, "url", url)
        object.__setattr__(self, "tools", MappingProxyType(ordered))
        object.__setattr__(self, "host", host)
        object.__setattr__(self, "path", path)
        object.__setattr__(self, "destination", digest(url))
        object.__setattr__(self, "names", tuple(ordered))
        if any(t.read_ticket for t in ordered.values()):
            policies = [[name, t.read_ticket] for name, t in ordered.items()]
            namespace = digest(["admetos.mcp-list/v2", app, policies])
        else:
            namespace = digest(["admetos.mcp-list/v1", app, list(ordered)])
        object.__setattr__(self, "namespace", namespace)

    @property
    def listing(self) -> dict[str, Any]:
        return {"tools": [t.wire for t in self.tools.values()]}

    @property
    def mcp(self) -> dict[str, Any]:
        return {
            "url": self.url,
            "protocolVersion": PROTOCOL,
            "tools": [t.declaration for t in self.tools.values()],
        }

    @property
    def auth(self) -> dict[str, Any]:
        scopes = sorted({s for t in self.tools.values() for s in t.scopes})
        agents = sorted({s for t in self.tools.values() if "agent" in t.principals for s in t.scopes})
        return {"scopes": ["openid", *scopes], **({"agents": {"scopes": agents}} if agents else {})}
