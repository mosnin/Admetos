"""Verification of Admetos Accounts delegations. No key or URL comes from the request."""

import asyncio
import base64
import re
import time
import unicodedata
from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from types import MappingProxyType
from typing import Any

import jwt

from ._codec import (
    CREDENTIAL_PREFIXES,
    PREFIX,
    PROTOCOL,
    SAFE_INTEGER,
    SLUG,
    TOOL,
    digest,
    dumps,
    loads,
)

_KID = re.compile(r"[A-Za-z0-9_-]{1,128}")
_HASH = re.compile(r"sha256:[a-f0-9]{64}")
_TOKEN = re.compile(r"[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+")
_RECEIPT = re.compile(r"[A-Za-z0-9._~:-]{1,100}")
_NONCE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}")
_FIELD = re.compile(r"[A-Za-z][A-Za-z0-9_.-]{0,63}")
_PRIVATE = re.compile(
    r"constructor|prototype|authorization|auth|cookie|setcookie|secret|password|passphrase|privatekey|"
    r"apikey|accesskey|bearer|token|accesstoken|refreshtoken|credentials?|signature|idempotencykey"
)
_GATEWAY_META = {
    PREFIX + "protocolVersion": PROTOCOL,
    PREFIX + "clientCapabilities": {},
    PREFIX + "clientInfo": {"name": "admetos-mcp-gateway", "version": "1.0.0"},
}


def _literal(args: Any) -> bool:
    """Fixed inputs are the cross-runtime integer subset of MCP arguments."""
    nodes = 0

    def visit(item: Any, depth: int) -> bool:
        nonlocal nodes
        nodes += 1
        if depth > 5 or nodes > 128:
            return False
        if item is None or type(item) is bool:
            return True
        if type(item) is int:
            return abs(item) <= SAFE_INTEGER
        if type(item) is str:
            return (
                len(item.encode("utf-16-le")) <= 1024
                and unicodedata.is_normalized("NFC", item)
                and all(not unicodedata.category(c).startswith(("C", "Zl", "Zp")) for c in item)
                and not item.lstrip().lower().startswith(CREDENTIAL_PREFIXES)
                and not re.match(r"^\s*(?:basic|bearer)\s", item, re.IGNORECASE)
            )
        if type(item) is list:
            return len(item) <= 32 and all(visit(v, depth + 1) for v in item)
        return (
            type(item) is dict
            and len(item) <= 32
            and all(
                _FIELD.fullmatch(key)
                and not _PRIVATE.fullmatch(re.sub(r"[_.-]", "", key).lower())
                and visit(value, depth + 1)
                for key, value in item.items()
            )
        )

    return type(args) is dict and visit(args, 0) and len(dumps(args)) <= 8192


def _text(value: Any, start: int = 1, end: int = 512) -> bool:
    return type(value) is str and start <= len(value) <= end and not any(ord(c) < 32 for c in value)


class PublicKeys:
    """Bounded snapshot of the configured issuer's verification-only JWKS."""

    __slots__ = ("_keys", "_until")

    def __init__(self, jwks: dict[str, Any], *, max_age: int = 60):
        items = jwks["keys"]
        if (
            type(max_age) is not int
            or not 1 <= max_age <= 300
            or type(items) is not list
            or not 1 <= len(items) <= 64
        ):
            raise ValueError("Invalid public key snapshot")
        keys = {}
        for item in items:
            kid = item.get("kid")
            if (
                not _text(kid)
                or not _KID.fullmatch(kid)
                or kid in keys
                or item.get("alg") != "ES256"
                or item.get("kty") != "EC"
                or item.get("crv") != "P-256"
                or item.get("use", "sig") != "sig"
                or item.get("key_ops", ["verify"]) != ["verify"]
                or item.keys() - {"kid", "alg", "kty", "crv", "use", "x", "y", "key_ops"}
            ):
                raise ValueError("Expected unique public Accounts verification keys")
            keys[kid] = jwt.PyJWK.from_dict(dict(item), algorithm="ES256").key
        self._keys = MappingProxyType(keys)
        self._until = time.monotonic() + max_age

    def current(self) -> bool:
        return time.monotonic() < self._until

    def decode(self, token: str, issuer: str, app: str) -> dict[str, Any]:
        if not self.current() or len(token) > 16_384 or not _TOKEN.fullmatch(token):
            raise ValueError("Unavailable verification")
        header = jwt.get_unverified_header(token)
        if (
            set(header) != {"alg", "kid", "typ"}
            or header.get("typ") != "at+jwt"
            or header.get("alg") != "ES256"
            or header.get("kid") not in self._keys
        ):
            raise ValueError("Invalid token header")
        claims = jwt.decode(
            token,
            self._keys[header["kid"]],
            algorithms=["ES256"],
            issuer=issuer,
            audience=f"urn:admetos:app:{app}",
            leeway=5,
            options={
                "strict_aud": True,
                "require": [
                    "iss",
                    "aud",
                    "sub",
                    "jti",
                    "iat",
                    "exp",
                    "scope",
                    "org",
                    "client_id",
                    "admetos_mcp",
                ],
            },
        )
        # Disallow duplicate JSON keys or ambiguous values in either signed segment.
        for segment in token.split(".")[:2]:
            loads(jwt.utils.base64url_decode(segment.encode("ascii")))
        return claims


