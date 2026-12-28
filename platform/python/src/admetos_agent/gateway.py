"""Ports for a pinned issuer and the stateless Admetos gateway."""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from time import time

from ._schema import PROFILE
from ._wire import integer, invalid, mapping, text
from .errors import AdmetosError
from .records import Agent, pattern

ISSUER: str = PROFILE["issuer"]
ORIGIN: str = PROFILE["origin"]
VERSION: str = PROFILE["version"]


@dataclass(frozen=True, slots=True, repr=False)
class VerifiedToken:
    """From the host's trusted verifier, only after signature and issuer verification."""

    token_type: str
    claims: dict[str, object]


@dataclass(frozen=True, slots=True, repr=False)
class Request:
    """Private one-shot POST for a trusted transport. Never follow redirects or retry."""

    url: str
    token: str
    body: bytes
    protocol: str | None


@dataclass(frozen=True, slots=True, repr=False)
class Response:
    """Status, media type and the complete bounded response bytes."""

    status: int
    media_type: str
    body: bytes


def _origin(value: str) -> None:
    # Operators can select a dedicated TLS origin, never a path, userinfo,
    # query or fragment. A service response cannot supply this value.
    pattern(value, r"https://[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::[1-9][0-9]{0,4})?")
    host, _, port = value[8:].partition(":")
    if (port and int(port) > 65535) or any(
        not label or len(label) > 63 or label.startswith("-") or label.endswith("-")
        for label in host.split(".")
    ):
        invalid()


@dataclass(frozen=True, slots=True, repr=False)
class Gateway:
    """Host-owned ports. Use admetos_agent.https.gateway for the HTTPS adapter."""

    token: Callable[[], Awaitable[str]]
    verify: Callable[[str], Awaitable[VerifiedToken]]
    post: Callable[[Request], Awaitable[Response]]
    issuer: str = ISSUER
    origin: str = ORIGIN

    def __post_init__(self) -> None:
        _origin(self.issuer)
        _origin(self.origin)
        if not all(callable(c) for c in (self.token, self.verify, self.post)):
            invalid()

    async def _credential(self, agent: Agent, required: tuple[str, ...] = ()) -> str:
        try:
            raw = await self.token()
            if not text(raw, 16384).isascii() or not raw.isprintable() or " " in raw:
                invalid()
            verified = await self.verify(raw)
            if type(verified) is not VerifiedToken or verified.token_type.lower() != "at+jwt":
                invalid()
            result = mapping(verified.claims)
            org = mapping(result.get("org"))
            principal = mapping(result.get("agent"))
            audience = result.get("aud")
            scope = text(result.get("scope"), 16384).split(" ")
            if any(name not in PROFILE["scopes"] for name in scope):
                invalid()
            exp, iat = integer(result.get("exp")), integer(result.get("iat"))
            now = int(time())
            if (
                result.get("iss") != self.issuer
                or audience not in (PROFILE["audience"], [PROFILE["audience"]])
                or result.get("sub") != "agent:" + agent.agent_id
                or result.get("app") != PROFILE["authority"]
                or org.get("role") != "agent"
                or org.get("id") != agent.org_id
                or org.get("slug") != agent.slug
                or principal.get("id") != agent.agent_id
                or "act" in result
                or "sid" in result
                or "teams" in org
                or "membershipVersion" in org
                or "installation" in org
                or not 0 < exp - iat <= PROFILE["maxLifetime"]
                or iat > now + 30
                or exp <= now
            ):
                invalid()
            text(org.get("name"), 200)
            text(principal.get("name"), 200)
            text(result.get("jti"), 512, 8)
            text(result.get("client_id"), 512)
        except Exception:  # noqa: BLE001 - keep verifier internals out of errors
            raw = ""
        if raw:
            # Use the fresh token for this exact dispatch. A successful
            # descriptor lookup is no proof of continuing permission.
            if any(name not in scope for name in required):
                raise AdmetosError("forbidden")
            return raw
        raise AdmetosError("unauthenticated")
