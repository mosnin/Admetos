"""Offline query work on the actual Billing schema. No network or service credentials.

python3 -IBS scripts/sdk-meter-sql.py > /tmp/measurement.json
Choose a scratch filesystem with 3 GiB free via TMPDIR. One store at a time.
"""
import argparse
import collections
import hashlib
import json
from pathlib import Path
import re
import sqlite3
import sys
import tempfile

SERVICE = Path(__file__).resolve().parent.parent / "apps/billing"
MIGRATIONS = sorted((SERVICE / "migrations").glob("*.sql"))
TARGETS = (1, 16, 256, 4096, 65536, 1_000_000)
SHAPES = ("one", "spread", "skew")
AGENT = "agt_sample0001"
OPEN = 3_000_000
PAGE = 500


def require(test, why):
    if not test:
        raise ValueError(str(why))


def source():
    queries = {}
    code = (SERVICE / "src/wallet.ts").read_text()
    for name in ("prior", "readEntry", "readHold", "listLedger"):
        section = code.split(f"export async function {name}(", 1)[1].split("\n}", 1)[0]
        queries[name] = re.search(r'\.prepare\("(SELECT [^"]+)"\)', section)[1]
    endpoint = (SERVICE / "src/app.ts").read_text().split("const LedgerQuery = ", 1)[1].split("\n", 1)[0]
    require(f".max({PAGE})" in endpoint, "check page limit")
    limits = (SERVICE / "src/limits.ts").read_text().split("export const DEFAULT_BILLING_LIMITS:", 1)[1]
    read, meter = [re.search(k+r": \{ principal: (\d+), org: (\d+) \}", limits).groups() for k in ("read", "meter")]
    seconds = int(re.search(r"windowSeconds: (\d+)", limits)[1])
    return dict(queries=queries, migrations={m.name: hashlib.sha256(m.read_bytes()).hexdigest() for m in MIGRATIONS},
                sqlite=sqlite3.sqlite_version, ledgerLimit=PAGE, read=list(map(int, read)), meter=list(map(int, meter)),
                windowSeconds=seconds)