class IssuerKeys:
    """One per event loop and pinned issuer. The only shared data is public
    verification material. Unknown token headers cannot initiate a reload.
    Supply a bounded, authenticated loader without user-controlled inputs.
    """

    def __init__(self, load: Callable[[], Awaitable[dict[str, Any]]], *, max_age: int = 60):
        if type(max_age) is not int or not 1 <= max_age <= 300 or not callable(load):
            raise ValueError("Invalid verification loader")
        self._load = load
        self._max_age = max_age
        self._keys: PublicKeys | None = None
        self._generation = 0
        self._backoff = 0.0
        self._lock = asyncio.Lock()

    def invalidate(self) -> None:
        """After a key change, invalidate each process on its own loop."""
        self._keys = None
        self._generation += 1
        self._backoff = 0.0

    async def __call__(self) -> PublicKeys:
        if self._keys and self._keys.current():
            return self._keys
        async with self._lock:
            if self._keys and self._keys.current():
                return self._keys
            if time.monotonic() < self._backoff:
                raise RuntimeError("Issuer unavailable")
            generation = self._generation
            try:
                snapshot = PublicKeys(await self._load(), max_age=self._max_age)
                if generation != self._generation:
                    raise RuntimeError("Key set changed")
            except (Exception, asyncio.CancelledError):
                if generation == self._generation:
                    self._backoff = time.monotonic() + 1
                raise
            self._keys = snapshot
            return snapshot


@dataclass(frozen=True, slots=True)
class Principal:
    kind: str
    id: str
    workspace: str
    role: str
    scopes: frozenset[str]
    client_id: str
    token_id: str
    membership_version: int | None
    teams: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Delegation:
    principal: Principal
    expires: int
    permit: Mapping[str, Any]
    selected: frozenset[str] | None
    ticket: str | None = None

    def live(self) -> bool:
        return time.time() < self.expires

    def covers(self, method: str, params: dict[str, Any], receipt: str | None) -> bool:
        permit = self.permit
        if self.ticket and (
            method != "tools/call" or receipt is None or type(params.get("arguments")) is not dict
        ):
            return False
        if "fixedInput" in permit:
            proof = permit["fixedInput"]
            args = params.get("arguments")
            if (
                method != "tools/call"
                or receipt is None
                or set(params) != {"arguments", "name", "_meta"}
                or params["_meta"] != _GATEWAY_META
                or not _literal(args)
                or proof["digest"]
                != digest(
                    [
                        "admetos.fixed-read-input/v1",
                        proof["nonce"],
                        proof["app"],
                        permit["tool"],
                        args,
                    ]
                )
            ):
                return False
        if method == "server/discover":
            return receipt is None
        if method == "tools/list":
            return permit["purpose"] == "list" and receipt is None
        if method != "tools/call" or permit["purpose"] != "call" or params.get("name") != permit["tool"]:
            return False
        if receipt is not None and not _RECEIPT.fullmatch(receipt):
            return False
        request_id: str = permit["request"]
        return digest({"method": method, "params": params, "receipt": receipt}) == request_id


