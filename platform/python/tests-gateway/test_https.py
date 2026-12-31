"""Compatibility of the optional adapter. Generate only ephemeral test identities."""

import time
import unittest
from typing import Any
from unittest.mock import patch

import httpx
import jwt
from cryptography.hazmat.primitives.asymmetric import ec

from admetos_agent import AdmetosError, Request
from admetos_agent.gateway import ISSUER, ORIGIN
from admetos_agent.https import _post, verifier

NOW = int(time.time())
CLAIMS = {"iss": ISSUER, "aud": "urn:admetos:mcp", "sub": "agent:agt_01234567", "iat": NOW, "exp": NOW + 250}


class Adapter(unittest.IsolatedAsyncioTestCase):
    async def test_pinned_set(self) -> None:
        current = ec.generate_private_key(ec.SECP256R1())
        entry = jwt.algorithms.ECAlgorithm.to_jwk(current.public_key(), as_dict=True)
        assert isinstance(entry, dict)
        entry.update(kid="current", alg="ES256", use="sig")
        snapshot: list[dict[str, Any]] = [entry]

        async def keys() -> object:
            return {"keys": snapshot}

        verify = verifier(keys)
        signed = jwt.encode(CLAIMS, current, algorithm="ES256", headers={"kid": "current", "typ": "at+jwt"})
        verified = await verify(signed)
        self.assertEqual(verified.claims, CLAIMS)
        self.assertEqual(verified.token_type, "at+jwt")
        for key, hint in [("jku", "https://unused.invalid"), ("x5u", "https://unused.invalid"),
                          ("x5c", ["unused"]), ("jwk", entry)]:
            other = jwt.encode(
                CLAIMS, current, algorithm="ES256", headers={"kid": "current", "typ": "at+jwt", key: hint},
            )
            with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
                await verify(other)
        snapshot.append(entry)
        with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
            await verify(signed)
        snapshot.clear()
        with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
            await verify(signed)
        snapshot.append(entry)
        changes: list[dict[str, object]] = [
            {"aud": "urn:admetos:app:notes"},
            {"iss": "https://other.invalid"},
            {"iat": NOW - 400, "exp": NOW - 200},
        ]
        for change in changes:
            other = jwt.encode(
                CLAIMS | change, current, algorithm="ES256", headers={"kid": "current", "typ": "at+jwt"}
            )
            with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
                await verify(other)

    async def test_current_keys_checked_after_verification(self) -> None:
        current = ec.generate_private_key(ec.SECP256R1())
        raw = jwt.algorithms.ECAlgorithm.to_jwk(current.public_key(), as_dict=True)
        assert isinstance(raw, dict)
        entry = {**raw, "alg": "ES256", "kid": "public1", "use": "sig", "key_ops": ["verify"]}
        signed = jwt.encode(CLAIMS, current, algorithm="ES256", headers={"kid": "public1", "typ": "at+jwt"})
        calls = 0

        async def retire() -> object:
            nonlocal calls
            calls += 1
            return {"keys": [entry] if calls == 1 else []}

        with self.assertRaisesRegex(AdmetosError, "unauthenticated") as error:
            await verifier(retire)(signed)
        self.assertEqual(calls, 2)
        self.assertIsNone(error.exception.__context__)
        self.assertIsNone(error.exception.__cause__)

        async def unavailable() -> object:
            raise RuntimeError("private source error")

        with self.assertRaisesRegex(AdmetosError, "unauthenticated") as error:
            await verifier(unavailable)(signed)
        self.assertIsNone(error.exception.__context__)
        self.assertNotIn("private", str(error.exception))

        for change in [
            {"use": "enc"}, {"key_ops": ["sign"]}, {"key_ops": ["verify", "sign"]},
            {"d": "private"}, {"alg": "RS256"}, {"oth": []},
        ]:
            async def wrong() -> object:
                return {"keys": [entry | change]}

            with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
                await verifier(wrong)(signed)

        async def keys() -> object:
            return {"keys": [entry]}

        with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
            await verifier(keys)(jwt.encode(
                CLAIMS | {"aud": [CLAIMS["aud"], "second"]}, current, algorithm="ES256",
                headers={"kid": "public1", "typ": "at+jwt"},
            ))
        with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
            await verifier(keys)(jwt.encode(
                CLAIMS, current, algorithm="ES256", headers={"kid": "public1", "typ": "JWT"},
            ))

    async def test_request_pinned_before_dispatch(self) -> None:
        with patch.object(httpx, "AsyncClient") as provider:
            for url in [
                "https://other.invalid/alpine/all", ORIGIN + ".invalid/alpine/all",
                ORIGIN + "/alpine/all?extra", ORIGIN + "/alpine/../another/all",
                ORIGIN + "/alpine/all#private", ORIGIN + "/alpine/approvals",
            ]:
                with self.assertRaisesRegex(AdmetosError, "invalid_argument"):
                    await _post(Request(url, "fixture", b"{}", None))
            for token in ("", "a b", "line\n", "x" * 16385):
                with self.assertRaisesRegex(AdmetosError, "invalid_argument"):
                    await _post(Request(ORIGIN + "/alpine/all", token, b"{}", None))
            provider.assert_not_called()

    async def _run(self, status: int, headers: dict[str, str], body: bytes) -> bytes:
        original = httpx.AsyncClient
        calls = []

        async def answer(request: httpx.Request) -> httpx.Response:
            self.assertEqual(request.method, "POST")
            self.assertEqual(request.headers["mcp-protocol-version"], "2025-11-25")
            self.assertEqual(request.headers["accept-encoding"], "identity")
            self.assertEqual(request.headers["authorization"], "Bearer fixture")
            self.assertNotIn("cookie", request.headers)
            calls.append(str(request.url))
            return httpx.Response(status, headers=headers, stream=httpx.ByteStream(body))

        def factory(**kw: Any) -> httpx.AsyncClient:
            self.assertIs(kw["trust_env"], False)
            self.assertIs(kw["follow_redirects"], False)
            return original(transport=httpx.MockTransport(answer), **kw)

        with patch.object(httpx, "AsyncClient", factory):
            result = await _post(Request(ORIGIN + "/alpine/all", "fixture", b"{}", "2025-11-25"))
        self.assertEqual(calls, [ORIGIN + "/alpine/all"])
        self.assertEqual(result.status, status)
        return result.body

    async def test_bounds(self) -> None:
        data = b"x" * (1 << 20)
        self.assertEqual(await self._run(200, {"content-length": str(len(data))}, data), data)
        self.assertEqual(await self._run(307, {"location": "https://else.invalid"}, b""), b"")
        cases: list[tuple[dict[str, str], bytes]] = [
            ({}, data + b"x"),
            ({"content-length": "-2"}, b""),
            ({"content-length": "9"}, b"a"),
            ({"content-length": "0"}, b"abc"),
            ({"content-encoding": "gzip"}, b""),
            ({"content-length": "9999999999"}, b""),
        ]
        for headers, body in cases:
            with self.assertRaises(AdmetosError):
                await self._run(200, headers, body)
