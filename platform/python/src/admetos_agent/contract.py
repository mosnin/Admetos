"""Load a selected projection of a trusted, locally reviewed AppContract v1."""

import json
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal, NoReturn

from ._schema import META, PROFILE, Field, field, strings
from ._wire import MAX_BYTES, canonical, decode, digest, integer, invalid, mapping, shape, text
from .errors import AdmetosError
from .records import _HASH, _SLUG, _TOOL, parts, pattern


# Exact canonical output schema from 0.9.0. Accept no combination of old and
# new fields. This compares public types only and cannot authenticate a receipt.
_RECEIPT_090 = "sha256:1d06190851b49253700760adc1ab64256d36002c2b80caea8e32a79c2403a288"


@dataclass(frozen=True, slots=True, repr=False)
class _Tool:
    name: str
    remote: str
    effect: Literal["read", "write"]
    scopes: tuple[str, ...]
    descriptor: str
    policy: str
    inputs: Field
    outputs: Field
    target: str | None
    key: str | None


def _tool(app: str, raw: dict[str, Any], policy: dict[str, Any], allowed: set[str]) -> _Tool:
    shape(raw, "name description inputSchema outputSchema scopes agents acceptsIfMatch", "keyArgument")
    shape(policy, "name effect", "irreversible credential target output")
    name = pattern(raw["name"], _TOOL)
    remote = pattern(f"{app}_{name}", r"[A-Za-z0-9_-]{1,64}")
    effect = policy["effect"]
    if (
        effect not in ("read", "write")
        or policy.get("irreversible", False) is not False
        or policy.get("credential", False) is not False
        or policy.get("output", "untrusted") not in ("trusted", "untrusted")
        or raw["agents"] is not True
        or type(raw["acceptsIfMatch"]) is not bool
    ):
        invalid()
    description = text(raw["description"], 2048)
    scopes = strings(raw["scopes"], minimum=1)
    if not description.strip() or not allowed.issuperset(scopes):
        invalid()
    inputs, outputs = field(raw["inputSchema"]), field(raw["outputSchema"])
    if any(node.kind != "object" or node.nullable for node in (inputs, outputs)):
        invalid()

    def required(key: object) -> str:
        arg = text(key, 256)
        item = dict(inputs.fields).get(arg)
        if arg not in inputs.required or not item or item.kind != "string" or item.nullable:
            invalid()
        return arg

    target = required(shape(policy["target"], "argument")["argument"]) if "target" in policy else None
    key = required(raw["keyArgument"]) if "keyArgument" in raw else None
    if effect == "write":
        if (
            not target
            or target == key
            or target == "version"
            or key == "version"
            or digest(raw["outputSchema"]) not in (_RECEIPT_090, digest(PROFILE["receipt"]))
        ):
            invalid()
        version = dict(inputs.fields).get("version")
        if version and (version.kind != "integer" or "version" not in inputs.required or version.nullable):
            invalid()
    elif key:
        invalid()

    descriptor = {
        "app": app,
        "name": remote,
        "description": description,
        "inputSchema": raw["inputSchema"],
        "outputSchema": raw["outputSchema"],
        "annotations": {"readOnlyHint": effect == "read", "destructiveHint": False, "openWorldHint": False},
        "_meta": {META["scopes"]: list(scopes), META["error"]: 1},
    }
    return _Tool(
        name, remote, effect, scopes, canonical(descriptor), canonical(policy), inputs, outputs, target, key
    )


def _unsupported() -> NoReturn:
    raise AdmetosError("unsupported_contract")


def _project(
    raw: bytes | str, selected: tuple[str, ...]
) -> tuple[str, str, tuple[str, ...], tuple[_Tool, ...]]:
    snapshot = shape(decode(raw), "contractVersion manifest tools")
    integer(snapshot["contractVersion"], 1, 1)
    manifest = mapping(snapshot["manifest"])
    integer(manifest.get("manifestVersion"), 1, 1)
    app = pattern(manifest.get("id"), _SLUG)
    auth = mapping(manifest.get("auth"))
    scopes = strings(auth.get("scopes"))
    agents = strings(mapping(auth.get("agents")).get("scopes"))
    offered = set(scopes).intersection(agents, PROFILE["scopes"])
    objects = manifest.get("objects", [])
    if type(objects) is not list:
        invalid()
    kinds = tuple(pattern(mapping(obj).get("kind"), r"[a-z][a-z0-9_]{0,39}") for obj in objects)
    if len(set(kinds)) != len(kinds):
        invalid()
    policies = mapping(manifest.get("mcp")).get("tools")
    tools = snapshot["tools"]
    if type(policies) is not list or type(tools) is not list or not 1 <= len(tools) == len(policies) <= 500:
        invalid()
    projected: list[_Tool] = []
    previous = ""
    for raw_tool, declaration in zip(tools, policies, strict=True):
        entry, policy = mapping(raw_tool), mapping(declaration)
        name = pattern(entry.get("name"), _TOOL)
        if name != policy.get("name") or name <= previous:
            invalid()
        previous = name
        if name in selected:
            tool = _tool(app, entry, policy, offered)
            if tool.target and not kinds:
                invalid()
            projected.append(tool)
    if len(projected) != len(selected):
        invalid()
    return app, digest(snapshot), kinds, tuple(projected)


@dataclass(frozen=True, slots=True, repr=False, init=False)
class Application:
    """One reviewed build with 1 to 25 selected tools. Keep private.

    Pass the bytes emitted by formatAppContract, after checking the complete
    contract with Admetos conformance. Never load a discovery response here.
    """

    id: str
    contract_digest: str
    names: tuple[str, ...]
    _kinds: tuple[str, ...]
    _tools: tuple[_Tool, ...]

    def __init__(self, raw: bytes | str, *, tools: Sequence[str], expected_digest: str | None = None) -> None:
        if type(tools) not in (list, tuple) or not 1 <= len(tools) <= 25:
            invalid()
        selected = strings(list(tools), minimum=1, maximum=25)
        try:
            app, reference, kinds, projection = _project(raw, selected)
        except AdmetosError:
            _unsupported()
        if expected_digest is not None and reference != pattern(expected_digest, _HASH):
            raise AdmetosError("conflict")
        object.__setattr__(self, "id", app)
        object.__setattr__(self, "contract_digest", reference)
        object.__setattr__(self, "names", tuple(t.name for t in projection))
        object.__setattr__(self, "_kinds", kinds)
        object.__setattr__(self, "_tools", projection)

    @classmethod
    def load(
        cls, path: str | Path, *, tools: Sequence[str], expected_digest: str | None = None
    ) -> "Application":
        try:
            with Path(path).open("rb") as file:
                snapshot = file.read(MAX_BYTES + 1)
        except OSError:
            raise AdmetosError("unavailable") from None
        return cls(snapshot, tools=tools, expected_digest=expected_digest)

    def _tool(self, name: str) -> _Tool:
        for tool in self._tools:
            if type(name) is str and name == tool.name:
                return tool
        raise AdmetosError("forbidden")

    def _snapshot(self, tool: _Tool, arguments: object) -> tuple[dict[str, Any], str | None]:
        data = mapping(decode(canonical(arguments)))
        tool.inputs.validate(data)
        target = None
        if tool.target:
            target = text(data[tool.target], 256)
            app, kind = parts(target)
            if app != self.id or kind not in self._kinds:
                invalid()
        return data, target

    def describe(self, name: str) -> dict[str, object]:
        """Return a detached descriptor for the trusted host. Expose only reviewed projections to a model."""
        return mapping(json.loads(self._tool(name).descriptor))
