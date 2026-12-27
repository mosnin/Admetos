"""Stable placement and record request v1. No address or receipt grants authority."""

import re
from dataclasses import dataclass
from datetime import datetime
from typing import Literal

from ._wire import MAX_INTEGER, canonical, digest, integer, invalid, mapping, shape, text
from .errors import AdmetosError

_SLUG = r"[a-z][a-z0-9-]{0,38}[a-z0-9]"
_URN = rf"urn:admetos:({_SLUG}):([a-z][a-z0-9_]{{0,39}}):[A-Za-z0-9._~-]{{1,128}}"
_TOOL = r"[A-Za-z0-9_.-]{1,128}"
_OP = r"[A-Za-z0-9][A-Za-z0-9._:-]{0,199}"
_HASH = r"sha256:[0-9a-f]{64}"
_FIELDS = "orgId subject principal tool version argumentsHash requestHash"


def pattern(value: object, expression: str) -> str:
    name = text(value, 256)
    if not re.fullmatch(expression, name):
        invalid()
    return name


def workspace(org_id: object) -> str:
    org = text(org_id, 128)
    if re.search(r"[\x00-\x1f\x7f]", org):
        invalid()
    return org


def parts(subject: object) -> tuple[str, str]:
    match = re.fullmatch(_URN, text(subject, 256))
    if not match:
        invalid()
    return match[1], match[2]


def home(org_id: str, subject: str) -> int:
    """Return a 24-bit placement hint. Always store the complete pair as identity."""
    workspace(org_id)
    parts(subject)
    data = canonical([org_id, subject]).encode("utf-16-be")
    lo, hi, mask = 0x811C9DC5, 0x01000193, 0xFFFFFFFF
    for i in range(0, len(data), 2):
        c = data[i] << 8 | data[i + 1]
        lo = ((lo ^ c) * 0x01000193) & mask
        hi = ((hi ^ c) * 0x5BD1E995) & mask
    mixed = lo ^ ((hi << 13) & mask) ^ (hi >> 19)
    mixed = ((mixed ^ (mixed >> 16)) * 0x85EBCA6B) & mask
    mixed = ((mixed ^ (mixed >> 13)) * 0xC2B2AE35) & mask
    return (mixed ^ (mixed >> 16)) >> 8


