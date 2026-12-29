"""Disposable application, signer and ASGI connection. No network or cloud credentials."""

import asyncio
import json
import sqlite3
import time
import unittest
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import jwt
from cryptography.hazmat.primitives.asymmetric import ec
from pydantic import Field

from admetos_mcp import (
    PROTOCOL,
    READ_REDEMPTIONS_SQL,
    Access,
    Catalog,
    IssuerKeys,
    Principal,
    Product,
    PublicKeys,
    Read,
    Record,
    sqlite_read_redemptions,
    verify_read_redemptions,
)
from admetos_mcp._codec import PREFIX, REQUEST, digest, dumps, loads, safe_output

ISSUER = "https://accounts.example.org"
APP = "notes"
HOST = "notes.example.org"
URL = f"https://{HOST}/mcp"
SCOPE = "context:read"
ORG = {"name": "Example", "id": "org_example", "slug": "example", "role": "member", "membershipVersion": 2}
AGENT = {
    "sub": "agent:agt_12345678",
    "app": "govern",
    "agent": {"id": "agt_12345678", "name": "Survey"},
    "org": {"id": ORG["id"], "name": "Example", "slug": "example", "role": "agent"},
}
META = {PREFIX + "protocolVersion": PROTOCOL, PREFIX + "clientCapabilities": {}}
SIGNER = ec.generate_private_key(ec.SECP256R1())
PUBLIC = {
    **json.loads(jwt.algorithms.ECAlgorithm.to_jwk(SIGNER.public_key())),
    "kid": "local_test",
    "alg": "ES256",
    "use": "sig",
}
JWKS = {"keys": [PUBLIC]}


class Args(Record):
    record: str = Field(min_length=1, max_length=40)


class Label(Record):
    title: str = Field(min_length=1, max_length=200)


def message(method="tools/call", *, args=None, tool="get", meta=None, cursor=None, seq=1):
    params = {"_meta": meta if meta is not None else META}
    if method == "tools/call":
        params.update(name=tool, arguments={"record": "visible"} if args is None else args)
    if cursor is not None:
        params["cursor"] = cursor
    return {"jsonrpc": "2.0", "method": method, "id": seq, "params": params}


def sign(msg, *, receipt=None, claims=None, permit=None, header=None):
    now = int(time.time())
    params = msg["params"]
    cap = {"purpose": "list", "v": 1, "authority": digest("fixture"), "destination": digest(URL)}
    if msg["method"] == "tools/call":
        cap.update(
            purpose="call",
            effect="read",
            tool=params["name"],
            request=digest(
                {
                    "method": "tools/call",
                    "params": params,
                    "receipt": receipt,
                }
            ),
        )
    cap.update(permit or {})
    body = {
        "iss": ISSUER,
        "sub": "user_local",
        "client_id": "local",
        "org": ORG,
        "jti": str(uuid4()),
        "aud": "urn:admetos:app:notes",
        "iat": now,
        "exp": now + 60,
        "scope": SCOPE,
        "admetos_mcp": cap,
    }
    body.update(claims or {})
    return jwt.encode(
        body, SIGNER, algorithm="ES256", headers={"typ": "at+jwt", "kid": "local_test", **(header or {})}
    )


async def request(service, msg, *, signed=None, body=None, extra=None, route=None, stream=None, drop=None):
    headers = {
        "authorization": "Bearer " + (signed or sign(msg)),
        "content-type": "application/json",
        "mcp-method": msg["method"],
        "mcp-protocol-version": PROTOCOL,
        "host": HOST,
    }
    if msg["method"] == "tools/call":
        headers["mcp-name"] = msg["params"]["name"]
    headers.update(extra or {})
    scope = {
        "type": "http",
        "method": "POST",
        "path": "/mcp",
        "scheme": "https",
        "headers": [(k.encode(), v.encode()) for k, v in headers.items()],
        **(route or {}),
    }
    calls = asyncio.Queue()
    data = dumps(msg) if body is None else body
    calls.put_nowait({"type": "http.request", "body": data, "more_body": stream is not None})
    if stream is not None:
        calls.put_nowait({"type": "http.request", "body": stream})
    events = []

    async def receive():
        if drop is not None and calls.empty():
            await drop.wait()
            return {"type": "http.disconnect"}
        return await calls.get()

    async def send(event):
        events.append(event)

    await service(scope, receive, send)
    if not events:
        return None, None
    start, response = events
    assert dict(start["headers"])[b"cache-control"] == b"no-store"
    return start["status"], json.loads(response["body"]) if response["body"] else None


class ProductTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.acl = True
        self.calls = []
        self.lookups = []
        self.key_reads = 0
        self.output = {"title": "approved record"}
        self.started = asyncio.Event()
        self.stopped = asyncio.Event()
        self.slow = False
        self.keys = IssuerKeys(self.load)
        self.read = self.define()
        self.catalog = Catalog(APP, URL, [self.read])
        self.app = self.serve(self.catalog)

    async def load(self):
        self.key_reads += 1
        await asyncio.sleep(0)
        return JWKS

    def define(self, **overrides):
        props = {
            "name": "get",
            "description": "Read a title.",
            "principals": ("person", "agent"),
            "scopes": (SCOPE,),
            "execute": self.execute,
            "arguments": Args,
            "result": Label,
        }
        return Read(**{**props, **overrides})

    def serve(self, catalog, **options):
        return Product(
            catalog, version="1", issuer=ISSUER, keys=self.keys, authorize=self.authorize, **options
        )

    async def authorize(self, actor: Principal, access: Access):
        self.lookups.append((actor, access))
        if (
            self.acl
            and actor.workspace == ORG["id"]
            and (access.purpose == "list" or access.arguments.record == "visible")
        ):
            return frozenset(access.names)
        return frozenset()

    async def execute(self, actor, args):
        self.calls.append((actor, args))
        self.started.set()
        try:
            if self.slow:
                await asyncio.sleep(10)
            return self.output
        finally:
            self.stopped.set()

    async def test_eligible_reads_and_revocation(self):
        msg = message()
        signed = sign(msg, receipt="decision-1")
        opts = {"signed": signed, "extra": {"admetos-receipt-id": "decision-1"}}
        status, data = await request(self.app, msg, **opts)
        self.assertEqual(status, 200)
        self.assertEqual(data["result"]["structuredContent"], self.output)
        self.assertEqual(self.calls[0][0].membership_version, 2)
        self.acl = False
        _, data = await request(self.app, msg, **opts)
        self.assertTrue(data["result"]["isError"])
        self.assertEqual((len(self.lookups), len(self.calls), self.key_reads), (2, 1, 1))

    async def test_single_use_only_for_the_signed_person_and_exact_call(self):
        msg = message()
        receipt = "review-1"
        delivery = {"admetos-receipt-id": receipt}
        claims = {"client_id": "admetos-access-key", "jti": "fixture".ljust(32, "0")}
        token = sign(msg, receipt=receipt, claims=claims, permit={"singleUse": True})
        _, data = await request(self.app, msg, signed=token, extra=delivery)
        self.assertTrue(data["result"]["isError"])
        visits = []

        async def claim(ticket, expires):
            visits.append(ticket)
            raise OSError("Unknown commit")

        app = self.serve(self.catalog, redeem=claim)
        for marker, changed in [
            (False, {}),
            (1, {}),
            (True, {"client_id": "oauth"}),
            (True, {"jti": "bad"}),
        ]:
            bad = sign(
                msg,
                receipt=receipt,
                claims={**claims, **changed},
                permit={"singleUse": marker},
            )
            self.assertEqual((await request(app, msg, signed=bad, extra=delivery))[0], 401)
        for payload in [
            message(seq="1"),
            message(args={"record": "other"}),
            message("server/discover"),
        ]:
            self.assertEqual((await request(app, payload, signed=token, extra=delivery))[0], 401)
        self.acl = False
        await request(app, msg, signed=token, extra=delivery)
        self.assertEqual(visits, [])
        self.acl = True
        _, data = await request(app, msg, signed=token, extra=delivery)
        self.assertTrue(data["result"]["isError"])
        self.assertEqual(
            visits,
            ["sha256:1d8b0f840fb654c5089cc6efa1e7f026cf31cd79dcd03a7caa839d8e3c6452ef"],
        )
        self.assertEqual(self.calls, [])
        await request(app, msg)
        self.assertEqual((len(self.calls), len(visits)), (1, 1))

    async def test_redemption_fixture_contract_and_first_failure(self):
        with TemporaryDirectory() as directory:
            path = Path(directory) / "shared.sqlite"
            with closing(sqlite3.connect(path)) as db:
                db.executescript(READ_REDEMPTIONS_SQL)

                async def connect(index):
                    return sqlite_read_redemptions(path)

                result = await verify_read_redemptions(connect)
                self.assertEqual(
                    result,
                    {
                        "format": "admetos.mcp-read-redemptions/v1",
                        "ok": True,
                        "approved": False,
                        "contenders": 32,
                        "unique": 34,
                        "repeats": 65,
                    },
                )
                sql = "select count(*) from admetos_mcp_read_redemptions"
                self.assertEqual(db.execute(sql).fetchone(), (34,))

        for defect in ["handles", "deadline", "race", "independent", "fresh-handle"]:
            entries = set()

            async def broken(index, defect=defect, entries=entries):
                if defect == "handles":
                    raise RuntimeError("private connection failure")

                async def redeem(ticket, expires):
                    now = int(time.time())
                    if not now < expires <= now + 65:
                        return 0 if defect == "deadline" else False
                    if defect == "race":
                        return True
                    if defect == "independent" and entries:
                        return False
                    if defect == "fresh-handle" and index == 32:
                        return True
                    won = ticket not in entries
                    entries.add(ticket)
                    return won

                return redeem

            self.assertEqual(
                await verify_read_redemptions(broken),
                {
                    "format": "admetos.mcp-read-redemptions/v1",
                    "ok": False,
                    "approved": False,
                    "stage": defect,
                },
            )

    async def test_concurrent_single_use_primary_and_restart(self):
        msg = message()
        claims = {"client_id": "admetos-access-key", "jti": "fixture".ljust(32, "0")}
        token = sign(msg, receipt="review-2", claims=claims, permit={"singleUse": True})
        delivery = {"admetos-receipt-id": "review-2"}
        with TemporaryDirectory() as root:
            path = Path(root) / "redemption #1.sqlite"
            with closing(sqlite3.connect(path)) as primary:
                primary.executescript(READ_REDEMPTIONS_SQL)

            async def attempt():
                app = self.serve(self.catalog, redeem=sqlite_read_redemptions(path))
                _, response = await request(app, msg, signed=token, extra=delivery)
                return response["result"]

            results = await asyncio.gather(*(attempt() for _ in range(32)))
            self.assertEqual(sum("structuredContent" in r for r in results), 1)
            self.assertTrue((await attempt())["isError"])
            self.assertEqual(len(self.calls), 1)
            with closing(sqlite3.connect(path)) as primary:
                tickets = primary.execute("select ticket from admetos_mcp_read_redemptions").fetchall()
                self.assertEqual(
                    tickets,
                    [("sha256:1d8b0f840fb654c5089cc6efa1e7f026cf31cd79dcd03a7caa839d8e3c6452ef",)],
                )
            path.unlink()
            self.assertFalse(path.exists())
            with self.assertRaises(FileNotFoundError):
                sqlite_read_redemptions(path)

    @staticmethod
    def fixed_call():
        meta = {
            **META,
            PREFIX + "clientInfo": {"name": "admetos-mcp-gateway", "version": "1.0.0"},
        }
        msg = message(meta=meta)
        nonce = "aad861b4-eac5-4263-af97-554a8bc70cc6"
        proof = {
            "v": 1,
            "app": APP,
            "nonce": nonce,
            "digest": digest(
                [
                    "admetos.fixed-read-input/v1",
                    nonce,
                    APP,
                    "get",
                    {"record": "visible"},
                ]
            ),
        }
        return msg, proof

    async def test_fixed_input_and_current_call_are_both_required(self):
        msg, proof = self.fixed_call()
        meta = msg["params"]["_meta"]
        nonce = proof["nonce"]
        key = {"client_id": "admetos-access-key"}

        async def submit(wire=msg, expected=proof, client=key, receipt="decision-1", **kwargs):
            # Always re-sign the complete call. Only the fixed approval rules
            # out a conflicting but otherwise valid new delegation.
            signed = sign(wire, receipt=receipt, claims=client, permit={"fixedInput": expected})
            extra = {"admetos-receipt-id": receipt} if receipt else {}
            return (await request(self.app, wire, signed=signed, extra=extra, **kwargs))[0]

        for malformed in [
            None,
            {},
            {**proof, "v": True},
            {**proof, "app": "other"},
            {**proof, "nonce": nonce.upper()},
            {**proof, "digest": digest("other")},
            {**proof, "more": True},
        ]:
            self.assertEqual(await submit(expected=malformed), 401)
        for changed in [
            message(),
            message(meta=meta, args={"record": "changed"}),
            message(meta=meta, seq="1"),
            message(meta={**meta, "more": {}}),
            message(meta=meta, cursor="hidden"),
            {**msg, "more": 1},
            message("server/discover", meta=meta),
            message("tools/list", meta=meta),
        ]:
            self.assertEqual(await submit(changed), 401)
        self.assertEqual(await submit(receipt=None), 401)
        self.assertEqual(await submit(client={}), 401)
        self.assertEqual(await submit(body=b" " + dumps(msg)), 400)
        self.assertEqual(await submit(body=b'{"id":0,' + dumps(msg)[1:]), 400)
        self.assertEqual(await submit(body=b" " * 16_384 + dumps(msg)), 413)
        for wrong in [
            0.5,
            1.0,
            "a\nb",
            "e\u0301",
            "amk_fake",
            {"token": "reject"},
            [0] * 33,
        ]:
            args = {"record": wrong}
            cap = {
                **proof,
                "digest": digest(["admetos.fixed-read-input/v1", nonce, APP, "get", args]),
            }
            self.assertEqual(await submit(message(meta=meta, args=args), cap), 401)
        self.assertEqual((len(self.lookups), len(self.calls)), (0, 0))
        self.assertEqual(await submit(), 200)
        self.assertEqual((len(self.lookups), len(self.calls)), (1, 1))

    async def test_oauth_task_matches_consent_and_redeems_once(self):
        msg, proof = self.fixed_call()
        receipt = "decision-4"
        extra = {"admetos-receipt-id": receipt}
        fixed = {"fixedInput": proof, "singleUse": True}
        actor = {"jti": "q" * 32}
        approved = {**actor, "admetos_oauth_ticket": True}
        visits = []

        async def claim(ticket, expires):
            visits.append(ticket)
            return visits.count(ticket) == 1

        app = self.serve(self.catalog, redeem=claim)

        async def submit(claims, permit=fixed, payload=msg):
            token = sign(payload, claims=claims, permit=permit, receipt=receipt)
            return await request(app, payload, signed=token, extra=extra)

        for who in [
            actor,
            {**approved, "client_id": "admetos-access-key"},
            {**approved, **AGENT},
            {**approved, "jti": "bad_ticket"},
            *({**approved, "admetos_oauth_ticket": value} for value in [False, 1, None, "once"]),
        ]:
            self.assertEqual((await submit(who))[0], 401)
        for key in (
            "admetos_key_once",
            "admetos_metered_read",
            "admetos_read_inputs",
            "admetos_agent_input",
            "admetos_agent_reads",
            "mcpGrant",
            "sid",
            "app",
            "key",
            "agent",
            "act",
            "cnf",
        ):
            self.assertEqual((await submit({**approved, key: None}))[0], 401)
        for permit in [{}, {"fixedInput": proof}, {"singleUse": True}, {**fixed, "singleUse": 1}]:
            self.assertEqual((await submit(approved, permit))[0], 401)
        changed = message(args={"record": "other"}, meta=msg["params"]["_meta"])
        self.assertEqual((await submit(approved, payload=changed))[0], 401)
        listing = message("tools/list")
        selection = {"v": 1, "catalog": self.catalog.namespace, "count": 1, "bits": "AQ"}
        token = sign(listing, claims={**approved, "admetos_mcp_selection": selection})
        self.assertEqual((await request(app, listing, signed=token))[0], 401)
        self.assertFalse(self.lookups or visits or self.calls)
        self.assertIn("structuredContent", (await submit(approved))[1]["result"])
        self.assertTrue((await submit(approved))[1]["result"]["isError"])
        self.assertEqual(visits, [digest(["admetos.mcp-read-ticket/v1", ISSUER, APP, approved["jti"]])] * 2)
        self.assertEqual([person.kind for person, _ in self.calls], ["person"])

    async def test_agent_proof_matches_actor_input_and_usage(self):
        msg, proof = self.fixed_call()
        receipt = "decision-2"
        extra = {"admetos-receipt-id": receipt}
        fixed = {"fixedInput": proof}
        metered = {**fixed, "singleUse": True}
        agent = {**AGENT, "jti": "a" * 32}
        approved = {**agent, "admetos_agent_input": True}
        once = {**agent, "admetos_agent_input": "once"}
        visits = []

        async def claim(ticket, expires):
            visits.append(ticket)
            return visits.count(ticket) == 1

        app = self.serve(self.catalog, redeem=claim)

        async def submit(actor, permit, payload=msg):
            token = sign(payload, claims=actor, permit=permit, receipt=receipt)
            return await request(app, payload, signed=token, extra=extra)

        for actor, permit in [
            (agent, fixed),
            (agent, metered),
            (agent, {"singleUse": True}),
            (approved, {}),
            (approved, metered),
            (once, fixed),
            (once, {"singleUse": True}),
            ({**once, "client_id": "admetos-access-key"}, metered),
            ({**once, "jti": "bad_ticket"}, metered),
            ({**approved, "app": "notes"}, fixed),
            ({**approved, "admetos_agent_reads": {}}, fixed),
            ({**approved, "admetos_agent_input": 1}, fixed),
            ({**once, "admetos_agent_input": None}, metered),
            ({"admetos_agent_input": True, "client_id": "admetos-access-key"}, fixed),
            ({"admetos_agent_input": None}, {}),
            ({"admetos_agent_reads": {}}, {}),
        ]:
            self.assertEqual((await submit(actor, permit))[0], 401)
        changed = message(args={"record": "other"}, meta=msg["params"]["_meta"])
        self.assertEqual((await submit(once, metered, changed))[0], 401)
        listing = message("tools/list")
        selection = {"v": 1, "catalog": self.catalog.namespace, "count": 1, "bits": "AQ"}
        token = sign(listing, claims={**approved, "admetos_mcp_selection": selection})
        self.assertEqual((await request(app, listing, signed=token))[0], 401)
        self.assertFalse(self.lookups or visits or self.calls)
        self.assertIn("structuredContent", (await submit(approved, fixed))[1]["result"])
        self.assertFalse(visits)
        self.assertIn("structuredContent", (await submit(once, metered))[1]["result"])
        self.assertTrue((await submit(once, metered))[1]["result"]["isError"])
        self.assertEqual(visits, [digest(["admetos.mcp-read-ticket/v1", ISSUER, APP, once["jti"]])] * 2)
        self.assertEqual([actor.kind for actor, _ in self.calls], ["agent", "agent"])

    async def test_ticket_minima_before_acl_and_committed_listing(self):
        msg, proof = self.fixed_call()
        receipt = "decision-3"
        extra = {"admetos-receipt-id": receipt}
        visits = []

        async def claim(ticket, expires):
            visits.append(ticket)
            return True

        for bad in [True, False, "", "once", [], "SINGLE-USE"]:
            with self.assertRaises(ValueError):
                self.define(read_ticket=bad)
        self.assertEqual(self.catalog.namespace, digest(["admetos.mcp-list/v1", APP, ["get"]]))
        self.assertNotIn("readTicket", self.read.declaration)

        for requirement in ["single-use", "fixed-single-use"]:
            guarded = self.define(read_ticket=requirement)
            catalog = Catalog(APP, URL, [self.define(name="title"), guarded])
            self.assertEqual(catalog.mcp["tools"][0]["readTicket"], requirement)
            self.assertEqual(guarded.wire, self.read.wire)
            self.assertEqual(
                catalog.namespace,
                digest(["admetos.mcp-list/v2", APP, [["get", requirement], ["title", None]]]),
            )
            for invalid in [None, True, {}]:
                with self.assertRaises(TypeError):
                    self.serve(catalog, redeem=invalid)
            app = self.serve(catalog, redeem=claim)
            listing = message("tools/list")
            for version, code in [
                (digest(["admetos.mcp-list/v1", APP, ["get", "title"]]), 401),
                (catalog.namespace, 200),
            ]:
                selection = {"v": 1, "catalog": version, "count": 2, "bits": "AQ"}
                token = sign(listing, claims={"admetos_mcp_selection": selection})
                self.assertEqual((await request(app, listing, signed=token))[0], code)

            for single, fixed in [(False, False), (False, True), (True, False), (True, True)]:
                cap = {}
                if fixed:
                    cap["fixedInput"] = proof
                if single:
                    cap["singleUse"] = True
                claims = {"client_id": "admetos-access-key", "jti": uuid4().hex}
                token = sign(msg, claims=claims, receipt=receipt, permit=cap)
                self.lookups.clear()
                visits.clear()
                self.calls.clear()
                status, data = await request(app, msg, signed=token, extra=extra)
                expected = int(single and (fixed or requirement == "single-use"))
                self.assertEqual(status, 200)
                self.assertEqual("structuredContent" in data["result"], bool(expected))
                self.assertEqual((len(self.lookups), len(visits), len(self.calls)), (expected,) * 3)

    async def test_identity_scope_lifetime_and_purpose(self):
        msg = message()
        for wrong in [
            {"iss": "https://other.example.org"},
            {"aud": "urn:admetos:mcp"},
            {"aud": ["urn:admetos:app:notes"]},
            {"aud": "urn:admetos:app:another"},
            {"org": {**ORG, "role": "app"}},
            {"act": {"sub": "other"}},
            {"cnf": {}},
            {"agent": {}},
            {"admetos_mcp": None},
            {"exp": int(time.time()) + 100},
            {"iat": int(time.time()) + 30},
            {"iat": True},
            {"jti": "123"},
            {"exp": 1},
            {"sub": "agent:agt_12345678"},
            {"org": {**ORG, "teams": ["invalid"]}},
        ]:
            with self.subTest(keys=sorted(wrong)):
                self.assertEqual((await request(self.app, msg, signed=sign(msg, claims=wrong)))[0], 401)
        for permit in [
            {"destination": digest(URL + "/other")},
            {"v": True},
            {"authority": "unknown"},
            {"tool": "x"},
            {"purpose": "status"},
            {"purpose": "list"},
            {"effect": "write"},
            {"unknown": True},
        ]:
            self.assertEqual((await request(self.app, msg, signed=sign(msg, permit=permit)))[0], 401)
        for header in [{"typ": "JWT"}, {"kid": "other"}]:
            self.assertEqual((await request(self.app, msg, signed=sign(msg, header=header)))[0], 401)
        token = sign(msg, claims={"scope": "org:read"})
        self.assertEqual((await request(self.app, msg, signed=token))[0], 400)
        self.assertFalse(self.lookups or self.calls)

    async def test_exact_params_and_method(self):
        msg = message()
        token = sign(msg)
        for other in [
            message(args={"record": "other"}),
            message(meta={**META, "data": 1}),
            message(tool="changed"),
            message("tools/list"),
        ]:
            self.assertEqual((await request(self.app, other, signed=token))[0], 401)
        self.assertEqual((await request(self.app, msg, signed=sign(message("tools/list"))))[0], 401)
        self.assertEqual((await request(self.app, msg, extra={"mcp-name": "different"}))[0], 400)
        self.assertEqual((await request(self.app, msg, extra={"mcp-method": "tools/list"}))[0], 400)
        self.assertEqual((await request(self.app, msg, extra={"mcp-protocol-version": "old"}))[0], 400)
        self.assertEqual(
            (await request(self.app, msg, signed=token, extra={"admetos-receipt-id": "x"}))[0], 401
        )
        self.assertFalse(self.lookups or self.calls)
        # The response id has no authority. The complete parameter object does.
        self.assertEqual((await request(self.app, message(seq="next"), signed=token))[1]["id"], "next")

    async def test_input_output_and_record_checks(self):
        for args in [{"record": 1}, {}, {"record": "visible", "other": 1}, {"record": "x" * 41}]:
            self.assertTrue((await request(self.app, message(args=args)))[1]["result"]["isError"])
        self.assertFalse(self.lookups)
        self.assertTrue(
            (await request(self.app, message(args={"record": "private"})))[1]["result"]["isError"]
        )
        self.assertFalse(self.calls)
        for bad in [{"title": "allowed", "extra": "private"}, {"title": 12}, {"title": "adm_" + "x" * 32}]:
            self.output = bad
            _, data = await request(self.app, message())
            self.assertTrue(data["result"]["isError"])
            self.assertNotIn("private", str(data))

    async def test_strict_request_transport(self):
        msg = message()
        for extra, status in [
            ({"origin": "https://example.org"}, 403),
            ({"host": "other.example.org"}, 404),
            ({"content-type": "text/plain"}, 415),
            ({"content-encoding": "gzip"}, 415),
            ({"content-length": "10000000"}, 413),
            ({"authorization": "missing"}, 401),
            ({"Host": HOST}, 400),
        ]:
            self.assertEqual((await request(self.app, msg, extra=extra))[0], status)
        for route in [
            {"path": "/else"},
            {"raw_path": b"/%6dcp"},
            {"query_string": b"x=1"},
            {"scheme": "http"},
        ]:
            self.assertEqual((await request(self.app, msg, route=route))[0], 404)
        self.assertEqual((await request(self.app, msg, route={"method": "GET"}))[0], 405)
        self.assertEqual((await request(self.app, msg, body=b"{" * REQUEST, stream=b"}"))[0], 413)
        for bad in [b'{"x":1,"x":2}', b'"\xff"', b"NaN", b"[" * 65 + b"]" * 65, b"12345678901234567890"]:
            self.assertEqual((await request(self.app, msg, body=bad))[0], 400)
        self.assertFalse(self.lookups or self.calls)

    async def test_restricted_person_and_agent(self):
        app = self.serve(Catalog(APP, URL, [self.define(person_roles=("owner",))]))
        msg = message()
        self.assertEqual((await request(app, msg))[0], 400)
        self.assertFalse(self.lookups)
        agent = AGENT
        self.assertEqual((await request(app, msg, signed=sign(msg, claims=agent)))[0], 200)
        self.assertEqual(self.calls[-1][0].kind, "agent")
        self.assertEqual(self.calls[-1][0].id, "agt_12345678")
        self.assertEqual((await request(app, msg, signed=sign(msg, claims={**agent, "sid": "test"})))[0], 401)

    async def test_name_ceiling_precedes_product_acl(self):
        catalog = Catalog(APP, URL, [self.define(name="get.v2"), self.read])
        app = self.serve(catalog)
        msg = message("tools/list")
        selection = {
            "v": 1,
            "count": 2,
            "catalog": digest(["admetos.mcp-list/v1", APP, ["get", "get.v2"]]),
            "bits": "Ag",
        }

        async def fetch(data, view):
            token = sign(data, claims={"admetos_mcp_selection": view})
            return await request(app, data, signed=token)

        self.assertEqual((await request(app, msg))[0], 401)
        self.assertFalse(self.lookups)
        page = (await fetch(msg, selection))[1]["result"]
        self.assertEqual([t["name"] for t in page["tools"]], ["get.v2"])
        self.assertEqual(tuple(self.lookups[0][1].names), ("get.v2",))
        self.acl = False
        self.assertEqual((await fetch(msg, selection))[1]["result"]["tools"], [])
        self.acl = True
        self.lookups.clear()
        for view in [
            None,
            {**selection, "v": True},
            {**selection, "count": 3},
            {**selection, "bits": "AA"},
            {**selection, "bits": "BA"},
            {**selection, "bits": "Ag=="},
            {**selection, "bits": "Ah"},
            {**selection, "catalog": digest(["admetos.mcp-list/v1", "wiki", ["get", "get.v2"]])},
            {**selection, "catalog": digest(["admetos.mcp-list/v1", APP, ["get", "get.v3"]])},
            {**selection, "extra": 0},
        ]:
            self.assertEqual((await fetch(msg, view))[0], 401)
        self.assertEqual((await fetch(message(), selection))[0], 401)
        self.assertFalse(self.lookups)
        self.assertFalse(self.calls)

    async def test_paging_applies_fresh_permissions(self):
        app = self.serve(Catalog(APP, URL, [self.define(name=f"label_{i:03}") for i in range(103)]))
        msg = message("tools/list")
        signed = sign(
            msg,
            claims={
                "admetos_mcp_selection": {
                    "v": 1,
                    "count": 103,
                    "catalog": app.catalog.namespace,
                    "bits": "________________fw",
                }
            },
        )
        page = (await request(app, msg, signed=signed))[1]["result"]
        self.assertEqual(len(page["tools"]), 100)
        self.assertEqual(page["cacheScope"], "private")
        self.assertEqual(page["ttlMs"], 0)
        self.assertEqual(page["nextCursor"], "label_099")
        more = message("tools/list", cursor=page["nextCursor"])
        last = (await request(app, more, signed=signed))[1]["result"]
        self.assertEqual(len(last["tools"]), 3)
        self.assertNotIn("nextCursor", last)
        self.acl = False
        self.assertEqual((await request(app, more, signed=signed))[1]["result"]["tools"], [])
        self.assertEqual(len(self.lookups), 3)
        self.assertFalse(self.calls)

    async def test_no_ambient_key_fetch_and_fresh_principals(self):
        msg = message()
        tokens = [sign(msg, claims={"sub": f"subject-{i}"}) for i in range(16)]
        results = await asyncio.gather(*(request(self.app, msg, signed=t) for t in tokens))
        self.assertTrue(all(r[0] == 200 for r in results))
        self.assertEqual({p.id for p, _ in self.calls}, {f"subject-{i}" for i in range(16)})
        self.assertEqual(self.key_reads, 1)
        self.keys.invalidate()
        await request(self.app, msg)
        self.assertEqual(self.key_reads, 2)

    async def test_key_rotation_during_load_and_outage(self):
        async def changed():
            changed_keys.invalidate()
            return JWKS

        changed_keys = IssuerKeys(changed)
        with self.assertRaises(RuntimeError):
            await changed_keys()
        snapshot = PublicKeys(JWKS)
        with patch("admetos_mcp.identity.time.monotonic", return_value=10**12), self.assertRaises(ValueError):
            snapshot.decode(sign(message()), ISSUER, APP)
        calls = []

        async def down():
            calls.append(1)
            raise RuntimeError("private")

        missing = IssuerKeys(down)
        for _ in range(2):
            with self.assertRaises(RuntimeError):
                await missing()
        self.assertEqual(len(calls), 1)

    async def test_cancel_and_timeout_no_result(self):
        self.slow = True
        self.assertEqual(await request(self.app, message(), drop=self.started), (None, None))
        self.assertTrue(self.stopped.is_set())
        status, result = await request(self.serve(self.catalog, timeout=0.05), message())
        self.assertEqual((status, result), (503, None))

    def test_bad_declarations_and_isolated_exports(self):
        for override in [
            {"name": "spaces here"},
            {"scopes": ()},
            {"principals": ()},
            {"scopes": ("wallet:charge",)},
            {"person_roles": ()},
            {"principals": ("agent",), "person_roles": ("owner",)},
        ]:
            with self.assertRaises(ValueError):
                self.define(**override)
        for invalid in [
            "http://example.org/mcp",
            URL + "?test",
            URL + "/..",
            "https://acct@notes.example/mcp",
        ]:
            with self.assertRaises(ValueError):
                Catalog(APP, invalid, [self.read])
        with self.assertRaises(ValueError):
            Catalog(APP, URL, [self.read, self.read])
        self.catalog.listing["tools"][0]["name"] = "other"
        self.assertEqual(self.catalog.listing["tools"][0]["name"], "get")
        self.assertEqual(self.catalog.mcp["tools"][0]["effect"], "read")
        self.assertEqual(self.catalog.auth["agents"]["scopes"], [SCOPE])

    async def test_example_title_lookup(self):
        from importlib.util import module_from_spec, spec_from_file_location
        from pathlib import Path

        path = Path(__file__).resolve().parents[1] / "examples" / "notes.py"
        spec = spec_from_file_location("notes", path)
        example = module_from_spec(spec)
        spec.loader.exec_module(example)

        class Reader:
            async def can_list(self, workspace, person):
                return (workspace, person) == ("org_example", "user_local")

            async def can_read(self, workspace, person, note):
                return await self.can_list(workspace, person) and note == "visible"

            async def visible_title(self, workspace, person, note):
                return "Example" if await self.can_read(workspace, person, note) else None

        with TemporaryDirectory() as directory:
            path = Path(directory) / "notes.sqlite"
            with closing(sqlite3.connect(path)) as db:
                db.executescript(READ_REDEMPTIONS_SQL)
                app = example.build(Reader(), self.load, redeem=sqlite_read_redemptions(path))
                self.assertEqual(app.catalog.mcp["tools"][0]["readTicket"], "fixed-single-use")
                meta = self.fixed_call()[0]["params"]["_meta"]
                for record in ["visible", "hidden"]:
                    args = {"note_id": record}
                    msg = message(tool="get_note", args=args, meta=meta)
                    self.assertTrue((await request(app, msg))[1]["result"]["isError"])
                    nonce = str(uuid4())
                    proof = {
                        "v": 1,
                        "app": APP,
                        "nonce": nonce,
                        "digest": digest(["admetos.fixed-read-input/v1", nonce, APP, "get_note", args]),
                    }
                    token = sign(
                        msg,
                        receipt="test-1",
                        claims={"client_id": "admetos-access-key", "jti": uuid4().hex},
                        permit={"fixedInput": proof, "singleUse": True},
                    )
                    delivery = {"signed": token, "extra": {"admetos-receipt-id": "test-1"}}
                    status, reply = await request(app, msg, **delivery)
                    self.assertEqual(status, 200)
                    if record == "visible":
                        self.assertEqual(reply["result"]["structuredContent"], {"title": "Example"})
                    else:
                        self.assertTrue(reply["result"]["isError"])
                    self.assertTrue((await request(app, msg, **delivery))[1]["result"]["isError"])
                sql = "select count(*) from admetos_mcp_read_redemptions"
                self.assertEqual(db.execute(sql).fetchone(), (1,))
                self.assertEqual(self.key_reads, 1)

    def test_keys_and_json_limits(self):
        self.assertFalse(safe_output(dumps({"key": "amk_" + "Q" * 40})))
        for keys in [[], [PUBLIC, PUBLIC], [{**PUBLIC, "alg": "none"}], [{**PUBLIC, "d": "not_public"}]]:
            with self.assertRaises(ValueError):
                PublicKeys({"keys": keys})
        self.assertFalse(safe_output(dumps({"message": "Bearer fixture_value"})))
        with self.assertRaises(ValueError):
            loads(b'{"value":1e400}')
