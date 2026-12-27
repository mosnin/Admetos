"""Compare selection effort on SQLite with and without subscription indexes.

Use only the fixed synthetic inputs in this script. VM steps include sorting
and materializing matches. They are not a time, I/O or billing model.
"""
from argparse import ArgumentParser
from hashlib import sha256
from pathlib import Path
import json
import sqlite3

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs/sdk/v1" if (ROOT / "docs/sdk/v1").is_dir() else ROOT / "architecture"
BASE = DOCS / "evidence"
ORG = "org_sample01"
REMOVED = "removed"
COLS = "id, app, filter, paused_until AS pausedUntil, disabled_at AS disabledAt, disabled_reason AS disabledReason, quiet"
NEW = "orgid = ? AND disabled_at IS NULL AND filter IN (?,?,?,?,?,?)"
FINAL = "orgid = ? AND app = ? AND disabled_at IS NOT NULL AND disabled_reason = 'uninstalled' AND filter IN (?,?,?,?,?,?)"
ACTIVE = "CREATE INDEX subscription_filter ON subscriptions (orgid, filter) WHERE disabled_at IS NULL"
OLD = ("CREATE INDEX subscription_filter_final ON subscriptions (orgid, app, filter) "
       "WHERE disabled_at IS NOT NULL AND disabled_reason = 'uninstalled'")
MIXED = "CREATE INDEX all_filters ON subscriptions (orgid, filter, disabled_at)"


def require(ok, what):
    if not ok:
        raise ValueError(what)


def previous(final):
    report = json.loads((BASE/"webhooks-before-node22.json").read_text())
    row = report["statements"]["final" if final else "normal"]
    return row["sql"], (ORG, REMOVED) if final else (ORG,)


def filters(final):
    a, b, c = ("accounts", "installation", "removed") if final else ("notes", "note", "changed")
    return tuple("com.admetos."+name for name in (
        f"{a}.{b}.{c}", f"{a}.{b}.*", f"{a}.*", f"*.{b}.{c}", f"*.{b}.*", "*"))


def split_query(final, method):
    sort = method == "ordered"
    force = method in ("ordered","forced")
    columns = COLS + ", rowid AS seq" if sort else COLS.replace(", paused_until AS pausedUntil","")
    part = "SELECT " + columns + " FROM subscriptions"
    first = part + (" INDEXED BY subscription_filter" if force else "") + " WHERE " + NEW
    last = part + (" INDEXED BY subscription_filter_final" if force else "") + " WHERE " + FINAL
    statement = first + (" UNION ALL " + last if final else "") + (" ORDER BY disabledAt, seq" if sort else "")
    keys = filters(final)
    return statement, (ORG, *keys, *((ORG, REMOVED, *keys) if final else ()))


def sql(method, final):
    before, params = previous(final)
    if method=="before":
        return before, params
    if method=="combined":
        statement = before.replace("FROM subscriptions WHERE", "FROM subscriptions INDEXED BY all_filters WHERE")
        return statement + " AND filter IN (?,?,?,?,?,?) ORDER BY disabled_at, rowid", (*params,*filters(final))
    return split_query(final, method)


def new_store():
    conn = sqlite3.connect(":memory:", cached_statements=0)
    # Relevant columns and indexes only. Size here concerns the additional indexes.
    conn.executescript("""
      PRAGMA page_size = 4096;
      CREATE TABLE subscriptions (id TEXT PRIMARY KEY, orgid TEXT NOT NULL, app TEXT NOT NULL,
        filter TEXT NOT NULL, paused_until INTEGER, disabled_at INTEGER, disabled_reason TEXT, quiet TEXT);
      CREATE INDEX subscriptions_org_active ON subscriptions(orgid, disabled_at);
      CREATE INDEX subscriptions_org_app ON subscriptions(orgid, app);
    """)
    return conn


