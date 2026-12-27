"""The stateless gateway's bounded JSON subset. See contracts/policy.ts."""

import hashlib
import json
import math
import re
from base64 import b64encode, urlsafe_b64encode
from typing import Any

import rfc8785

PROTOCOL = "2026-07-28"
PREFIX = "io.modelcontextprotocol/"
REQUEST = 1024 * 1024
RESPONSE = 4 * REQUEST
MAX_TOOL = 64 * 1024
MAX_LIST = 2 * REQUEST
SAFE_INTEGER = 2**53 - 1
TOOL = re.compile(r"[A-Za-z0-9_.-]{1,128}")
SLUG = re.compile(r"[a-z][a-z0-9-]{0,38}[a-z0-9]")
CREDENTIAL_PREFIXES = (
    "adm_",
    "amk_",
    "whsec_",
    "ds_",
    "dc_",
    "rt_",
    "at_",
    "cua_",
    "sk_",
    "rk_",
    "sk-",
    "pat_",
    "github_pat_",
    "ghp_",
    "gho_",
    "ghs_",
    "ghu_",
    "ghr_",
    "xoxa-",
    "xoxb-",
    "xoxe-",
    "xoxp-",
    "xoxr-",
    "xoxs-",
)
_CREDENTIAL = re.compile(
    r"(?:bearer|basic)[ \t]+\S+|eyJ[A-Za-z0-9_-]{7,256}\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+|(?:"
    + "|".join(map(re.escape, CREDENTIAL_PREFIXES))
    + r")[A-Za-z0-9_./+=~-]{8,}",
    re.ASCII | re.IGNORECASE,
)


def digest(value: Any) -> str:
    return "sha256:" + hashlib.sha256(rfc8785.dumps(value)).hexdigest()


def _unique(entries: list[tuple[str, Any]]) -> dict[str, Any]:
    obj = dict(entries)
    if len(obj) != len(entries):
        raise ValueError("Duplicate JSON key")
    return obj


def _validate(value: Any, depth: int = 0) -> None:
    if depth > 64:
        raise ValueError("JSON too deep")
    if isinstance(value, dict):
        for key, item in value.items():
            key.encode("utf-8")
            _validate(item, depth + 1)
    elif isinstance(value, list):
        for item in value:
            _validate(item, depth + 1)
    elif isinstance(value, str):
        value.encode("utf-8")
    elif type(value) is int and abs(value) > SAFE_INTEGER:
        raise ValueError("Unsafe integer")
    elif isinstance(value, float) and not math.isfinite(value):
        raise ValueError("Non-finite number")


def loads(raw: bytes) -> Any:
    obj = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique)
    _validate(obj)
    return obj


def dumps(value: Any) -> bytes:
    _validate(value)
    return json.dumps(value, separators=(",", ":"), ensure_ascii=False, allow_nan=False).encode()


def safe_output(data: bytes, token: str = "") -> bool:
    # Fail closed for the gateway bearer (including common encodings) or a
    # credential shape. Only the product can identify its private fields.
    if token:
        raw = token.encode()
        if any(s in data for s in (raw, b64encode(raw).rstrip(b"="), urlsafe_b64encode(raw).rstrip(b"="))):
            return False
    return not _CREDENTIAL.search(data.decode("utf-8"))