def job(i, shape):
    if shape == "one" or (shape == "skew" and i % 2 == 0):
        rank = i if shape == "one" else i // 2
        org, app, ticket = 0, 0, rank
    else:
        if shape == "spread":
            rank, org = divmod(i, 4096)
        else:
            rank, org = divmod(i // 2, 4095)
            org += 1
        ticket, app = divmod(rank, 8)
    return (i, f"org_{org:08d}", f"app{app}", ticket, rank, f"hld_{i:024d}")


def initialize(db):
    db.executescript("PRAGMA page_size=4096; PRAGMA cache_size=-32768; PRAGMA journal_mode=WAL;")
    for path in MIGRATIONS:
        db.executescript(path.read_text())
    db.execute("CREATE TEMP TABLE jobs(i INTEGER PRIMARY KEY, org TEXT, app TEXT, t INTEGER, r INTEGER, h TEXT)")


# These rows model one usage, one reservation and one partial capture per
# job, all at the same clock tick. Each org opens with 3,000,000 test micros.
# They exercise reads only. They are never imported into any service.
def grow(db, shape, first, end):
    for start in range(first, end, 8192):
        with db:
            db.execute("DELETE FROM jobs")
            db.executemany("INSERT INTO jobs VALUES(?,?,?,?,?,?)",
                           (job(i, shape) for i in range(start, min(start + 8192, end))))
            db.execute("""INSERT INTO ledger(id,org_id,kind,amount_micros,held_delta_micros,balance_after,held_after,created_at)
                          SELECT printf('led_%024d',7000000+i),org,'import',?,0,?,0,0 FROM jobs WHERE r=0""", (OPEN, OPEN))
            db.execute("""INSERT INTO ledger(id,org_id,kind,amount_micros,held_delta_micros,balance_after,held_after,
                             app,agent_id,hold_id,meter,created_at)
                          SELECT printf('led_%024d',3*i+k),org,label,amount,held,?-2*r-1-(k=3),r+increment,app,?,
                                 CASE WHEN k>1 THEN h END,'job.unit',1
                          FROM jobs CROSS JOIN (
                            SELECT 1 AS k,'usage' AS label,-1 AS amount,0 AS held,0 AS increment
                            UNION ALL SELECT 2,'hold',0,2,2 UNION ALL SELECT 3,'capture',-1,-1,1)
                          ORDER BY i,k""", (OPEN, AGENT))
            db.execute("""INSERT INTO holds(id,org_id,app,agent_id,meter,amount_micros,captured_micros,state,counters,version,expires_at,created_at)
                          SELECT h,org,app,?,'job.unit',2,1,'open','[]',1,900001,1 FROM jobs""", (AGENT,))
            # Construct these in SQL. The read checks below rebuild them independently from the scoped action.
            db.execute("""INSERT INTO requests(org_id,app,idem_key,route,fingerprint,result_id,created_at)
                          SELECT org,app,'u'||t,'usage',json_array('usage',json_object(
                             'agentId',?,'idempotencyKey','u'||t,'meter','job.unit','micros',1)),printf('led_%024d',3*i+1),1 FROM jobs
                          UNION ALL SELECT org,app,'h'||t,'hold',json_array('hold',json_object(
                             'agentId',?,'idempotencyKey','h'||t,'meter','job.unit','micros',2,'ttlSeconds',900)),h,1 FROM jobs
                          UNION ALL SELECT org,app,'c'||t,'capture:'||h,json_array('capture:'||h,json_object(
                             'final',json('false'),'idempotencyKey','c'||t,'meter','job.unit','micros',1)),printf('led_%024d',3*i+3),1 FROM jobs""",
                       (AGENT, AGENT))
            db.execute("""INSERT INTO wallets(org_id,balance_micros,held_micros,created_at,updated_at)
                          SELECT org,?-2*(max(r)+1),max(r)+1,0,1 FROM jobs GROUP BY org
                          ON CONFLICT(org_id) DO UPDATE SET balance_micros=excluded.balance_micros,
                             held_micros=excluded.held_micros""", (OPEN,))
    db.execute("PRAGMA wal_checkpoint(TRUNCATE)")


def point(db, queries, samples):
    plans, work, digest = {}, collections.defaultdict(list), hashlib.sha256()

    def read(label, q, args):
        sql = queries[q]
        if q not in plans:
            plans[q] = [r["detail"] for r in db.execute("EXPLAIN QUERY PLAN " + sql, args)]
            require(len(plans[q]) == 1 and plans[q][0].startswith("SEARCH "), plans[q])
        instructions = 0

        def step():
            nonlocal instructions
            instructions += 1
            return 0
        db.set_progress_handler(step, 1)
        try:
            rows = db.execute(sql, args).fetchall()
        finally:
            db.set_progress_handler(None, 0)
        require(len(rows) == int(label != "miss"), (label, args))
        work[label].append(instructions)
        return rows[0] if rows else None

    for i, org, app, t, rank, hid in samples:
        read("miss", "prior", [org, app, "never"])
        for kind in ("usage", "hold", "capture"):
            key = kind[0] + str(t)
            route = "capture:" + hid if kind == "capture" else kind
            body = dict(idempotencyKey=key, micros=2 if kind == "hold" else 1, meter="job.unit")
            if kind == "hold":
                body["ttlSeconds"] = 900
            if kind == "capture":
                body["final"] = False
            else:
                body["agentId"] = AGENT
            args = [org, app, key]
            expected = hid if kind == "hold" else "led_%024d" % (3*i + (3 if kind == "capture" else 1))
            row = read("match", "prior", args)
            fp = json.dumps([route, body], sort_keys=True, separators=(",", ":"))
            require(tuple(row) == (route, fp, expected), (args, tuple(row)))
            conflict = read("changed", "prior", args)
            changed = json.dumps([route, dict(body, micros=3)], sort_keys=True, separators=(",", ":"))
            require(conflict["fingerprint"] != changed, "accepted a changed amount")
            if kind != "hold":
                line = read("entry", "readEntry", [org, expected])
                require(line["kind"] == kind and line["id"] == expected and line["app"] == app and line["org_id"] == org and
                        line["agent_id"] == AGENT and line["amount_micros"] == -1 and line["meter"] == "job.unit" and
                        line["hold_id"] == (hid if kind == "capture" else None), (i, kind))
            if kind != "usage":
                hold = read("hold", "readHold", [hid, org, app])
                require(hold["state"] == "open" and hold["id"] == hid and hold["agent_id"] == AGENT and
                        hold["org_id"] == org and hold["app"] == app and hold["captured_micros"] == 1 and
                        hold["amount_micros"] == 2, (i, kind))
            digest.update(f"{org} {app} {key} {route} {expected} {rank}\n".encode())
    return dict(queries={k: [len(v), min(v), max(v)] for k, v in work.items()}, plans=plans, sample=digest.hexdigest())


def walk(db, queries):
    pages, hits, cursor, after, last = 0, 0, None, 0, None
    org = "org_00000000"
    plan = [r["detail"] for r in db.execute("EXPLAIN QUERY PLAN " + queries["listLedger"], (org, 0, PAGE))]
    while True:
        if cursor:
            after = db.execute(queries["readEntry"], (org, cursor)).fetchone()["seq"]
        lines = db.execute(queries["listLedger"], (org, after, PAGE)).fetchall()
        pages += 1
        for line in lines:
            rank, step = divmod(hits - 1, 3)
            if hits:
                require(line["kind"] == ("usage", "hold", "capture")[step] and
                        line["balance_after"] == OPEN - 2*rank - 1 - int(step == 2) and
                        line["held_after"] == rank + (0, 2, 1)[step], ("prefix", hits))
            else:
                require(line["kind"] == "import" and line["balance_after"] == OPEN, "opening")
            hits += 1
            last = line["id"]
        if len(lines) < PAGE:
            break
        cursor = last
    return dict(rows=hits, pages=pages, cursors=pages-1, last=last, plan=plan)


def trial(db, path, shape, size, queries):
    changes = db.total_changes
    db.execute("PRAGMA query_only=ON")
    indexes = {r[0]: [r[1], r[2]] for r in db.execute("""SELECT name, count(*),
      max(length(path)-length(replace(path,'/',''))) FROM dbstat GROUP BY name""")}
    # Include the first job of every occupied (org, app) pair. These
    # reuse u0, h0 and c0. Also sample through the tail of the ledger.
    ix = {k*(size-1)//32 for k in range(33)}
    if shape == "spread":
        ix.update(range(min(size, 4096*8)))
    elif shape == "skew":
        ix.update(range(1, min(size, 2*4095*8), 2))
    jobs = [job(i, shape) for i in sorted(ix)]
    data = point(db, queries, jobs)
    data["principalPairs"] = len({(j[1],j[2]) for j in jobs})
    data["sharedFirstKey"] = sum(j[3] == 0 for j in jobs)
    indexes = {k:v for k,v in indexes.items() if k in {"ledger","requests","holds","ledger_org","wallets"} or
               k.startswith(("sqlite_autoindex_requests_","sqlite_autoindex_ledger_","sqlite_autoindex_holds_"))}
    data.update(shape=shape, jobs=size, bytes=path.stat().st_size, pages=indexes,
                ledger=walk(db, queries), pageBytes=db.execute("PRAGMA page_size").fetchone()[0])
    data["counts"] = {t: db.execute("SELECT count(*) FROM "+t).fetchone()[0]
                      for t in ("wallets", "requests", "holds", "ledger")}
    data["busiest"] = list(db.execute("SELECT balance_micros, held_micros FROM wallets WHERE org_id='org_00000000'").fetchone())
    require(changes == db.total_changes, "read modified the ledger")
    data["writes"] = db.total_changes - changes
    db.execute("PRAGMA query_only=OFF")
    return data


def run(maximum):
    common, rows = source(), []
    for shape in SHAPES:
        with tempfile.TemporaryDirectory(prefix="admetos-meter-") as scratch:
            path = Path(scratch)/"ledger.db"
            db = sqlite3.connect(path)
            db.row_factory = sqlite3.Row
            try:
                initialize(db)
                prev = 0
                for size in TARGETS:
                    if size > maximum:
                        break
                    grow(db, shape, prev, size)
                    data = trial(db, path, shape, size, common["queries"])
                    rows.append(data)
                    prev = size
                    print(shape, size, data["counts"], data["bytes"], file=sys.stderr, flush=True)
            finally:
                db.close()
    return dict(format=1, source=common, rows=rows)


if __name__ == "__main__":
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument("--maximum", type=int, choices=TARGETS, default=TARGETS[-1])
    print(json.dumps(run(p.parse_args().maximum), sort_keys=True, indent=2))