def seed(conn, kind, n, final):
    keys = filters(final)
    rows = []
    def add(i, app, key, inactive=None, org=ORG):
        rows.append((str(i), org, app, key, None, 1 if inactive else None, inactive, None))
    for i in range(n):
        app = "reader-"+str(i//50)
        key = "com.admetos.archive.item.v"+str(i)
        if kind == "dense" or (kind=="one" and i==n//2):
            key = keys[i%6]
        if kind=="off":
            add(i, app, keys[i%6], "failing")
        elif kind=="other":
            add(i, app, keys[i%6], "uninstalled")
        elif kind in ("past", "uniform"):
            add(i, REMOVED, "com.admetos.nope.*" if kind=="uniform" else key, "uninstalled")
        elif kind=="owed":
            add(i, REMOVED, keys[i%6], "uninstalled")
        else:
            add(i, app, key)
    if final:
        add("due", REMOVED, keys[0])
    add("foreign", REMOVED, keys[-1], org="org_different")
    conn.executemany("INSERT INTO subscriptions VALUES(?,?,?,?,?,?,?,?)", rows)
    conn.commit()


def measure(conn, method, final):
    query, params = sql(method, final)
    rows = conn.execute("EXPLAIN QUERY PLAN "+query, params)
    plans = [r[-1] for r in rows]
    count = 0
    def record():
        nonlocal count
        count += 1
        return 0
    conn.set_progress_handler(record, 1)
    try:
        result = list(conn.execute(query,params))
    finally:
        conn.set_progress_handler(None,0)
    keys = filters(final)
    # Ignore the unused pause column and the optional row number used by the sort control.
    accepted = [tuple(r[:3]+r[4:7] if len(r)>6 else r) for r in result if r[2] in keys]
    require(len(result)==len(accepted) or method=="before","unexpected candidate")
    return dict(rows=len(result), instructions=count, plans=plans), sorted(accepted)

def case(kind, n, final):
    results = {}
    sizes = {}
    matched = None
    for layout, methods in [("absent", ["before","fallback"]), ("combined",["combined"]),
                            ("split",["automatic","ordered","forced"])]:
        db = new_store()
        try:
            seed(db,kind,n,final)
            pages = lambda: db.execute("PRAGMA page_count").fetchone()[0]
            prior = pages()
            if layout=="combined":
                db.execute(MIXED)
            if layout=="split":
                db.execute(ACTIVE)
                db.execute(OLD)
            sizes[layout] = 4096*(pages()-prior)
            # Highly repetitive histories can make a broader index look cheaper
            # after ANALYZE. Preserve the choice on each engine, including scans.
            if kind == "uniform":
                db.execute("ANALYZE")
            for method in methods:
                report, actual = measure(db, method, final)
                if matched is None:
                    matched = actual
                require(matched==actual, "membership mismatch")
                results[method] = report
        finally:
            db.close()
    required = n if kind=="dense" or kind=="owed" and final else int(kind=="one")
    require(len(matched)==required+int(final),"comparison count")
    return dict(kind=kind, n=n, final=final, matched=len(matched),
                digest=sha256(json.dumps(matched, separators=(",",":")).encode()).hexdigest(),
                bytes=sizes, methods=results)


def review():
    cases = [case(kind,n,False) for n in (1,32,4096,65536) for kind in ("none","one","dense")]
    cases += [case(kind,4096,True) for kind in ("none","off","other","past","uniform","owed","dense")]
    # Capture identical plans once, separate from counts and index sizes.
    plans = []
    for c in cases:
        for row in c["methods"].values():
            plan = row.pop("plans")
            if plan not in plans:
                plans.append(plan)
            row["plan"] = plans.index(plan)
    return dict(experiment=1, sqlite=sqlite3.sqlite_version, cases=cases, plans=plans)


def compare_statements():
    for method, name in (("before","before"),("forced","current"),("fallback","fallback")):
        actual = json.loads((BASE / ("webhooks-"+name+"-node22.json")).read_text())
        for label in ("normal", "final"):
            script, values = sql(method,label=="final")
            emitted = actual["statements"][label]
            require(script == emitted["sql"] and len(values) == emitted["bind"],
                    "changed "+method+" "+label+" statement")


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--check", action="store_true", help="verify membership and compare the recorded worker SQL")
    parser.add_argument("--exact", action="store_true", help="also require identical SQLite plans, sizes and counts")
    args = parser.parse_args()
    result = review()
    if args.check or args.exact:
        compare_statements()
        reference=json.loads((BASE/"webhooks-sql.json").read_text())
        require(len(result["cases"])==len(reference["cases"]),"missing inputs")
        for new,old in zip(result["cases"], reference["cases"]):
            require(all(new[k]==old[k] for k in ("kind","n","final","matched","digest")),"changed outcome")
        if args.exact:
            require(result==reference,"SQLite observations changed")
        print("Verified",len(result["cases"]),"subscription comparisons on SQLite",result["sqlite"])
    else:
        print(json.dumps(result,indent=2))
