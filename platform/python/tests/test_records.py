import json
import sqlite3
import tempfile
import unittest
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path

from admetos_agent import (
    AdmetosError,
    Agent,
    Attempt,
    Expected,
    Hold,
    Journal,
    Source,
    canonical,
    compare,
    digest,
    expect,
    home,
)
from admetos_agent._wire import MAX_INTEGER, decode

AGENT = Agent("org_example1", "pine", "agt_12345678")
NOTE = "urn:admetos:demo:profile:3642"
NEIGHBOR = "urn:admetos:demo:profile:6899"
KEY = "op-012345"
SOURCE = Source("demo", "read", "2026-12-27T00:00:00.400Z")
HOLD = Hold("apr_" + "c" * 26, "2026-12-27T00:01:00Z")


def expected(
    subject: str = NOTE, agent: Agent = AGENT, operation: str = KEY, title: str = "é", version: int = 0
) -> Expected:
    return expect(
        agent,
        subject,
        "save",
        {"title": title, "version": version, "urn": subject},
        operation=operation,
        expected_version=version,
    )


def receipt(first: Expected) -> dict[str, object]:
    return first.wire() | {"receiptVersion": 1, "id": "id_session", "committedAt": "2026-12-27T00:00:00Z"}


class Wire(unittest.TestCase):
    def test_vectors(self) -> None:
        self.assertEqual(home(AGENT.org_id, NOTE), 2711759)
        self.assertEqual(home(AGENT.org_id, NEIGHBOR), 2711759)
        self.assertEqual(canonical({"\ue000": 0, "𐀀": 1}), '{"𐀀":1,"\ue000":0}')
        self.assertEqual(
            canonical([0.1, 0.000001, 1e-7, 1e21, -0.0, -2.5]), "[0.1,0.000001,1e-7,1e+21,0,-2.5]"
        )
        self.assertNotEqual(digest({"x": "e\u0301"}), digest({"x": "é"}))
        self.assertEqual(digest([1, 2]), digest([1.0, 2.0]))
        self.assertEqual(decode(b'{"x":"\\ud800\\udc00"}'), {"x": "𐀀"})

    def test_invalid(self) -> None:
        row: dict[str, object] = {}
        row["self"] = row
        for item in (row, 1 << 53, -(1 << 53), float("inf"), float("nan"), {1: 2}, (1,), "\ud800", object()):
            with self.assertRaises(AdmetosError):
                canonical(item)
        malformed: list[bytes | str] = [
            "-Infinity",
            "NaN",
            '"\\ud800"',
            '{"x":1,"\\u0078":2}',
            b"\xff",
            "1e900",
            b"\xef\xbb\xbfnull",
            "1 1",
            "9" * 5001,
            "[" * 80 + "]" * 80,
        ]
        for raw in malformed:
            with self.assertRaises(AdmetosError):
                decode(raw)
        for size in [4, 7, 64]:
            self.assertEqual(len(canonical("a" * (size - 2), limit=size)), size)
            with self.assertRaises(AdmetosError):
                canonical("é" * (size - 2), limit=size)
        for value in ("", "a\x01", "a\x7f", "a" * 129, "😀" * 65):
            with self.assertRaises(AdmetosError):
                home(value, NOTE)
        for urn in ("", NOTE + "\n", NOTE.replace("demo", "a" * 41), NOTE.replace("profile", "2")):
            with self.assertRaises(AdmetosError):
                home("org", urn)

    def test_exact_receipt(self) -> None:
        e = expected()
        r = receipt(e)
        self.assertEqual(Expected.parse(e.wire()), e)
        self.assertEqual(compare(e, r).kind, "match")
        self.assertEqual(compare(e, None).kind, "missing")
        altered: list[dict[str, object]] = [
            {"orgId": "x"},
            {"tool": "remove"},
            {"subject": NEIGHBOR},
            {"version": 2},
            {"principal": {"id": AGENT.agent_id, "kind": "person"}},
            {"argumentsHash": expected(title="other").arguments_hash},
            {"requestHash": expected(operation="other").request_hash},
        ]
        for changed in altered:
            self.assertEqual(compare(e, r | changed).kind, "mismatch")
        altered = [
            {"eventId": True},
            {"receiptVersion": True},
            {"version": True},
            {"extra": False},
            {"committedAt": "2025-02-29T00:00:00Z"},
            {"argumentsHash": "x"},
        ]
        for changed in altered:
            self.assertEqual(compare(e, r | changed).kind, "invalid")
        for version in (True, -1, MAX_INTEGER):
            with self.assertRaises(AdmetosError):
                expected(version=version)


