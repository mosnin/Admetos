"""Optional HTTPS and JWT adapters. Install admetos-agent[gateway]."""

import asyncio
from collections.abc import Awaitable, Callable
from typing import Any

import httpx
import jwt

from ._schema import PROFILE
from ._wire import MAX_BYTES, invalid, mapping, text
from .errors import AdmetosError
from .gateway import ISSUER, ORIGIN, Gateway, Request, Response, VerifiedToken, _origin

__all__ = ["gateway", "verifier"]

_ALGORITHMS = ("EdDSA", "ES256", "RS256")


def _verify(raw: str, issuer: str, trusted: object) -> VerifiedToken:
    # Never obtain keys from a token. Use the header only to select a key
    # within this issuer's separately supplied current public set.
    selector = jwt.get_unverified_header(raw)
    kid = text(selector.get("kid"), 256)
    keys = mapping(trusted).get("keys")
    if type(keys) is not list or not 1 <= len(keys) <= 64:
        invalid()
    matches: list[dict[str, Any]] = [mapping(k) for k in keys if mapping(k).get("kid") == kid]
    if len(matches) != 1:
        invalid()
    entry = matches[0]
    if (
        entry.get("use", "sig") != "sig"
        or entry.get("kty") not in ("OKP", "RSA", "EC")
        or "d" in entry
        or entry.get("alg") not in _ALGORITHMS
    ):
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
    return VerifiedToken(text(header.get("typ"), 32), mapping(decoded["payload"]))


def verifier(
    keys: Callable[[], Awaitable[object]],
    *,
    issuer: str = ISSUER,
) -> Callable[[str], Awaitable[VerifiedToken]]:
    """Use a trusted, bounded source of current issuer keys, including rotation and retirement."""
    _origin(issuer)
    if not callable(keys):
        invalid()

    async def verify(raw: str) -> VerifiedToken:
        try:
            return await asyncio.to_thread(_verify, text(raw, 16384), issuer, await keys())
        except Exception:  # noqa: BLE001 - key provider and JOSE failures must remain private
            raise AdmetosError("unauthenticated") from None

    return verify


async def _post(request: Request) -> Response:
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
    return Gateway(token, verifier(keys, issuer=issuer), _post, issuer, origin)
