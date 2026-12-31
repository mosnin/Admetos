"""Closed subset emitted by the application SDK. Never resolve references."""

import re
from dataclasses import dataclass, replace
from importlib.resources import files
from urllib.parse import urlsplit

from ._wire import MAX_BYTES, MAX_INTEGER, decode, integer, invalid, mapping, text
from .records import instant

PROFILE = mapping(decode(files(__package__).joinpath("_profile.json").read_bytes()))
PACKAGE_VERSION: str = PROFILE["packageVersion"]
META = mapping(PROFILE["meta"])
_TIME = PROFILE["receipt"]["properties"]["committedAt"]
_DIALECT = "https://json-schema.org/draft/2020-12/schema"
# The only earlier record pattern accepted by the 0.10 reader. Keep the original
# descriptor for exact grant review. Validate values with today's bounded grammar.
_RECORD_090 = r"^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$"
_BAD_FIELDS = frozenset({"constructor", "prototype", "__proto__"})


def strings(value: object, *, minimum: int = 0, maximum: int = 256) -> tuple[str, ...]:
    if type(value) is not list or not minimum <= len(value) <= maximum:
        invalid()
    names = tuple(text(v, 256) for v in value)
    if len(set(names)) != len(names):
        invalid()
    return names


@dataclass(frozen=True, slots=True)
class Field:
    kind: str
    nullable: bool = False
    minimum: int = 0
    maximum: int = MAX_BYTES
    values: tuple[str, ...] = ()
    pattern: str | None = None
    fields: tuple[tuple[str, "Field"], ...] = ()
    required: tuple[str, ...] = ()
    item: "Field | None" = None
    fixed: int | bool | None = None

    def validate(self, value: object) -> None:
        if self.nullable and value is None:
            return
        if self.kind == "object":
            row = mapping(value)
            shape = dict(self.fields)
            if not set(self.required) <= row.keys() <= shape.keys():
                invalid()
            for k, v in row.items():
                shape[k].validate(v)
        elif self.kind == "array":
            if type(value) is not list or not self.minimum <= len(value) <= self.maximum or self.item is None:
                invalid()
            for element in value:
                self.item.validate(element)
        elif self.kind == "boolean":
            if type(value) is not bool or (self.fixed is not None and value is not self.fixed):
                invalid()
        elif self.kind == "integer":
            n = integer(value, self.minimum, self.maximum)
            if self.fixed is not None and n != self.fixed:
                invalid()
        elif self.kind == "date-time":
            instant(value)
        elif self.kind == "uri":
            try:
                parts = urlsplit(text(value, 4096))
                if (
                    parts.scheme == "https"
                    and parts.hostname
                    and parts.username is None
                    and parts.password is None
                ):
                    return
            except ValueError:
                pass
            invalid()
        elif self.kind == "string":
            s = text(value, self.maximum, self.minimum)
            if self.values and s not in self.values:
                invalid()
            if self.pattern is not None and re.fullmatch(self.pattern, s, re.ASCII) is None:
                invalid()
        else:
            invalid()


def field(value: object, depth: int = 0, *, platform: bool = False) -> Field:
    """Parse once at setup. Only known, fixed patterns reach the regex engine."""
    if depth > 12:
        invalid()
    row = mapping(value).copy()
    if row.pop("$schema", _DIALECT) != _DIALECT:
        invalid()
    for note in ("description", "title"):
        if note in row:
            text(row.pop(note), 4096, 0)

    def child(spec: object) -> Field:
        return field(spec, depth + 1, platform=platform)

    if set(row) == {"anyOf"}:
        variants = row["anyOf"]
        if type(variants) is not list or len(variants) != 2 or variants[1] != {"type": "null"}:
            invalid()
        return replace(child(variants[0]), nullable=True)
    if platform and set(row) == {"oneOf"} and isinstance(row["oneOf"], list) and len(row["oneOf"]) == 1:
        return child(row["oneOf"][0])
    if row == _TIME:
        return Field("date-time")
    if platform and row == {"type": "string", "format": "uri"}:
        return Field("uri")

    def bounds(low: str, high: str, cap: int = MAX_BYTES) -> tuple[int, int]:
        minimum = integer(row.pop(low, 0))
        maximum = integer(row.pop(high, cap))
        if minimum > maximum:
            invalid()
        return minimum, min(cap, maximum)

    kind = row.pop("type", None)
    if kind == "object":
        if row.pop("additionalProperties", None) is not False:
            invalid()
        props = mapping(row.pop("properties", None))
        required = strings(row.pop("required", []))
        if len(props) > 256 or not props.keys().isdisjoint(_BAD_FIELDS) or not set(required) <= props.keys():
            invalid()
        result = Field(
            "object", fields=tuple((text(k, 256), child(v)) for k, v in props.items()), required=required
        )
    elif kind == "string":
        low, high = bounds("minLength", "maxLength")
        allowed: tuple[str, ...] = ()
        if "enum" in row:
            allowed = strings(row.pop("enum"), minimum=1)
        elif "const" in row:
            allowed = (text(row.pop("const"), 256, 0),)
        pattern = text(row.pop("pattern"), 512) if "pattern" in row else None
        if pattern == _RECORD_090:
            pattern = PROFILE["receipt"]["properties"]["subject"]["pattern"]
        if pattern is not None and pattern not in PROFILE["patterns"]:
            invalid()
        result = Field("string", minimum=low, maximum=high, values=allowed, pattern=pattern)
    elif kind == "array":
        low, high = bounds("minItems", "maxItems", 50_000)
        result = Field("array", minimum=low, maximum=high, item=child(row.pop("items", None)))
    elif kind == "boolean":
        if "const" in row and type(row["const"]) is not bool:
            invalid()
        result = Field("boolean", fixed=row.pop("const", None))
    elif kind == "integer" or (kind == "number" and "const" in row):
        lo = integer(row.pop("minimum", -MAX_INTEGER), -MAX_INTEGER)
        hi = integer(row.pop("maximum", MAX_INTEGER), lo)
        if "exclusiveMinimum" in row:
            lo = max(lo, integer(row.pop("exclusiveMinimum"), -MAX_INTEGER) + 1)
        if "exclusiveMaximum" in row:
            hi = min(hi, integer(row.pop("exclusiveMaximum"), -MAX_INTEGER) - 1)
        if hi < lo:
            invalid()
        constant = integer(row.pop("const"), lo, hi) if "const" in row else None
        result = Field("integer", minimum=lo, maximum=hi, fixed=constant)
    else:
        invalid()
    if row:
        invalid()
    return result


PENDING = field(PROFILE["pending"], platform=True)
