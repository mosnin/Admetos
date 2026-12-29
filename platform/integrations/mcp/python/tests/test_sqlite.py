"""Real SQLite ledger tests. No bearer, product records or network."""

import asyncio
import json
import os
import sqlite3
import threading
import time
import unittest
from collections import Counter
from contextlib import closing
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

import admetos_mcp.redemptions as store
from admetos_mcp._codec import digest


def ticket(index):
    return digest(["synthetic", index])


class WriterTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.root = Path(self.enterContext(TemporaryDirectory()))
        self.path = self.create("shared")
        self.redeem = store.sqlite_read_redemptions(self.path)
        self.until = int(time.time()) + 60

    def create(self, name):
        path = self.root / (name + ".sqlite")
        with closing(sqlite3.connect(path)) as db:
            db.executescript(store.READ_REDEMPTIONS_SQL)
        return path

    def records(self, path=None):
        with closing(sqlite3.connect(path or self.path)) as db:
            return {r[0] for r in db.execute("SELECT ticket FROM admetos_mcp_read_redemptions")}

    async def batch(self, keys):
        clients = [store.sqlite_read_redemptions(self.path) for _ in keys]
        return await asyncio.gather(
            *(client(ticket(key), self.until) for client, key in zip(clients, keys, strict=True))
        )

    async def test_ordered_claims_and_backpressure_never_retry_in_the_background(self):
        counts = []
        original = store._write

        def measured(uri, tasks):
            counts.append(len(tasks))
            return original(uri, tasks)

        keys = [i % 129 for i in range(512)] + list(range(512, 530))
        with patch.object(store, "_write", measured):
            receipts = await self.batch(keys)
        self.assertEqual(receipts, [i < 129 for i in range(len(keys))])
        self.assertEqual(self.records(), {ticket(i) for i in range(129)})
        self.assertEqual(counts, [32] * 16)
        if os.environ.get("MCP_EVIDENCE") == "1":
            print(
                "\nMCP_PYTHON_WRITER "
                + json.dumps(
                    {
                        "burst": len(keys),
                        "commits": counts,
                        "codes": "".join(str(int(v)) for v in receipts),
                        "stored": len(self.records()),
                    }
                ),
                flush=True,
            )

    async def test_rollback_denies_exactly_the_failed_commit(self):
        with closing(sqlite3.connect(self.path)) as db:
            db.executescript(f"""
            CREATE TRIGGER fail BEFORE INSERT ON admetos_mcp_read_redemptions
            WHEN NEW.ticket='{ticket(30)}' BEGIN SELECT RAISE(ABORT, 'unavailable'); END;
            """)
        result = await self.batch(list(range(65)))
        self.assertEqual(result, [False] * 32 + [True] * 33)
        self.assertEqual(self.records(), {ticket(i) for i in range(32, 65)})

    async def test_commit_without_acknowledgement_is_never_retried(self):
        original = store._write
        requests = []

        def uncertain(uri, tasks):
            requests.append(len(tasks))
            original(uri, tasks)
            raise ConnectionError()

        with patch.object(store, "_write", uncertain):
            self.assertEqual(await self.batch(list(range(25))), [False] * 25)
        self.assertEqual(requests, [25])
        self.assertEqual(self.records(), {ticket(i) for i in range(25)})
        self.assertEqual(await self.batch(list(range(25))), [False] * 25)

    async def test_cancellation_before_and_after_dispatch_and_separate_files(self):
        other = self.create("other")
        loop = asyncio.get_running_loop()
        ready, release = asyncio.Event(), threading.Event()
        original = store._write

        def stall(uri, tasks):
            if "shared.sqlite" in uri:
                loop.call_soon_threadsafe(ready.set)
                if not release.wait(10):
                    raise TimeoutError()
            return original(uri, tasks)

        with patch.object(store, "_write", stall):
            started = asyncio.create_task(self.redeem(ticket(1), self.until))
            try:
                await asyncio.wait_for(ready.wait(), 5)
                queued = asyncio.create_task(self.redeem(ticket(2), self.until))
                survivor = asyncio.create_task(self.redeem(ticket(3), self.until))
                await asyncio.sleep(0)
                for call in (queued, started):
                    call.cancel()
                    with self.assertRaises(asyncio.CancelledError):
                        await call
                self.assertFalse(survivor.done())
                self.assertTrue(await store.sqlite_read_redemptions(other)(ticket(1), self.until))
                self.assertEqual(self.records(), set())
            finally:
                release.set()
            self.assertTrue(await survivor)
        self.assertEqual(self.records(), {ticket(1), ticket(3)})
        self.assertEqual(self.records(other), {ticket(1)})

    async def test_real_competition_across_event_loops(self):
        start = threading.Barrier(4)

        def isolated(index):
            start.wait(timeout=8)
            return asyncio.run(self.batch([0, 1 + index, 2 + index, 3 + index, 4 + index]))

        results = await asyncio.gather(*(asyncio.to_thread(isolated, i) for i in range(4)))
        delivered = Counter(
            key
            for i, answers in enumerate(results)
            for key, ok in zip([0, 1 + i, 2 + i, 3 + i, 4 + i], answers, strict=True)
            if ok
        )
        self.assertEqual(delivered, Counter(range(8)))
        self.assertEqual(self.records(), {ticket(i) for i in range(8)})

    async def test_expiry_before_dispatch_and_after_commit(self):
        # The database clock stays live. The application's clock can
        # pass the deadline before a worker starts or after it returns.
        time_left = self.until - 10
        with patch.object(store, "time") as local:
            local.time.side_effect = [time_left, self.until]
            self.assertFalse(await self.redeem(ticket(1), self.until))
            self.assertEqual(self.records(), set())
            local.time.side_effect = [time_left, time_left, self.until]
            self.assertFalse(await self.redeem(ticket(2), self.until))
            self.assertEqual(self.records(), {ticket(2)})
        self.assertFalse(await self.redeem(ticket(2), self.until))

    async def test_partial_reply_and_unavailable_executor_never_grant(self):
        with patch.object(store, "_write", return_value=[True]):
            self.assertEqual(await self.batch([1, 2]), [False, False])
        loop = asyncio.get_running_loop()
        with patch.object(loop, "run_in_executor", side_effect=RuntimeError()):
            self.assertEqual(await self.batch(list(range(75))), [False] * 75)
        self.assertEqual(self.records(), set())
        self.assertTrue(await self.redeem(ticket(1), self.until))
        self.assertEqual(self.records(), {ticket(1)})
