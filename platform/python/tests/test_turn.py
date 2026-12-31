import asyncio
import json
import tempfile
import threading
import unittest
from dataclasses import replace
from pathlib import Path
from typing import Any
from unittest.mock import AsyncMock, patch

from service import Service, claims, message, pending
from test_records import AGENT, HOLD, KEY, NOTE, SOURCE

from admetos_agent import (
    AdmetosError,
    AgentTurn,
    Claim,
    Expected,
    Gateway,
    Journal,
    Request,
    Response,
    Review,
    Source,
    VerifiedToken,
    digest,
)
from admetos_agent._schema import META
from admetos_agent.gateway import ORIGIN

INPUT = {"urn": NOTE, "text": "safe note"}


class Turns(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.path = Path(directory.name) / "one.db"
        self.log = Journal.create(self.path, AGENT)
        self.service = Service()
        self.reviews: list[Review] = []

    def approve(self, item: Review) -> bool:
        self.reviews.append(item)
        return item.agent == AGENT and item.app == "demo" and item.target == NOTE

    def turn(
        self,
        gateway: Gateway | None = None,
        *,
        maximum: int = 2,
        duration: int = 5000,
        source: Source | None = None,
    ) -> AgentTurn:
        return AgentTurn(
            self.service.app,
            gateway or self.service.gateway(),
            Journal(self.path, AGENT),
            permit=self.approve,
            max_calls=maximum,
            duration_ms=duration,
            untrusted=source,
        )

    async def test_read_and_write(self) -> None:
        async with self.turn(maximum=4) as owner:
            self.assertEqual(self.service.docs, ["demo_get", "demo_receipt", "demo_save"])
            read = await owner.read("get", {"urn": NOTE})
            self.assertEqual(
                (read.kind, read.value, read.untrusted), ("result", {"version": 1, "text": "read me"}, SOURCE)
            )
            self.assertEqual(owner.remaining, 3)
            save = await owner.submit("save", INPUT, operation=KEY, expected_version=1)
            self.assertEqual(save.kind, "result")
            self.assertTrue(save.evidence and save.evidence.receipt)
            self.assertEqual(owner.remaining, 0)
            with self.assertRaisesRegex(AdmetosError, "closed"):
                await owner.read("get", {"urn": NOTE})
        self.assertEqual(self.service.tokens, self.service.verifications)
        self.assertEqual(self.service.posts, self.service.verifications)
        self.assertEqual(self.service.posts, 7)
        decision = self.reviews[-1]
        self.assertEqual((decision.operation, decision.untrusted, decision.effect), (KEY, SOURCE, "write"))
        self.assertEqual(decision.input, INPUT | {"version": 1, "key": KEY})
        self.assertEqual(self.service.log[-1]["_meta"][META["input"]], SOURCE.wire())
        self.assertEqual(
            digest(decision.input), decision.expected.arguments_hash if decision.expected else ""
        )
        self.assertNotIn(KEY, repr(save))
        self.assertNotIn("safe note", repr(decision))

    async def test_lost_success(self) -> None:
        original = self.service.execute

        async def drop(msg: dict[str, Any]) -> Response:
            await original(msg)
            raise OSError("private host error")

        with patch.object(self.service, "execute", drop):
            async with self.turn() as turn:
                result = await turn.submit("save", INPUT, operation=KEY, expected_version=1)
        self.assertEqual(result.kind, "indeterminate")
        async with self.turn() as turn:
            old = await turn.submit("save", INPUT, operation=KEY, expected_version=1)
        self.assertEqual(old.kind, "observe")
        async with self.turn() as turn:
            different = await turn.submit(
                "save", INPUT | {"text": "changed"}, operation=KEY, expected_version=1
            )
        self.assertEqual(different.kind, "conflict")
        async with self.turn() as turn:
            seen = await turn.reconcile("receipt", subject=NOTE, operation=KEY, key_argument="key")
        self.assertEqual(seen.evidence.kind if seen.evidence else None, "match")
        self.assertEqual([t["name"] for t in self.service.log], ["demo_save", "demo_receipt"])

    async def test_wrong_receipt_and_missing(self) -> None:
        original = self.service.execute

        async def changed(msg: dict[str, Any]) -> Response:
            await original(msg)
            self.service.saves[KEY]["version"] = 3
            return message(msg, {"content": [], "structuredContent": self.service.saves[KEY]})

        with patch.object(self.service, "execute", changed):
            async with self.turn(source=SOURCE) as turn:
                result = await turn.submit("save", INPUT, operation=KEY, expected_version=1)
                self.assertEqual(result.kind, "discrepancy")
        for decision in ("mismatch", "missing"):
            async with self.turn() as turn:
                reply = await turn.reconcile("receipt", subject=NOTE, operation=KEY, key_argument="key")
                self.assertEqual(reply.evidence.kind if reply.evidence else None, decision)
                self.assertEqual(self.reviews[-1].untrusted, SOURCE)
            self.service.saves.clear()
        async with self.turn() as turn:
            with self.assertRaisesRegex(AdmetosError, "conflict"):
                await turn.reconcile("receipt", subject=NOTE, operation="new", key_argument="key")
        self.assertEqual(len(self.service.log), 3)

    async def test_held(self) -> None:
        async def hold(msg: dict[str, Any]) -> Response:
            return message(msg, pending(msg["params"]))

        with patch.object(self.service, "execute", hold):
            async with self.turn(source=SOURCE) as turn:
                result = await turn.submit("save", INPUT, operation=KEY, expected_version=1)
        self.assertEqual(result.kind, "pending_approval")
        stored = self.log.lookup(NOTE, KEY)
        self.assertTrue(stored and stored.hold == HOLD and stored.untrusted == SOURCE)
        async with self.turn() as turn:
            saved = await turn.submit("save", INPUT, operation=KEY, expected_version=1)
            self.assertEqual(saved.attempt, stored)
            self.assertEqual(saved.kind, "observe")
        self.assertEqual(len(self.service.log), 1)

    async def test_mutated_pending(self) -> None:
        faults = ["name", "hash", "obligation", "two", "both", "error", "missing", "handle"]
        for change in faults:

            def broken(fault: str) -> Any:
                async def hold(msg: dict[str, Any]) -> Response:
                    result = pending(msg["params"])
                    meta = result["_meta"]
                    data = meta[META["error"]]
                    if fault == "name":
                        data["tool"] = "demo_other"
                    elif fault == "hash":
                        data["argumentsHash"] = digest({})
                    elif fault == "obligation":
                        data["obligations"][0]["argumentsHash"] = digest({})
                    elif fault == "two":
                        result["structuredContent"] = data
                    elif fault == "both":
                        meta[META["uncertain"]] = True
                    elif fault == "error":
                        result["isError"] = False
                    elif fault == "missing":
                        del data["obligations"]
                    else:
                        data["approval"]["id"] = "../not-an-approval"
                    return message(msg, result)

                return hold

            with patch.object(self.service, "execute", broken(change)):
                async with self.turn() as turn:
                    result = await turn.submit("save", INPUT, operation=change, expected_version=1)
                self.assertEqual(result.kind, "indeterminate", change)
                self.assertTrue(result.attempt and result.attempt.hold is None)

    async def test_supplied_private_fields_and_invalid_target(self) -> None:
        changes: list[dict[str, object]] = [
            {"version": 1},
            {"key": KEY},
            {"urn": "urn:admetos:notdemo:profile:1"},
            {"extra": True},
            {"text": "x" * 33},
        ]
        for change in changes:
            async with self.turn() as turn:
                with self.assertRaisesRegex(AdmetosError, "invalid_argument"):
                    await turn.submit("save", INPUT | change, operation=KEY, expected_version=1)
                self.assertTrue(turn.closed)
        async with self.turn() as turn:
            with self.assertRaisesRegex(AdmetosError, "forbidden"):
                await turn.submit("get", INPUT, operation=KEY, expected_version=1)
        self.assertIsNone(self.log.lookup(NOTE, KEY))
        self.assertFalse(self.service.log)
        self.assertFalse(self.reviews)

    async def test_explicit_review(self) -> None:
        def raise_untrusted(_: Review) -> bool:
            raise ValueError("private host error")

        reviews: list[Any] = [raise_untrusted, lambda _: False, lambda _: 1]
        for review in reviews:
            async with AgentTurn(
                self.service.app,
                self.service.gateway(),
                self.log,
                permit=review,
                max_calls=1,
                duration_ms=5000,
            ) as turn:
                with self.assertRaisesRegex(AdmetosError, "forbidden") as failure:
                    await turn.submit("save", INPUT, operation=KEY, expected_version=1)
                self.assertNotIn("private", str(failure.exception))
                self.assertIsNone(failure.exception.__context__)
        self.assertFalse(self.service.log)
        self.assertIsNone(self.log.lookup(NOTE, KEY))

    async def test_snapshot(self) -> None:
        data = INPUT.copy()

        def mutate(item: Review) -> bool:
            item.input.clear()
            data.clear()
            return True

        async with AgentTurn(
            self.service.app, self.service.gateway(), self.log, permit=mutate, max_calls=1, duration_ms=5000
        ) as turn:
            reply = await turn.submit("save", data, operation=KEY, expected_version=1)
        self.assertEqual(reply.kind, "result")
        self.assertEqual(self.service.log[-1]["arguments"]["text"], INPUT["text"])

    async def test_overlap_and_budget(self) -> None:
        waiting, release = asyncio.Event(), asyncio.Event()
        original = self.service.execute

        async def slow(msg: dict[str, Any]) -> Response:
            waiting.set()
            await release.wait()
            return await original(msg)

        with patch.object(self.service, "execute", slow):
            async with self.turn(maximum=1) as turn:
                read = asyncio.create_task(turn.read("get", {"urn": NOTE}))
                await asyncio.wait_for(waiting.wait(), 1)
                with self.assertRaisesRegex(AdmetosError, "conflict"):
                    await turn.submit("save", INPUT, operation=KEY, expected_version=1)
                release.set()
                await read
                self.assertTrue(turn.closed)
        self.assertFalse(self.service.saves)
        self.assertEqual(len(self.reviews), 1)
        with self.assertRaisesRegex(AdmetosError, "closed"):
            async with turn:
                self.fail("reopened")

    async def test_close_during_reservation(self) -> None:
        loop = asyncio.get_running_loop()
        arrived = asyncio.Event()
        release = threading.Event()
        reserve = Journal.claim

        def paused(journal: Journal, intent: Expected, key: str, label: Source | None) -> Claim:
            loop.call_soon_threadsafe(arrived.set)
            if not release.wait(5):
                raise TimeoutError
            return reserve(journal, intent, key, label)

        with patch.object(Journal, "claim", paused):
            async with self.turn() as turn:
                task = asyncio.create_task(turn.submit("save", INPUT, operation=KEY, expected_version=1))
                try:
                    await asyncio.wait_for(arrived.wait(), 2)
                    turn.close()
                finally:
                    release.set()
                with self.assertRaisesRegex(AdmetosError, "closed"):
                    await task
                self.assertTrue(turn.closed)
        # A completed reservation can outlive the turn. No second host
        # can treat the lack of an outbound request as permission to submit.
        self.assertIsNotNone(self.log.lookup(NOTE, KEY))
        async with self.turn() as second:
            result = await second.submit("save", INPUT, operation=KEY, expected_version=1)
            self.assertEqual(result.kind, "observe")
        self.assertFalse(self.service.log)
        self.assertFalse(self.service.saves)

    async def test_close_during_credentials(self) -> None:
        ready = asyncio.Event()
        resume = asyncio.Event()
        provider = self.service.token

        async def paused() -> str:
            if self.reviews:
                ready.set()
                await resume.wait()
            return await provider()

        async with self.turn(replace(self.service.gateway(), token=paused)) as turn:
            task = asyncio.create_task(turn.submit("save", INPUT, operation=KEY, expected_version=1))
            await asyncio.wait_for(ready.wait(), 2)
            turn.close()
            resume.set()
            with self.assertRaisesRegex(AdmetosError, "closed"):
                await task
        self.assertFalse(self.service.log)
        self.assertIsNotNone(self.log.lookup(NOTE, KEY))

    async def test_async_authorizer_does_not_grant(self) -> None:
        class AsyncPolicy:
            async def __call__(self, review: Review) -> bool:
                return True

        forbidden: Any = AsyncPolicy()
        with self.assertRaisesRegex(AdmetosError, "invalid_argument"):
            AgentTurn(
                self.service.app,
                self.service.gateway(),
                self.log,
                permit=forbidden,
                max_calls=1,
                duration_ms=1000,
            )

        def mistaken(review: Review) -> Any:
            return forbidden(review)

        async with AgentTurn(
            self.service.app, self.service.gateway(), self.log, permit=mistaken, max_calls=1, duration_ms=1000
        ) as turn:
            with self.assertRaisesRegex(AdmetosError, "forbidden"):
                await turn.read("get", {"urn": NOTE})
        self.assertFalse(self.service.log)

    async def test_cancel_while_waiting_for_write(self) -> None:
        waiting, release = asyncio.Event(), asyncio.Event()

        async def slow(msg: dict[str, Any]) -> Response:
            waiting.set()
            await release.wait()
            raise ValueError

        with patch.object(self.service, "execute", slow):
            async with self.turn() as turn:
                task = asyncio.create_task(turn.submit("save", INPUT, operation=KEY, expected_version=1))
                await asyncio.wait_for(waiting.wait(), 2)
                task.cancel()
                with self.assertRaises(asyncio.CancelledError):
                    await task
                self.assertTrue(turn.closed)
        self.assertIsNotNone(self.log.lookup(NOTE, KEY))

    async def test_credential_replacement(self) -> None:
        original = self.service.verify

        async def verify(token: str) -> VerifiedToken:
            old = await original(token)
            if self.service.log:
                return VerifiedToken("at+jwt", claims() | {"sub": "agent:agt_different"})
            return old

        async with self.turn(replace(self.service.gateway(), verify=verify)) as turn:
            await turn.read("get", {"urn": NOTE})
            with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
                await turn.submit("save", INPUT, operation=KEY, expected_version=1)
        self.assertEqual(len(self.service.log), 1)
        self.assertIsNotNone(self.log.lookup(NOTE, KEY))

    async def test_scope_on_each_dispatch(self) -> None:
        value = claims()

        async def verify(token: str) -> VerifiedToken:
            return VerifiedToken("at+jwt", value)

        async with self.turn(replace(self.service.gateway(), verify=verify)) as turn:
            value["scope"] = "context:read"
            await turn.read("get", {"urn": NOTE})
            before = self.service.posts
            with self.assertRaisesRegex(AdmetosError, "forbidden"):
                await turn.submit("save", INPUT, operation=KEY, expected_version=1)
            self.assertEqual(self.service.posts, before)
        self.assertEqual(len(self.service.log), 1)
        self.assertIsNotNone(self.log.lookup(NOTE, KEY))

        # The previous turn acquired one credential without sending it.
        # This double expects a new sequence for the independent turn.
        other = Service()
        value["scope"] = "context:write"
        async with self.turn(replace(other.gateway(), verify=verify)) as turn:
            before = other.posts
            with self.assertRaisesRegex(AdmetosError, "forbidden"):
                await turn.read("get", {"urn": NOTE})
            self.assertEqual(other.posts, before)

    async def test_verification_policy(self) -> None:
        raw = claims()
        org = raw["org"]
        cases: list[dict[str, object]] = [
            {"exp": True},
            {"iat": raw["exp"]},
            {"exp": raw["iat"] - 5},
            {"iat": raw["iat"] + 100},
            {"exp": raw["iat"] + 301},
            {"act": None},
            {"sid": None},
            {"client_id": ""},
            {"app": "other"},
            {"org": org | {"id": "other"}},
            {"org": org | {"slug": "other"}},
            {"org": org | {"role": "admin"}},
            {"org": org | {"teams": []}},
            {"org": org | {"installation": {"id": "install", "generation": 3}}},
            {"scope": ""},
            {"scope": "org:admin"},
            {"scope": "unknown"},
            {"scope": "context:read  context:write"},
            {"iss": "https://example.invalid"},
            {"sub": "usr_someone"},
            {"agent": {"id": "agt_87654321", "name": "other"}},
            {"aud": [raw["aud"], "other"]},
            {"aud": "urn:admetos:app:demo"},
        ]
        for change in cases:
            bad = AsyncMock(return_value=VerifiedToken("at+jwt", raw | change))
            with self.assertRaisesRegex(AdmetosError, "unauthenticated"):
                async with self.turn(replace(self.service.gateway(), verify=bad)):
                    self.fail(str(change))
        self.assertEqual(self.service.posts, 0)

    async def test_deadline_and_bad_verifier(self) -> None:
        async def slow() -> str:
            await asyncio.Event().wait()
            return "unreachable"

        with self.assertRaisesRegex(AdmetosError, "deadline_exceeded"):
            async with self.turn(replace(self.service.gateway(), token=slow), duration=15):
                self.fail("deadline")
        with self.assertRaisesRegex(AdmetosError, "unauthenticated") as error:
            async with self.turn(
                replace(self.service.gateway(), verify=AsyncMock(side_effect=ValueError("private")))
            ):
                self.fail("broken provider")
        self.assertIsNone(error.exception.__context__)
        self.assertEqual(self.service.posts, 0)

    async def test_catalog_drift(self) -> None:
        original = self.service.post

        async def mismatch(req: Request) -> Response:
            response = await original(req)
            if self.service.docs:
                msg = json.loads(response.body)
                msg["result"]["structuredContent"]["_meta"]["extra"] = True
                return replace(response, body=json.dumps(msg).encode())
            return response

        with self.assertRaisesRegex(AdmetosError, "conflict"):
            async with self.turn(replace(self.service.gateway(), post=mismatch)):
                self.fail("drift")
        self.assertFalse(self.service.log)
        self.assertFalse(self.reviews)

    async def test_no_delegated_destinations(self) -> None:
        for origin in (
            ORIGIN + "/evil",
            "https://me@elsewhere.test",
            "http://example.com",
            "https://example.com:99999",
            "https://.example",
            "https://host?query",
        ):
            with self.assertRaises(AdmetosError):
                replace(self.service.gateway(), origin=origin)