def selected_names(view: Any, names: tuple[str, ...], namespace: str) -> frozenset[str]:
    count = len(names)
    if (
        not isinstance(view, dict)
        or set(view) != {"v", "catalog", "count", "bits"}
        or type(view["v"]) is not int
        or view["v"] != 1
        or view["catalog"] != namespace
        or type(view["count"]) is not int
        or view["count"] != count
        or not re.fullmatch(r"[A-Za-z0-9_-]{2,84}", view["bits"])
    ):
        raise ValueError("Invalid selection")
    encoded = view["bits"]
    raw = base64.urlsafe_b64decode(encoded + "=" * (-len(encoded) % 4))
    if (
        len(raw) != (count + 7) // 8
        or base64.urlsafe_b64encode(raw).rstrip(b"=").decode() != encoded
        or (count % 8 and raw[-1] >> (count % 8))
    ):
        raise ValueError("Invalid selection encoding")
    result = frozenset(name for i, name in enumerate(names) if raw[i // 8] & (1 << (i % 8)))
    if not result:
        raise ValueError("Empty selection")
    return result


def verify(
    token: str,
    keys: PublicKeys,
    issuer: str,
    app: str,
    destination: str,
    names: tuple[str, ...],
    namespace: str,
) -> Delegation:
    claims = keys.decode(token, issuer, app)
    org, sub = claims["org"], claims["sub"]
    if (
        {"act", "cnf", "admetos_agent_reads"}.intersection(claims)
        or not _text(sub)
        or not _text(claims["client_id"])
        or not _text(claims["jti"], 8)
        or not _text(org["id"])
        or len(org["id"].encode()) > 512
        or not SLUG.fullmatch(org["slug"])
        or not _text(org["name"], end=200)
        or not _text(claims["scope"], end=2048)
    ):
        raise ValueError("Invalid product principal")
    role = org["role"]
    version = org.get("membershipVersion")
    teams = org.get("teams", [])
    if (
        "membershipVersion" in org
        and (type(version) is not int or not 1 <= version <= SAFE_INTEGER)
        or type(teams) is not list
        or len(teams) > 32
        or sorted(set(teams)) != teams
        or any(not re.fullmatch(r"tem_[0-9a-z]{26}", team) for team in teams)
    ):
        raise ValueError("Invalid workspace claims")
    if sub.startswith("agent:") or role == "agent" or "agent" in claims:
        agent = claims["agent"]
        if (
            role != "agent"
            or "sid" in claims
            or "teams" in org
            or "membershipVersion" in org
            or not _text(claims["app"])
            or not _text(agent["name"], end=200)
            or not re.fullmatch(r"agt_[A-Za-z0-9_]{8,64}", agent["id"])
            or sub != "agent:" + agent["id"]
        ):
            raise ValueError("Invalid agent")
        kind, subject = "agent", agent["id"]
    elif role in {"member", "admin", "owner"}:
        kind, subject = "person", sub
    else:
        raise ValueError("Expected person or agent")
    permit = claims["admetos_mcp"]
    base = {"v", "destination", "authority", "purpose"}
    if (
        type(permit["v"]) is not int
        or permit["v"] != 1
        or permit["destination"] != destination
        or not _HASH.fullmatch(permit["authority"])
    ):
        raise ValueError("Invalid permit")
    # Accounts exchanges a Govern run for a product-bound proof. A marker
    # must match both the principal and the signed permit in either direction.
    key = claims["client_id"] == "admetos-access-key"
    if "admetos_oauth_ticket" in claims:
        incompatible = {
            "sid",
            "mcpGrant",
            "app",
            "key",
            "agent",
            "admetos_agent_input",
            "admetos_key_once",
            "admetos_metered_read",
            "admetos_read_inputs",
        }
        if (
            claims["admetos_oauth_ticket"] is not True
            or kind != "person"
            or key
            or incompatible.intersection(claims)
            or permit.get("singleUse") is not True
            or "fixedInput" not in permit
            or permit["purpose"] != "call"
            or permit.get("effect") != "read"
        ):
            raise ValueError("Invalid OAuth read approval")
    elif "admetos_agent_input" in claims:
        marker = claims["admetos_agent_input"]
        if (
            kind != "agent"
            or key
            or claims["app"] != "govern"
            or "fixedInput" not in permit
            or (marker != "once" if "singleUse" in permit else marker is not True)
        ):
            raise ValueError("Invalid agent read approval")
    elif ("fixedInput" in permit or "singleUse" in permit) and (kind != "person" or not key):
        raise ValueError("Invalid key read approval")
    ticket = None
    if permit["purpose"] == "list" and set(permit) == base:
        lifetime = 300
    elif (
        permit["purpose"] == "call"
        and set(permit) - {"fixedInput", "singleUse"} == base | {"request", "tool", "effect"}
        and permit["effect"] == "read"
        and TOOL.fullmatch(permit["tool"])
        and _HASH.fullmatch(permit["request"])
    ):
        lifetime = 60
        if "singleUse" in permit:
            if permit["singleUse"] is not True or not re.fullmatch(r"[a-zA-Z0-9]{32}", claims["jti"]):
                raise ValueError("Invalid read grant")
            ticket = digest(["admetos.mcp-read-ticket/v1", issuer, app, claims["jti"]])
        if "fixedInput" in permit:
            proof = permit["fixedInput"]
            if (
                type(proof) is not dict
                or set(proof) != {"v", "app", "nonce", "digest"}
                or type(proof["v"]) is not int
                or proof["v"] != 1
                or proof["app"] != app
                or not _NONCE.fullmatch(proof["nonce"])
                or not _HASH.fullmatch(proof["digest"])
            ):
                raise ValueError("Invalid fixed input")
            permit["fixedInput"] = MappingProxyType(proof)
    else:
        raise ValueError("Expected a listing or read permit")
    issued, expires = claims["iat"], claims["exp"]
    now = int(time.time())
    if (
        type(expires) is not int
        or type(issued) is not int
        or expires <= now
        or issued > now + 5
        or not 0 < expires - issued <= lifetime
        or claims.get("nbf", issued) > now + 5
    ):
        raise ValueError("Invalid lifetime")
    principal = Principal(
        kind,
        subject,
        org["id"],
        role,
        frozenset(claims["scope"].split()),
        claims["client_id"],
        claims["jti"],
        version,
        tuple(teams),
    )
    selected = None
    if permit["purpose"] == "list":
        selected = selected_names(claims.get("admetos_mcp_selection"), names, namespace)
    elif "admetos_mcp_selection" in claims:
        raise ValueError("Unexpected selection")
    return Delegation(principal, expires, MappingProxyType(permit), selected, ticket)
