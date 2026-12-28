"""Optional HTTPS and JWT adapters. Install admetos-agent[gateway]."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import jwt

from ._schema import PROFILE
from ._wire import MAX_BYTES, canonical, invalid, mapping, text
from .errors import AdmetosError
from .gateway import ISSUER, ORIGIN, VERSION, Gateway, Request, Response, VerifiedToken, _origin
from .records import _SLUG, pattern

__all__ = ["gateway", "verifier"]

_ALGORITHMS = ("EdDSA", "ES256", "RS256")


def _select(trusted: object, kid: str) -> dict[str, Any]:
    keys = mapping(trusted).get("keys")
    if type(keys) is not list or not 1 <= len(keys) <= 64:
        invalid()
    canonical(keys, limit=256 * 1024)
    by_id: dict[str, dict[str, Any]] = {}
    for value in keys:
        item = mapping(value)
        name = text(item.get("kid"), 128)
        if name in by_id or any(field in item for field in ("k", "d", "p", "q", "dp", "dq", "qi", "oth")):
            invalid()
        by_id[name] = item
    entry = by_id[kid]
    if (
        entry.get("use", "sig") != "sig"
        or entry.get("key_ops", ["verify"]) != ["verify"]
        or entry.get("kty") not in ("OKP", "RSA", "EC")
        or entry.get("alg") not in _ALGORITHMS
    ):
        invalid()
    return entry


def _verify(raw: str, issuer: str, trusted: object) -> tuple[VerifiedToken, str, str]:
    # Never obtain keys from a token. Use the header only to select a key
    # within this issuer's separately supplied current public set.
    selector = jwt.get_unverified_header(raw)
    kid = text(selector.get("kid"), 128)
    entry = _select(trusted, kid)
    snapshot = canonical(entry)
    if selector.get("alg") != entry["alg"] or any(k in selector for k in ("crit", "jku", "jwk", "x5u", "x5c")):
        invalid()
    key = jwt.PyJWK.from_dict(entry)
    decoded = jwt.decode_complete(
        raw,
        key,
        algorithms=[key.algorithm_name],
        issuer=issuer,
        audience=PROFILE["audience"],
        leeway=30,
        options={"require": ["iss", "aud", "iat", "exp", "sub"]},
    )
    header = mapping(decoded["header"])
    if "crit" in header or header.get("kid") != kid:
        invalid()
    typ = text(header.get("typ"), 32)
    claims = mapping(decoded["payload"])
    if typ.lower() != "at+jwt" or claims.get("aud") not in (PROFILE["audience"], [PROFILE["audience"]]):
        invalid()
    return VerifiedToken(typ, claims), kid, snapshot


def verifier(
    keys: Callable[[], Awaitable[object]],
    *,
    issuer: str = ISSUER,
) -> Callable[[str], Awaitable[VerifiedToken]]:
    """Read a current local public-key snapshot before and after signature verification.

    Refresh the cache independently of token input. Remove retired keys immediately.
    The gateway separately checks the agent, workspace, lifetime and requested scopes.
    """
    _origin(issuer)
    if not callable(keys):
        invalid()

    async def verify(raw: str) -> VerifiedToken:
        try:
            async with asyncio.timeout(5):
                value = text(raw, 16384)
                checked, kid, selected = await asyncio.to_thread(_verify, value, issuer, await keys())
                if canonical(_select(await keys(), kid)) == selected:
                    return checked
        except Exception:  # noqa: BLE001 - key provider and JOSE failures must remain private
            pass
        # Raise outside the handler. Never expose the original exception via __context__.
        raise AdmetosError("unauthenticated")

    return verify


async def _post(request: Request, *, origin: str = ORIGIN) -> Response:
    _origin(origin)
    if not request.url.startswith(origin + "/"):
        invalid()
    pattern(request.url[len(origin) :], rf"/{_SLUG}/all")
    if (
        request.protocol not in (None, VERSION)
        or type(request.body) is not bytes
        or not 0 < len(request.body) <= MAX_BYTES
        or not text(request.token, 16384).isascii()
        or not request.token.isprintable()
        or " " in request.token
    ):
        invalid()
    headers = {
        "authorization": "Bearer " + request.token,
        "content-type": "application/json",
        "accept": "application/json, text/event-stream",
        "accept-encoding": "identity",
        "cache-control": "no-store",
    }
    if request.protocol:
        headers["mcp-protocol-version"] = request.protocol

    # Dedicated request. No cookie jar, environment proxy or redirect may
    # carry credentials to a subsequent exchange. The turn also has a total deadline.
    async with (
        httpx.AsyncClient(follow_redirects=False, trust_env=False, timeout=10) as client,
        client.stream("POST", request.url, content=request.body, headers=headers) as reply,
    ):
        if reply.url != httpx.URL(request.url) or reply.history:
            invalid()
        if reply.headers.get("content-encoding", "identity").lower() != "identity":
            invalid()
        declared = reply.headers.get("content-length")
        if declared is not None and (
            not declared.isascii()
            or not declared.isdecimal()
            or len(declared) > 12
            or int(declared) > MAX_BYTES
        ):
            invalid()
        data = bytearray()
        async for chunk in reply.aiter_raw(chunk_size=65536):
            if len(data) + len(chunk) > MAX_BYTES:
                invalid()
            data.extend(chunk)
        if declared is not None and len(data) != int(declared):
            invalid()
        return Response(reply.status_code, reply.headers.get("content-type", ""), bytes(data))


def gateway(
    *,
    token: Callable[[], Awaitable[str]],
    keys: Callable[[], Awaitable[object]],
    issuer: str = ISSUER,
    origin: str = ORIGIN,
) -> Gateway:
    """Configure a caller with credentials supplied by the trusted host."""

    async def post(request: Request) -> Response:
        return await _post(request, origin=origin)

    return Gateway(token, verifier(keys, issuer=issuer), post, issuer, origin)
