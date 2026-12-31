"""Run the documented read against a real file shared across database connections."""

import sqlite3
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from uuid import uuid4

import test_product as wire

from admetos_mcp import READ_REDEMPTIONS_SQL, sqlite_read_redemptions


class LocalNotesTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        path = Path(__file__).resolve().parents[1] / "examples" / "local_notes.py"
        spec = spec_from_file_location("local_notes", path)
        self.example = module_from_spec(spec)
        spec.loader.exec_module(self.example)
        directory = self.enterContext(TemporaryDirectory())
        self.primary = Path(directory) / "Shared #1.sqlite"
        self.db = db = sqlite3.connect(self.primary)
        self.addCleanup(db.close)
        db.executescript(path.with_suffix(".sql").read_text(encoding="utf-8"))
        db.executescript(READ_REDEMPTIONS_SQL)
        for issuer_workspace, workspace, title in [
            ("org_example", "west", "Correct title"),
            ("org_other", "east", "Private title"),
        ]:
            db.execute(
                """INSERT INTO note_links VALUES (?, 'notes', ?, 'person', 'user_local',
                    'admetos-access-key', ?, 'local_person', ?, 'member', 2, 1, 'get_note', 1)""",
                (wire.ISSUER, issuer_workspace, workspace, "link-" + workspace),
            )
            db.execute("INSERT INTO notes VALUES (?, 'visible', ?)", (workspace, title))
            db.execute(
                "INSERT INTO note_acl VALUES (?, 'local_person', ?, 'visible')",
                (workspace, "link-" + workspace),
            )
        db.execute("INSERT INTO notes VALUES ('west', 'other', 'No assignment')")
        db.commit()
        self.redeem = sqlite_read_redemptions(self.primary)

    async def keys(self):
        return wire.JWKS

    async def check(self, expected, *, claim=None, repeats=1, record="visible", **claims):
        service = self.example.build(self.primary, self.keys, redeem=claim or self.redeem)
        meta = wire.ProductTest.fixed_call()[0]["params"]["_meta"]
        args = {"note_id": record}
        msg = wire.message(tool="get_note", args=args, meta=meta)
        nonce = str(uuid4())
        proof = {
            "v": 1,
            "app": wire.APP,
            "nonce": nonce,
            "digest": wire.digest(["admetos.fixed-read-input/v1", nonce, wire.APP, "get_note", args]),
        }
        ticket = wire.sign(
            msg,
            receipt="test-1",
            claims={"client_id": "admetos-access-key", "jti": uuid4().hex, **claims},
            permit={"fixedInput": proof, "singleUse": True},
        )
        for run in range(repeats):
            status, response = await wire.request(
                service, msg, signed=ticket, extra={"admetos-receipt-id": "test-1"}
            )
            self.assertEqual(status, 200)
            result = response["result"]
            if run == 0 and expected:
                self.assertEqual(result["structuredContent"], {"title": expected})
            else:
                self.assertTrue(result["isError"])
                self.assertNotIn("structuredContent", result)
                self.assertNotIn("title", str(result))
                self.assertNotIn("assignment", str(result))

    def spent(self):
        return self.db.execute("SELECT count(*) FROM admetos_mcp_read_redemptions").fetchone()[0]

    async def test_signed_reads_select_only_the_current_workspace_and_assigned_note(self):
        await self.check(None, record="other")
        await self.check(None, org={**wire.ORG, "membershipVersion": 3})
        await self.check(None, org={**wire.ORG, "id": "org_third"})
        await self.check(None, sub="other")
        self.assertEqual(self.spent(), 0)
        await self.check("Correct title", repeats=2)
        await self.check("Private title", org={**wire.ORG, "id": "org_other"})
        self.assertEqual(self.spent(), 2)
        with self.db:
            self.db.execute("UPDATE note_links SET active=0, revision=revision+1 WHERE workspace_id='west'")
        await self.check(None)
        self.assertEqual(self.spent(), 2)

    async def test_withdraw_and_reassign_during_redemption_requires_fresh_authorization(self):
        async def replace_assignment(ticket, expires):
            if not await self.redeem(ticket, expires):
                return False
            with self.db:
                self.db.execute("DELETE FROM note_acl WHERE workspace_id='west'")
                self.db.execute("INSERT INTO note_acl VALUES ('west','local_person','link-west','visible')")
            return True

        await self.check(None, claim=replace_assignment, repeats=2)
        self.assertEqual(self.spent(), 1)
        await self.check("Correct title")
        self.assertEqual(self.spent(), 2)

    async def test_exact_record_uses_one_indexed_check_then_one_projected_query(self):
        connect = sqlite3.connect
        reads = []

        def traced(*args, **kwargs):
            db = connect(*args, **kwargs)

            def trace(sql):
                if sql.lstrip().startswith("SELECT"):
                    reads.append(sql)

            db.set_trace_callback(trace)
            return db

        with patch.object(self.example.sqlite3, "connect", traced):
            await self.check(None, record="other")
            self.assertEqual(len(reads), 1)
            self.assertNotIn("n.title", reads[0])
            reads.clear()
            await self.check("Correct title")
        statements = [sql for sql in reads if "FROM note_links" in sql]
        self.assertEqual(len(statements), 2)
        self.assertNotIn("n.title", statements[0])
        self.assertIn("n.title", statements[1])
        for sql in statements:
            plans = self.db.execute("EXPLAIN QUERY PLAN " + sql).fetchall()
            self.assertEqual(len(plans), 3)
            self.assertTrue(all(row[-1].startswith("SEARCH ") for row in plans))

    async def test_publisher_rejects_ambiguous_links_and_silent_authority_changes(self):
        for sql in [
            "UPDATE note_links SET role='owner'",
            "UPDATE note_links SET subject='other', revision=revision+1",
            "UPDATE note_links SET revision=revision+2",
            "UPDATE note_acl SET note_id='other'",
            "INSERT INTO note_acl VALUES ('west','local_person','link-east','other')",
            "INSERT INTO note_links SELECT * FROM note_links",
            "DELETE FROM note_links",
        ]:
            with self.assertRaises(sqlite3.IntegrityError), self.db:
                self.db.execute(sql)
        await self.check("Correct title")
