"""Bounded plain JSON shared by the caller, private log and contract reader."""

import json
import math
from hashlib import sha256
from typing import Any, NoReturn

from .errors import AdmetosError

MAX_INTEGER = (1 << 53) - 1
MAX_BYTES = 1 << 20
MAX_NODES = 50_000


def invalid(*_: object) -> NoReturn:
    raise AdmetosError("invalid_argument")


def text(value: object, limit: int, minimum: int = 1) -> str:
    if type(value) is str and len(value) <= limit:
        try:
            if minimum <= len(value.encode("utf-16-be")) // 2 <= limit:
                return value
        except UnicodeError:
            pass
    invalid()


def integer(value: object, minimum: int = 0, maximum: int = MAX_INTEGER) -> int:
    if type(value) is int and minimum <= value <= maximum:
        return value
    invalid()


def mapping(value: object) -> dict[str, Any]:
    if type(value) is dict and all(type(k) is str for k in value):
        return value
    invalid()


def shape(value: object, required: str, optional: str = "") -> dict[str, Any]:
    data = mapping(value)
    if not set(required.split()) <= data.keys() <= set((required + " " + optional).split()):
        invalid()
    return data


def _number(value: float) -> str:
    # Both CPython repr and ECMAScript use a shortest round-tripping
    # representation. Normalize their distinct fixed/exponent thresholds.
    if not math.isfinite(value):
        invalid()
    if value == 0:
        return "0"
    sign = "-" if value < 0 else ""
    mantissa, _, power = repr(abs(value)).partition("e")
    left, _, right = mantissa.partition(".")
    digits = (left + right).rstrip("0")
    decimal = len(left) + int(power or "0")
    decimal -= len(digits) - len(digits.lstrip("0"))
    digits = digits.lstrip("0")
    if -6 < decimal <= 21:
        if decimal <= 0:
            return sign + "0." + ("0" * -decimal) + digits
        if decimal >= len(digits):
            return sign + digits + ("0" * (decimal - len(digits)))
        return sign + digits[:decimal] + "." + digits[decimal:]
    return f"{sign}{digits[0]}" + ("." + digits[1:] if digits[1:] else "") + f"e{decimal - 1:+d}"


def canonical(value: object, *, limit: int = MAX_BYTES) -> str:
    """Admetos policy JSON. Reject lossy integer conversions and non-JSON objects."""
    limit = integer(limit, 1, 16 << 20)
    remaining = limit
    nodes = MAX_NODES
    chunks: list[str] = []

    def put(s: str) -> None:
        nonlocal remaining
        remaining -= len(s.encode("utf-8"))
        if remaining < 0:
            invalid()
        chunks.append(s)

    def visit(item: object, depth: int) -> None:
        nonlocal nodes
        nodes -= 1
        if nodes < 0 or depth > 32:
            invalid()
        if item is None or type(item) is bool:
            put("null" if item is None else "true" if item else "false")
        elif type(item) is str:
            put(json.dumps(text(item, remaining, 0), ensure_ascii=False))
        elif type(item) is int:
            put(str(integer(item, -MAX_INTEGER)))
        elif type(item) is float:
            put(_number(item))
        elif type(item) is list:
            if len(item) > nodes:
                invalid()
            put("[")
            for i, member in enumerate(item):
                if i:
                    put(",")
                visit(member, depth + 1)
            put("]")
        elif type(item) is dict:
            if len(item) * 2 > nodes:
                invalid()
            put("{")
            # Bound cumulative key storage before sorting.
            keys: list[tuple[bytes, str]] = []
            total = 0
            for key in item:
                key = text(key, remaining - total, 0)
                total += len(key.encode("utf-8"))
                keys.append((key.encode("utf-16-be"), key))
            for i, (_, key) in enumerate(sorted(keys)):
                if i:
                    put(",")
                visit(key, depth + 1)
                put(":")
                visit(item[key], depth + 1)
            put("}")
        else:
            invalid()

    visit(value, 0)
    return "".join(chunks)


def digest(value: object) -> str:
    """Digest of a bounded, canonical argument or request value."""
    return "sha256:" + sha256(canonical(value).encode("utf-8")).hexdigest()


def _object(pairs: list[tuple[str, object]]) -> dict[str, object]:
    result = dict(pairs)
    if len(result) != len(pairs):
        invalid()
    return result


def _int(raw: str) -> int:
    if len(raw) > 17:
        invalid()
    return integer(int(raw), -MAX_INTEGER)


def decode(data: bytes | str, *, limit: int = MAX_BYTES) -> object:
    """Decode a single message. Validate duplicate keys, UTF-8 and the tree budget."""
    try:
        if type(data) not in (bytes, str) or len(data) > limit:
            invalid()
        raw = data.decode("utf-8") if isinstance(data, bytes) else data
        if len(raw.encode("utf-8")) > limit:
            invalid()
        value: object = json.loads(raw, object_pairs_hook=_object, parse_int=_int, parse_constant=invalid)
        canonical(value, limit=limit)
    except (ValueError, RecursionError, UnicodeError, OverflowError):
        pass
    else:
        return value
    invalid()
