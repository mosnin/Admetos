import hashlib
from multiprocessing import get_context
import os
from pathlib import Path
import tempfile
import unittest

from receiver import audit, connect, install, reconcile, rotate
from review import review


def interrupted(path, ops, receipt):
    reconcile(path, "team", ops, receipt, 1, "first")
    os._exit(23)  # receiver committed, caller never persisted a reply


def replacement(path, ops, receipt, attempt):
    reconcile(path, "team", ops, receipt, 3, attempt)


class Recovery(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        content = b"first\fApproved source"
        cls.rev = hashlib.sha256(content).hexdigest()
        cls.receipt = review(content, cls.rev, "text", {"page": 2, "quote": "Approved source"})
        assert cls.receipt is not None

    def test_restart_and_competing_writers(self):
        ctx = get_context("spawn")
        for size in (3, 199, 200, 201, 400):
            with self.subTest(size=size), tempfile.TemporaryDirectory() as folder:
                db = Path(folder)/"receiver.sqlite"
                install(db, "team", self.rev)
                ops = [f"review/{i}" for i in range(size)]
                before = ops[:2] if size == 3 else ops[:size//2]
                worker = ctx.Process(target=interrupted, args=(db, before, self.receipt))
                worker.start()
                worker.join(15)
                self.assertEqual(worker.exitcode, 23)
                rotate(db, "team", self.rev, False)
                stale = reconcile(db, "team", ops, self.receipt, 1, "stale")
                self.assertEqual(list(stale.values()), ["done"]*len(before)+["held"]*(size-len(before)))
                self.assertTrue(audit(db, "team", before, self.rev, 2))
                self.assertEqual(rotate(db, "team", self.rev, True), 3)
                for org in ("team", "different"):
                    self.assertEqual(reconcile(db, org, [ops[-1]], self.receipt, 1, "old")[ops[-1]], "held")
                workers = [ctx.Process(target=replacement, args=(db, ops, self.receipt, str(i)))
                           for i in range(2)]
                for p in workers:
                    p.start()
                for p in workers:
                    p.join(15)
                    self.assertEqual(p.exitcode, 0)
                self.assertTrue(audit(db, "team", ops, self.rev, 2))
                self.assertTrue(audit(db, "different", [], self.rev, 2))

    def test_indeterminate_and_stale_revision(self):
        with tempfile.TemporaryDirectory() as folder:
            db = Path(folder)/"receiver.sqlite"
            install(db, "team", self.rev)
            reconcile(db, "team", ["A"], self.receipt, 1, "first")
            with connect(db, True) as c:
                c.execute("DELETE FROM charge")
            self.assertFalse(audit(db, "team", ["A"], self.rev, 2))
            rotate(db, "team", "new", True)
            self.assertEqual(reconcile(db, "team", ["A","B"], self.receipt, 2, "second"),
                             {"A":"indeterminate","B":"held"})
            with connect(db) as c:
                self.assertEqual(c.execute("SELECT COUNT(*) FROM charge").fetchone()[0], 0)
