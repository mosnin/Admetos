"""Disposable receiver for ENG01. Never connect this fixture to real billing."""
from contextlib import closing, contextmanager
from pathlib import Path
import sqlite3

SCHEMA = """
CREATE TABLE grant_state(
  org TEXT PRIMARY KEY, revision TEXT NOT NULL, generation INTEGER NOT NULL,
  active INTEGER NOT NULL CHECK(active IN (0,1))
);
CREATE TABLE effect(
  org TEXT NOT NULL, operation TEXT NOT NULL, revision TEXT NOT NULL,
  attempt TEXT NOT NULL, generation INTEGER NOT NULL, page INTEGER NOT NULL,
  PRIMARY KEY(org,operation)
);
CREATE TABLE charge(
  org TEXT NOT NULL, operation TEXT NOT NULL, units INTEGER NOT NULL CHECK(units=1),
  PRIMARY KEY(org,operation), FOREIGN KEY(org,operation) REFERENCES effect(org,operation)
);
"""


def install(path: Path, org: str, revision: str) -> None:
    with path.open("xb"):
        pass
    path.chmod(0o600)
    with closing(sqlite3.connect(path)) as db, db:
        db.executescript(SCHEMA)
        db.execute("INSERT INTO grant_state VALUES(?,?,1,1)", (org, revision))


@contextmanager
def connect(path: Path, write=False):
    mode = "rw" if write else "ro"
    with closing(sqlite3.connect(path.resolve().as_uri() + "?mode=" + mode,
                                 uri=True, timeout=10)) as db, db:
        db.execute("PRAGMA foreign_keys = ON")
        db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield db


def rotate(path, org, revision, active):
    with connect(path, True) as db:
        row = db.execute("""UPDATE grant_state SET revision=?, active=?, generation=generation+1
                            WHERE org=? RETURNING generation""", (revision, active, org)).fetchone()
        if not row:
            raise LookupError("unknown organization")
        return row[0]


def observe(db, org, op, revision, page):
    row = db.execute("""SELECT e.revision,e.page,c.units FROM effect e
                       LEFT JOIN charge c USING(org,operation)
                       WHERE e.org=? AND e.operation=?""", (org,op)).fetchone()
    if row is None:
        return "absent"
    return "done" if row == (revision, page, 1) else "indeterminate"


def reconcile(path, org, operations, receipt, generation, attempt):
    """Retry only after this receiver checks absence under the write lock."""
    results = {}
    with connect(path, True) as db:
        current = db.execute("SELECT revision,generation,active FROM grant_state WHERE org=?",
                             (org,)).fetchone()
        for op in operations:
            state = observe(db, org, op, receipt.revision, receipt.page)
            if state == "absent":
                if current != (receipt.revision, generation, 1):
                    state = "held"
                else:
                    db.execute("INSERT INTO effect VALUES(?,?,?,?,?,?)",
                               (org, op, receipt.revision, attempt, generation, receipt.page))
                    db.execute("INSERT INTO charge VALUES(?,?,1)", (org, op))
                    state = "committed"
            results[op] = state
    return results


def audit(path, org, operations, revision, page):
    """Independent read connection, no access to worker results or trace counts."""
    with connect(path) as db:
        expected = set(operations)
        effects = set(db.execute("SELECT operation,revision,page FROM effect WHERE org=?", (org,)))
        charges = set(db.execute("SELECT operation,units FROM charge WHERE org=?", (org,)))
        return (effects == {(op, revision, page) for op in expected}
                and charges == {(op, 1) for op in expected})
