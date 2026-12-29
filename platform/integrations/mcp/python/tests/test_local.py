"""Signed ASGI requests exercising the local projection and its denial paths."""

import asyncio
import itertools
import json
import os
import unittest
from dataclasses import replace
from uuid import uuid4

import test_product as wire

from admetos_mcp import IssuerKeys, LocalGrant, LocalKey, LocalProduct, LocalRead, LocalResult


def grant(key, **changes):
    current = LocalGrant(
        key=key,
        workspace_id="local-space",
        actor_id="local-reader",
        grant_id="grant-a",
        revision="revision-4",
        role="owner" if key.kind == "person" else "agent",
        membership_version=2 if key.kind == "person" else None,
        active=True,
        tools=frozenset(["get"]),
    )
    return replace(current, **changes)


def result(**changes):
    row = LocalResult(
        workspace_id="local-space",
        actor_id="local-reader",
        grant_id="grant-a",
        revision="revision-4",
        tool="get",
        granted=True,
        value=wire.Label(title="Visible record"),
    )
    return replace(row, **changes)


class LocalTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []
        self.current = grant
        self.row = result()
        self.member = True
        self.seen = set()
        self.service = self.build()

    async def keys(self):
        return wire.JWKS

    async def resolve(self, key):
        self.calls.append(("resolve", key))
        return self.current(key)

    async def authorize(self, context, args):
        self.calls.append(("authorize", context))
        return self.member if args.record == "visible" else False

    async def query(self, context, args):
        self.calls.append(("query", context))
        return self.row

    async def redeem(self, ticket, expires):
        self.calls.append(("redeem", ticket))
        if ticket in self.seen:
            return False
        self.seen.add(ticket)
        return True

    def read(self, **options):
        return LocalRead(
            **{
                "name": "get",
                "description": "Read one visible title.",
                "scopes": (wire.SCOPE,),
                "principals": ("person", "agent"),
                "arguments": wire.Args,
                "result": wire.Label,
                "authorize": self.authorize,
                "query": self.query,
                "read_ticket": None,
                **options,
            }
        )

    def build(self, *reads, **overrides):
        return LocalProduct(
            wire.APP,
            wire.URL,
            reads or [self.read()],
            **{
                "version": "1.0",
                "issuer": wire.ISSUER,
                "keys": IssuerKeys(self.keys),
                "resolve": self.resolve,
                "redeem": self.redeem,
                **overrides,
            },
        )

    def events(self):
        return [name for name, _ in self.calls]

    async def submit(self, allowed, *, app=None, claims=None, args=None):
        msg = wire.message(args=args)
        signature = wire.sign(msg, claims=claims)
        status, response = await wire.request(app or self.service, msg, signed=signature)
        self.assertEqual(status, 200)
        data = response["result"]
        if allowed:
            self.assertEqual(data["structuredContent"]["title"], "Visible record")
        else:
            self.assertTrue(data["isError"])
            self.assertNotIn("structuredContent", data)
            self.assertNotIn("Visible record", json.dumps(data))

    async def listing(self, app=None, *, claims=None, mask="AQ"):
        target = app or self.service
        selection = {
            "v": 1,
            "catalog": target.catalog.namespace,
            "count": len(target.catalog.tools),
            "bits": mask,
        }
        msg = wire.message("tools/list")
        token = wire.sign(msg, claims={**(claims or {}), "admetos_mcp_selection": selection})
        status, response = await wire.request(target, msg, signed=token)
        self.assertEqual(status, 200)
        return [t["name"] for t in response["result"]["tools"]]

    async def test_exact_actor_tuple_and_current_local_role(self):
        self.assertEqual(await self.listing(), ["get"])
        self.assertEqual(self.events(), ["resolve"])
        key = LocalKey(
            issuer=wire.ISSUER,
            app=wire.APP,
            workspace=wire.ORG["id"],
            kind="person",
            subject="user_local",
            client_id="local",
        )
        self.assertEqual(self.calls[0][1], key)
        await self.submit(True)
        self.assertEqual(self.events(), ["resolve", "resolve", "authorize", "query"])
        context = self.calls[-1][1]
        self.assertIs(context, self.calls[-2][1])
        self.assertEqual((context.kind, context.role), ("person", "member"))
        self.assertFalse(
            any(hasattr(context, k) for k in ["token_id", "teams", "issuer", "subject", "client_id"])
        )
        self.current = lambda k: None
        self.assertEqual(await self.listing(), [])
        await self.submit(False)
        self.assertEqual(self.events().count("query"), 1)

    async def test_roles_intersect_on_listing_and_call(self):
        roles = ("member", "admin", "owner")
        receipts = []
        for mask in range(1, 8):
            permitted = tuple(r for i, r in enumerate(roles) if mask & (1 << i))
            app = self.build(self.read(person_roles=permitted))
            for i, j in itertools.product(range(3), repeat=2):
                self.calls.clear()
                self.current = lambda key, role=roles[j]: grant(key, role=role)
                claims = {"org": {**wire.ORG, "role": roles[i]}}
                allowed = roles[i] in permitted and roles[min(i, j)] in permitted
                listed = await self.listing(app, claims=claims)
                self.assertEqual(listed, ["get"] if allowed else [])
                msg = wire.message()
                status, response = await wire.request(app, msg, signed=wire.sign(msg, claims=claims))
                self.assertEqual(status, 200 if roles[i] in permitted else 400)
                if roles[i] not in permitted:
                    self.assertEqual(response["error"]["code"], -32602)
                    self.assertEqual(self.calls, [])
                self.assertEqual("structuredContent" in response.get("result", {}), allowed)
                self.assertEqual(self.events().count("query"), int(allowed))
                if allowed:
                    self.assertEqual(self.calls[-1][1].role, roles[min(i, j)])
                receipts.append(
                    [
                        mask,
                        i,
                        j,
                        bool(listed),
                        "structuredContent" in response.get("result", {}),
                        self.events().count("resolve"),
                        self.events().count("query"),
                        self.calls[-1][1].role if "query" in self.events() else None,
                    ]
                )
        if os.environ.get("MCP_EVIDENCE") == "1":
            print("\nMCP_PYTHON_ROLES " + json.dumps(receipts, separators=(",", ":")), flush=True)
        self.calls.clear()
        self.current = grant
        self.assertEqual(await self.listing(claims=wire.AGENT), ["get"])
        await self.submit(True, claims=wire.AGENT)
        self.assertEqual(self.calls[0][1].subject, wire.AGENT["agent"]["id"])
        self.assertEqual(self.calls[-1][1].role, "agent")
        self.current = lambda k: grant(k, role="owner")
        await self.submit(False, claims=wire.AGENT)
        self.current = lambda k: grant(k, membership_version=2)
        await self.submit(False, claims=wire.AGENT)
        self.assertEqual(self.events().count("query"), 1)

    async def test_deny_ambiguous_or_stale_links_before_domain_checks(self):
        cases = [
            lambda key: None,
            lambda key: {},
            lambda key: grant(key, active=1),
            lambda key: grant(key, active=False),
            lambda key: grant(key, tools=frozenset()),
            lambda key: grant(key, tools=frozenset(["other"])),
            lambda key: grant(key, tools=frozenset(["get", "other"])),
            lambda key: grant(key, tools=["get"]),
            lambda key: grant(key, tools={"get"}),
            lambda key: grant(key, membership_version=1),
            lambda key: grant(key, membership_version=2.0),
            lambda key: grant(key, membership_version=None),
            lambda key: grant(key, role="agent"),
            lambda key: grant(key, grant_id="a\tb"),
            lambda key: grant(key, revision="1 "),
            lambda key: grant(key, workspace_id=""),
            lambda key: grant(key, actor_id="a" * 257),
            lambda key: grant(key, actor_id="😀" * 129),
            lambda key: grant(key, workspace_id="\ufeffspace"),
            lambda key: grant(key, grant_id="\ud800"),
        ]
        for field in ["issuer", "app", "workspace", "kind", "subject", "client_id"]:
            cases.append(lambda key, field=field: grant(replace(key, **{field: "different"})))
        for self.current in cases:
            self.assertEqual(await self.listing(), [])
            await self.submit(False)
        self.assertEqual(set(self.events()), {"resolve"})

    async def test_domain_denial_and_snapshot_mismatch_withhold_results(self):
        await self.submit(False, args={"record": "visible", "workspace": "other"})
        self.assertEqual(self.events(), [])
        for self.member in (False, None, 1, "granted"):
            await self.submit(False)
        self.member = True
        await self.submit(False, args={"record": "different"})
        self.assertNotIn("query", self.events())
        for self.row in [
            None,
            {},
            result(granted=False),
            result(granted=1),
            result(value={"title": "Visible record", "extra": 1}),
            *(
                result(**{k: "different"})
                for k in ["workspace_id", "actor_id", "grant_id", "revision", "tool"]
            ),
        ]:
            await self.submit(False)
        self.assertEqual(self.events().count("query"), 10)

    async def test_fixed_ticket_is_claimed_only_after_current_authorization(self):
        msg, proof = wire.ProductTest.fixed_call()
        app = self.build(self.read(read_ticket="fixed-single-use"))
        claims = {"client_id": "admetos-access-key", "jti": uuid4().hex}
        signed = wire.sign(
            msg, receipt="decision", claims=claims, permit={"singleUse": True, "fixedInput": proof}
        )

        async def dispatch():
            status, response = await wire.request(
                app, msg, signed=signed, extra={"admetos-receipt-id": "decision"}
            )
            self.assertEqual(status, 200)
            return "structuredContent" in response["result"]

        await self.submit(False, app=app)
        self.assertEqual(self.calls, [])
        self.member = False
        self.assertFalse(await dispatch())
        self.assertEqual(self.events(), ["resolve", "authorize"])
        self.member = True
        self.assertTrue(await dispatch())
        self.assertEqual(self.events()[-4:], ["resolve", "authorize", "redeem", "query"])
        self.assertFalse(await dispatch())
        self.assertEqual(self.events()[-3:], ["resolve", "authorize", "redeem"])

    async def test_revision_changed_during_claim_withholds_value_and_consumes_ticket(self):
        msg, proof = wire.ProductTest.fixed_call()

        async def changed(ticket, expires):
            self.row = result(revision="revision-5")
            return await self.redeem(ticket, expires)

        app = self.build(self.read(read_ticket="fixed-single-use"), redeem=changed)
        claims = {"client_id": "admetos-access-key", "jti": uuid4().hex}
        signed = wire.sign(
            msg, receipt="decision", claims=claims, permit={"singleUse": True, "fixedInput": proof}
        )
        for _ in range(2):
            status, response = await wire.request(
                app, msg, signed=signed, extra={"admetos-receipt-id": "decision"}
            )
            self.assertEqual(status, 200)
            self.assertTrue(response["result"]["isError"])
            self.assertNotIn("Visible record", json.dumps(response))
        self.assertEqual(len(self.seen), 1)
        self.assertEqual(self.events().count("query"), 1)

    async def test_one_grant_lookup_per_page_and_no_grant_reuse_on_a_call(self):
        # The bit set is the issuer-authorized projection for just "a".
        reads = [self.read(name="a"), self.read(name="b")]
        self.current = lambda key: grant(key, tools=frozenset(["a", "b"]))
        app = self.build(*reads)
        self.assertEqual(await self.listing(app, mask="AQ"), ["a"])
        self.assertEqual(self.events(), ["resolve"])
        self.assertEqual(await self.listing(app, mask="Aw"), ["a", "b"])
        self.assertEqual(self.events(), ["resolve", "resolve"])
        self.current = lambda key: grant(key, tools=frozenset(["b"]))
        self.assertEqual(await self.listing(app, mask="Aw"), ["b"])
        _, body = await wire.request(app, wire.message(tool="a"))
        self.assertTrue(body["result"]["isError"])
        self.assertEqual(self.events(), ["resolve"] * 4)
        self.row = result(tool="b")
        _, body = await wire.request(app, wire.message(tool="b"))
        self.assertEqual(body["result"]["structuredContent"], {"title": "Visible record"})

    async def test_concurrent_identical_credentials_keep_request_local_context(self):
        # Each lookup returns a separate revision. Queue the reads until
        # every authorization has completed, then release them together.
        n = 32
        counter = iter(range(n))
        gate = asyncio.Event()
        observed = set()

        async def resolve(key):
            return grant(key, revision=f"r{next(counter)}")

        async def check(context, _):
            observed.add(context.revision)
            if len(observed) == n:
                gate.set()
            await gate.wait()
            return True

        async def query(context, args):
            rev = context.revision
            await asyncio.sleep(0)
            return result(revision=rev, value={"title": rev})

        app = self.build(self.read(authorize=check, query=query), resolve=resolve)
        msg = wire.message()
        token = wire.sign(msg)
        responses = await asyncio.wait_for(
            asyncio.gather(*(wire.request(app, msg, signed=token) for _ in range(n))), timeout=4
        )
        self.assertEqual({body["result"]["structuredContent"]["title"] for _, body in responses}, observed)
        self.assertEqual(len(observed), n)

    async def test_query_never_receives_mutations_made_by_the_record_check(self):
        class Nested(wire.Record):
            items: list[str]

        async def check(context, args):
            args.items.append("overreach")
            return True

        async def query(context, args):
            self.calls.append(("query", args.items))
            return result()

        app = self.build(self.read(arguments=Nested, authorize=check, query=query))
        await self.submit(True, app=app, args={"items": ["requested"]})
        self.assertEqual(self.calls[-1], ("query", ["requested"]))

    async def test_unbound_handler_and_incomplete_configuration_fail_closed(self):
        with self.assertRaises(PermissionError):
            await self.service.catalog.tools["get"].execute(None, wire.Args(record="visible"))
        for kwargs in ({"resolve": None}, {"redeem": None}):
            with self.assertRaises(TypeError):
                self.build(self.read(read_ticket="fixed-single-use"), **kwargs)
        for read in (self.read(query=None), self.read(authorize=None), {}):
            with self.assertRaises(TypeError):
                self.build(read)
        with self.assertRaises(ValueError):
            self.build(self.read(), self.read())
        self.assertEqual(self.events(), [])