class Log(unittest.TestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.path = Path(tmp.name) / "client ?#.db"
        self.db = Journal.create(self.path, AGENT)
        self.first = expected()

    def test_restart_and_conflict(self) -> None:
        self.assertIsNone(self.db.lookup(NOTE, KEY))
        self.assertEqual(self.db.claim(self.first, KEY, SOURCE).kind, "claimed")
        with self.assertRaises(AdmetosError):
            Journal.create(self.path, AGENT)
        other = Journal(self.path, AGENT)
        self.assertEqual(other.lookup(NOTE, KEY), Attempt(self.first, SOURCE))
        self.assertEqual(other.claim(self.first, KEY).kind, "observe")
        self.assertEqual(other.claim(expected(title="e\u0301"), KEY).kind, "conflict")
        self.assertEqual(other.claim(expected(version=1), KEY).kind, "conflict")
        with self.assertRaises(AdmetosError):
            other.claim(self.first, "other")
        other_key = expected(operation="other")
        self.assertEqual(other.claim(other_key, "other").kind, "claimed")
        self.assertEqual(self.db.claim(expected(subject=NEIGHBOR), KEY).kind, "claimed")

    def test_actor_scope(self) -> None:
        self.db.claim(self.first, KEY)
        for agent in (replace(AGENT, org_id="other"), replace(AGENT, agent_id="agt_87654321")):
            caller = Journal(self.path, agent)
            with self.assertRaises(AdmetosError):
                caller.claim(self.first, KEY)
            self.assertIsNone(caller.lookup(NOTE, KEY))
            self.assertEqual(caller.claim(expected(agent=agent), KEY).kind, "claimed")

    def test_held(self) -> None:
        first = self.db.claim(self.first, KEY, SOURCE).attempt
        assert first
        new = Source("demo", "read", "2026-12-27T00:00:00.401Z")
        updated = self.db._finish(first, KEY, new, HOLD)
        self.assertEqual(updated, Attempt(self.first, new, HOLD))
        self.assertEqual(self.db.claim(self.first, KEY).attempt, updated)
        with self.assertRaises(AdmetosError):
            self.db._finish(first, KEY, None, HOLD)
        with sqlite3.connect(self.path) as db:
            (raw,) = db.execute("SELECT v FROM admetos_sdk_v1").fetchone()
            row = json.loads(raw)
            self.assertEqual(row["proposalLabel"], SOURCE.wire())
            db.execute("UPDATE admetos_sdk_v1 SET v=?", (json.dumps(row | {"continuation": "claimed"}),))
        db.close()
        self.assertEqual(self.db.lookup(NOTE, KEY), replace(updated, continued=True))

    def test_legacy_and_malformed(self) -> None:
        self.db.claim(self.first, KEY)
        with sqlite3.connect(self.path) as db:
            legacy = {"attemptVersion": 1, "expected": self.first.wire(), "approval": HOLD.id}
            db.execute("UPDATE admetos_sdk_v1 SET v=?", (canonical(legacy),))
            db.commit()
            self.assertEqual(self.db.claim(self.first, KEY).attempt, Attempt(self.first, None))
            for row in [
                legacy | {"attemptVersion": 3},
                legacy | {"extra": True},
                legacy | {"expected": expected(operation="other").wire()},
                legacy | {"expected": expected(subject=NEIGHBOR).wire()},
                {},
            ]:
                db.execute("UPDATE admetos_sdk_v1 SET v=?", (canonical(row),))
                db.commit()
                with self.assertRaisesRegex(AdmetosError, "storage"):
                    self.db.claim(self.first, KEY)
        db.close()

    def test_unreadable_claim_does_not_free_the_key(self) -> None:
        self.db.claim(self.first, KEY)
        with sqlite3.connect(self.path) as db:
            (raw,) = db.execute("SELECT v FROM admetos_sdk_v1").fetchone()
            for damaged in (raw + "\x00other", raw.encode(), raw + " " * 65536):
                db.execute("UPDATE admetos_sdk_v1 SET v=?", (damaged,))
                db.commit()
                with self.assertRaisesRegex(AdmetosError, "storage"):
                    self.db.claim(self.first, KEY)
        db.close()

    def test_multiple_names_for_a_journal(self) -> None:
        self.db.claim(self.first, KEY)
        other = self.path.with_suffix(".link")
        other.hardlink_to(self.path)
        with self.assertRaisesRegex(AdmetosError, "storage"):
            Journal(other, AGENT)
        with self.assertRaisesRegex(AdmetosError, "storage"):
            self.db.claim(self.first, KEY)
        other.unlink()
        self.assertEqual(self.db.claim(self.first, KEY).kind, "observe")

    def test_race(self) -> None:
        def claim(i: int) -> str:
            return self.db.claim(self.first, KEY).kind

        with ThreadPoolExecutor(8) as pool:
            self.assertEqual(Counter(pool.map(claim, range(32))), {"claimed": 1, "observe": 31})

    def test_stuck_writer_cannot_create_a_claim(self) -> None:
        lock = sqlite3.connect(self.path)
        try:
            lock.execute("BEGIN IMMEDIATE")
            with self.assertRaisesRegex(AdmetosError, "storage_busy"):
                self.db.claim(self.first, KEY)
        finally:
            lock.close()
        self.assertIsNone(self.db.lookup(NOTE, KEY))

    def test_file_replacement_is_not_no_claim(self) -> None:
        self.db.claim(self.first, KEY)
        self.path.rename(self.path.with_suffix(".retired"))
        with self.assertRaisesRegex(AdmetosError, "storage"):
            self.db.claim(self.first, KEY)
        self.assertFalse(self.path.exists())
        Journal.create(self.path, AGENT)
        with self.assertRaisesRegex(AdmetosError, "storage"):
            self.db.claim(self.first, KEY)


if __name__ == "__main__":
    unittest.main()
