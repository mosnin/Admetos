"""Compare the complete-view trigger with independent owner decisions.

Uses only SQLite and the repository's actual Events migrations. The input
is post-validation log data. Tests of the complete request path live with
the worker. No service, organizational data or credentials are used here.
"""
from collections import Counter
from itertools import permutations, product
import json
from pathlib import Path
import sqlite3
import sys

ROOT = Path(__file__).resolve().parent.parent
SQL = ROOT / "apps/events/migrations"
RESULTS = ROOT / "docs/sdk/v1/evidence/record-views.json"
ROOT_URN = "urn:admetos:notes:note:17"
LEFT = "urn:admetos:sales:lead:17"
RIGHT = "urn:admetos:sales:lead:21"
KIND = "https://admetos.org/schemas/record-view.v1.schema.json"
INSERT = """
INSERT INTO events (orgid,id,type,source,publisher_org,publisher_app,envelope,
                    received_at,subject,subject_seq,hop_count,idempotency_key,suspected_cause,view_time)
VALUES ('org_example',?,?,'adm://notes','org_example','notes',
        json_set(?, '$.subjectseq', ?),8000,?,?,0,?,NULL,?) ON CONFLICT DO NOTHING"""
ROW = """SELECT urn,app,card,deleted,audience,event_time,event_id,view_revision FROM objects
         WHERE orgid='org_example' AND urn=?"""
EDGES = """SELECT rel,to_urn,to_is,to_title,event_time,event_id FROM links
           WHERE orgid='org_example' AND from_urn=? ORDER BY rel,to_urn"""


def check(ok, what):
    if not ok:
        raise AssertionError(what)


def database():
    db = sqlite3.connect(":memory:")
    paths = sorted(SQL.glob("*.sql"))
    check(paths[-1].name >= "0014_record_views.sql", "missing view migration")
    for path in paths:
        if path.name.startswith("0014_"):
            # Prior events and cards, including one with this subject.
            db.execute("INSERT INTO objects(orgid,urn,app,deleted,event_time,event_id,updated_at) "
                       "VALUES ('org_example',?,'notes',1,99999,'legacy00',5)", (ROOT_URN,))
            db.execute("INSERT INTO objects(orgid,urn,app,deleted,event_time,event_id,updated_at) "
                       "VALUES ('org_another',?,'notes',1,1,'legacy01',5)", (ROOT_URN,))
            for frm, to in ((ROOT_URN, RIGHT), (LEFT, ROOT_URN)):
                db.execute("INSERT INTO links(orgid,from_urn,rel,to_urn,event_id,event_time) "
                           "VALUES ('org_example',?, 'from',?,'legacy02',9)", (frm, to))
        db.executescript(path.read_text())
    return db


def statement(revision, moment, mask):
    # 0 deletes. 1..4 belong to the workspace. 5..8 use an explicit audience.
    who = None if 1 <= mask <= 4 else {"principals": ["usr_sample01"] if mask else [], "teams": []}
    visible = "deleted" if not mask else "restricted" if who else "workspace"
    name = "record-0" + str(revision)
    links = [dict(rel="about", urn=u, is_kind="person", title="Lead " + u[-2:])
             for i, u in enumerate((LEFT, RIGHT)) if mask and (mask - 1) & (1 << i)]
    for link in links:
        link["is"] = link.pop("is_kind")
    # Restart local numbering on the last decision.
    body = dict(viewVersion=1, visibility=visible, revision=revision,
                version=1 if revision == 3 else revision, links=links)
    if mask:
        body["object"] = {"is": "document", "title": "Budget " + str(revision)}
    if who:
        body["audience"] = who
    verb = "changed" if mask else "deleted"
    key = "sdk." + name
    envelope = dict(specversion="1.0", datacontenttype="application/json", dataschema=KIND,
                    id=name, type="com.admetos.notes.note." + verb, source="adm://notes",
                    time="1970-01-01T00:00:0" + str(moment) + ".000Z", idempotencykey=key,
                    orgid="org_example", actortype="system", actorid="notes", subject=ROOT_URN, data=body)
    return (name, envelope["type"], json.dumps(envelope), key, 1000 * moment), body


def verify(db, expected):
    item, body = expected
    key, _, _, _, updated = item
    urn, app, card, deleted, audience, time, event, revision = db.execute(ROW, (ROOT_URN,)).fetchone()
    check((urn, app, time, event, revision) == (ROOT_URN, "notes", updated, key, body["revision"]), "head")
    check(deleted == int("object" not in body), "tombstone")
    check((json.loads(card) if card else None) == body.get("object"), "card")
    check((json.loads(audience) if audience else None) == body.get("audience"), "audience")
    edges = [(rel["rel"], rel["urn"], rel["is"], rel["title"], updated, key) for rel in body["links"]]
    check(db.execute(EDGES, (ROOT_URN,)).fetchall() == edges, "edges")


def run():
    db = database()
    source = {(r, t, m): statement(r, t, m) for r, t, m in product(range(1, 4), (1, 2), range(9))}
    counts = Counter()
    for inputs in product(product((1, 2), range(9)), repeat=3):
        decisions = [source[(i + 1,) + pair] for i, pair in enumerate(inputs)]
        for arrival in permutations(range(3)):
            db.execute("SAVEPOINT test")
            top = -1
            for seq, i in enumerate(arrival, start=1):
                name, kind, text, key, time = decisions[i][0]
                params = (name, kind, text, seq, ROOT_URN, seq, key, time)
                check(db.execute(INSERT, params).rowcount == 1, "unaccepted event")
                top = max(top, i)
                verify(db, decisions[top])
                counts["prefixes"] += 1
                writes = db.total_changes
                check(db.execute(INSERT, params).rowcount == 0 and db.total_changes == writes,
                      "repeat changed graph")
                counts["repeats"] += 1
            check(db.execute(EDGES, (LEFT,)).fetchall() == [("from", ROOT_URN, None, None, 9, "legacy02")],
                  "incoming link")
            check(db.execute("SELECT event_id,view_revision FROM objects WHERE orgid='org_another'").fetchone()
                  == ("legacy01", None), "different workspace")
            db.execute("ROLLBACK TO test")
            db.execute("RELEASE test")
            check(db.execute(ROW, (ROOT_URN,)).fetchone()[-2:] == ("legacy00", None)
                  and len(db.execute(EDGES, (ROOT_URN,)).fetchall()) == 1, "rollback")
            counts["orders"] += 1
    check(db.execute("PRAGMA integrity_check").fetchone() == ("ok",), "database")
    db.close()
    check(counts == dict(orders=34992, prefixes=104976, repeats=104976), "enumeration")
    return dict(viewVersion=1, synthetic=True, inputs=dict(decisions=3, clockValues=2,
                audiences=2, liveRelationshipSets=4, tombstones=1), verified=dict(counts))


if __name__ == "__main__":
    if sys.argv[1:] not in ([], ["--check"], ["--write"]):
        raise SystemExit("Usage: sdk-view-sql.py [--check | --write]")
    report = json.dumps(run(), indent=2, sort_keys=True) + "\n"
    if sys.argv[1:] == ["--check"]:
        check(RESULTS.read_text() == report, "changed SQL evidence")
    elif sys.argv[1:] == ["--write"]:
        RESULTS.write_text(report)
    print(report, end="")