def instant(raw: object) -> str:
    value = pattern(raw, r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(?:\.[0-9]+)?Z")
    try:
        datetime.fromisoformat(value)
    except ValueError:
        pass
    else:
        return value
    invalid()


@dataclass(frozen=True, slots=True)
class Agent:
    """The identity required by the host. A fresh credential must match it on every request."""

    org_id: str
    slug: str
    agent_id: str

    def __post_init__(self) -> None:
        workspace(self.org_id)
        pattern(self.slug, _SLUG)
        pattern(self.agent_id, r"agt_[A-Za-z0-9_]{8,64}")


@dataclass(frozen=True, slots=True)
class Source:
    """Treat labeled content and anything derived from it as untrusted."""

    app: str
    tool: str
    since: str

    def __post_init__(self) -> None:
        pattern(self.app, _SLUG)
        pattern(self.tool, _TOOL)
        instant(self.since)

    @classmethod
    def parse(cls, value: object) -> "Source":
        label = shape(value, "app tool since")
        return cls(label["app"], label["tool"], label["since"])

    def wire(self) -> dict[str, str]:
        return {"app": self.app, "tool": self.tool, "since": self.since}


def latest(previous: Source | None, new: Source | None) -> Source | None:
    if previous and new:
        # The TypeScript host compares epoch milliseconds. Preserve the
        # existing provenance on a tie even at finer input precision.
        old_time = datetime.fromisoformat(previous.since).isoformat(timespec="milliseconds")
        new_time = datetime.fromisoformat(new.since).isoformat(timespec="milliseconds")
        return new if new_time > old_time else previous
    return previous or new


@dataclass(frozen=True, slots=True, repr=False)
class Expected:
    """Retain this private expectation when changing deployments or checking a lost reply."""

    org_id: str
    subject: str
    agent_id: str
    tool: str
    version: int
    arguments_hash: str
    request_hash: str

    def __post_init__(self) -> None:
        workspace(self.org_id)
        parts(self.subject)
        pattern(self.agent_id, r"agt_[A-Za-z0-9_]{8,64}")
        pattern(self.tool, _TOOL)
        integer(self.version, 1)
        pattern(self.arguments_hash, _HASH)
        pattern(self.request_hash, _HASH)

    def wire(self) -> dict[str, object]:
        return {
            "orgId": self.org_id,
            "subject": self.subject,
            "principal": {"kind": "agent", "id": self.agent_id},
            "tool": self.tool,
            "version": self.version,
            "argumentsHash": self.arguments_hash,
            "requestHash": self.request_hash,
        }

    @classmethod
    def parse(cls, value: object) -> "Expected":
        row = shape(value, _FIELDS)
        principal = shape(row["principal"], "kind id")
        if principal["kind"] != "agent":
            invalid()
        return cls(
            row["orgId"],
            row["subject"],
            principal["id"],
            row["tool"],
            row["version"],
            row["argumentsHash"],
            row["requestHash"],
        )

    def check_operation(self, operation: str) -> None:
        fields = self.wire()
        del fields["requestHash"]
        if _request(fields, operation) != self.request_hash:
            invalid()


def _request(fields: dict[str, object], operation: str) -> str:
    return digest(
        {
            "protocol": "admetos.record.request.v1",
            **fields,
            "idempotencyKey": pattern(operation, _OP),
            "ifMatch": None,
        }
    )


def expect(
    agent: Agent,
    subject: str,
    tool: str,
    arguments: object,
    *,
    operation: str,
    expected_version: int,
) -> Expected:
    """Capture the exact unconditioned v1 request before calling the gateway."""
    if type(agent) is not Agent:
        invalid()
    parts(subject)
    fields = {
        "orgId": agent.org_id,
        "subject": subject,
        "principal": {"kind": "agent", "id": agent.agent_id},
        "tool": pattern(tool, _TOOL),
        "version": integer(expected_version, 0, MAX_INTEGER - 1) + 1,
        "argumentsHash": digest(mapping(arguments)),
    }
    return Expected.parse({**fields, "requestHash": _request(fields, operation)})


@dataclass(frozen=True, slots=True, repr=False)
class Receipt:
    """Evidence of one matching record save. Publication remains separate."""

    expected: Expected
    id: str
    committed_at: str
    event_id: str | None = None


@dataclass(frozen=True, slots=True)
class Evidence:
    kind: Literal["match", "missing", "invalid", "mismatch"]
    receipt: Receipt | None = None


def compare(expected: Expected, candidate: object) -> Evidence:
    """Compare an authenticated service result against prior, independent intent."""
    if type(expected) is not Expected:
        invalid()
    if candidate is None:
        return Evidence("missing")
    try:
        row = shape(candidate, _FIELDS + " receiptVersion id committedAt", "eventId")
        integer(row["receiptVersion"], 1, 1)
        receipt_id = text(row["id"], 128, 8)
        event = text(row["eventId"], 128, 8) if "eventId" in row else None
        at = instant(row["committedAt"])
        workspace(row["orgId"])
        parts(row["subject"])
        principal = shape(row["principal"], "kind id")
        if principal["kind"] not in ("agent", "person"):
            invalid()
        text(principal["id"], 200)
        pattern(row["tool"], _TOOL)
        integer(row["version"], 1)
        pattern(row["argumentsHash"], _HASH)
        pattern(row["requestHash"], _HASH)
        if any(row[k] != v for k, v in expected.wire().items()):
            return Evidence("mismatch")
        return Evidence("match", Receipt(expected, receipt_id, at, event))
    except AdmetosError:
        return Evidence("invalid")
