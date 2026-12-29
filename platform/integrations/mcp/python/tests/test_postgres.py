"""Admission boundary with an instrumented primary pool. Also run the live PostgreSQL suite."""

import asyncio
import json
import os
import unittest
from contextlib import asynccontextmanager
from hashlib import sha256
from itertools import product
from unittest.mock import patch

from admetos_mcp import postgres_read_redemptions
from admetos_mcp.postgres import _CLAIM

TICKET = "sha256:" + "8a" * 32


class PostgresTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.calls = []
        self.now = 1_900_000_000
        self.expires = self.now + 60
        self.tx = False
        self.after_fetch = False
        self.rows = [{"ticket": TICKET}]
        self.fail = None
        self.unknown = False
        self.delay = 0
        self.queue_delay = 0
        self.clock = self.enterContext(patch("admetos_mcp.postgres.time"))
        self.clock.time.side_effect = lambda: self.now
        self.redeem = postgres_read_redemptions(self)

    @asynccontextmanager
    async def acquire(self):
        self.calls.append("open")
        self.now += self.queue_delay
        try:
            yield self
        finally:
            self.calls.append("release")
            self.now += self.delay
            if self.fail == "release":
                raise ConnectionError()

    def is_in_transaction(self):
        return self.tx

    async def fetch(self, statement, ticket, expires):
        self.calls.append((statement, ticket, expires))
        self.tx = self.after_fetch
        if self.fail == "unknown" or self.unknown:
            raise ConnectionError()
        if self.fail == "cancel":
            raise asyncio.CancelledError()
        return self.rows

    async def test_claim_binds_statement_and_confirms_idle_connection_before_return(self):
        with self.assertRaises(TypeError):
            postgres_read_redemptions(object())
        self.assertTrue(await self.redeem(TICKET, self.expires))
        self.assertEqual(self.calls, ["open", (_CLAIM, TICKET, self.expires), "release"])
        self.calls.clear()
        self.delay = 61
        self.assertFalse(await self.redeem(TICKET, self.expires))
        self.assertEqual(len(self.calls), 3)

    async def test_no_connection_for_unusable_ticket_or_expiry(self):
        for bad in [1, None, [], "", TICKET.upper(), TICKET + "\n", TICKET + "b", TICKET[1:]]:
            self.assertFalse(await self.redeem(bad, self.expires))
        for bad in [1, None, [], str(self.expires), float(self.expires), True, self.now, self.now + 66]:
            self.assertFalse(await self.redeem(TICKET, bad))
        self.assertEqual(self.calls, [])

    async def test_no_outer_transaction_or_ambiguous_acknowledgement(self):
        for self.tx in (True, 0, None):
            self.calls.clear()
            self.assertFalse(await self.redeem(TICKET, self.expires))
            self.assertEqual(self.calls, ["open", "release"])
        self.tx = False
        for rows in [[], self.rows * 2, [{}], [{"ticket": TICKET, "actor": 1}], [{"ticket": "other"}]]:
            self.rows = rows
            self.assertFalse(await self.redeem(TICKET, self.expires))
        self.rows = [{"ticket": TICKET}]
        self.after_fetch = True
        self.assertFalse(await self.redeem(TICKET, self.expires))

    async def test_no_retry_after_ambiguous_failure_or_cancellation(self):
        for self.fail in ("unknown", "release", "cancel"):
            self.calls.clear()
            with self.assertRaises(asyncio.CancelledError if self.fail == "cancel" else ConnectionError):
                await self.redeem(TICKET, self.expires)
            self.assertEqual(self.calls, ["open", (_CLAIM, TICKET, self.expires), "release"])

    async def test_deadlines_and_connection_state_at_each_boundary(self):
        # Simulate clock steps in either direction while waiting for a
        # connection or returning it. Include both closed interval ends.
        remaining = (0, 1, 65, 66)
        good = [{"ticket": TICKET}]
        replies = [good, [], good * 2, [{"ticket": "other"}], [{"ticket": TICKET, "extra": 1}], None]
        flags = (False, True)
        codes = []
        for before, acquired, tx, reply, after, release, final in product(
            remaining, remaining, flags, replies, flags, flags, remaining
        ):
            self.calls.clear()
            self.now = self.expires - before
            self.queue_delay, self.delay = before - acquired, acquired - final
            self.tx, self.after_fetch = tx, after
            self.rows = reply
            self.fail = "release" if release else None
            self.unknown = reply is None
            try:
                result = await self.redeem(TICKET, self.expires)
            except ConnectionError:
                result = False
            start = 1 <= before <= 65
            claim = start and 1 <= acquired <= 65 and not tx
            permit = claim and reply == good and not after and not release and 1 <= final <= 65
            self.assertIs(result, permit)
            self.assertEqual(len(self.calls), 2 * int(start) + int(claim))
            codes.append("1" if result else {0: "-", 2: "q", 3: "0"}[len(self.calls)])
        if os.environ.get("MCP_EVIDENCE") == "1":
            digest = sha256("".join(codes).encode()).hexdigest()
            print(
                "\nMCP_PYTHON_DEADLINES "
                + json.dumps(
                    {
                        "cases": len(codes),
                        "allowed": codes.count("1"),
                        "statements": len(codes) - codes.count("-") - codes.count("q"),
                        "digest": "sha256:" + digest,
                    }
                ),
                flush=True,
            )
