"""Offline check of the retained SQLite meter measurements. No service or packages required."""
import hashlib
import json
from pathlib import Path
import sys

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"

SIZES = (1,16,256,4096,65536,1000000)
LAYOUTS = ("one", "spread", "skew")
PRIMARY = {"prior":"requests", "readEntry":"ledger", "readHold":"holds"}
VM = {"match":(3,19), "changed":(3,19), "miss":(1,14), "entry":(2,31), "hold":(2,32)}


def require(condition, label):
    if not condition:
        raise ValueError("meter: " + str(label))


def ceildiv(n, d):
    return -(-n//d)


def population(shape, size):
    if shape == "one":
        return (1, 1, size, size, size-1)
    if shape == "spread":
        return (min(4096, size), min(32768, size), ceildiv(size,4096), ceildiv(size,32768), 4096*((size-1)//4096))
    peak = ceildiv(size,2)
    return (1+min(4095,size//2), 1+min(32760,size//2), peak, peak, 2*(peak-1))


def sample(shape, size, pairs):
    # Build the first row from each occupied (workspace, app) pair in
    # round-robin order. The busiest skew account occupies even positions.
    first = {0} if shape == "one" else set(range(pairs))
    if shape == "skew":
        first = {0} | {2*p+1 for p in range(pairs-1)}
    selected = sorted(first | {round_down*(size-1)//32 for round_down in range(33)})
    h = hashlib.sha256()
    for i in selected:
        if shape == "one":
            org, app, rank, ticket = 0, 0, i, i
        elif shape == "skew" and not i%2:
            org, app, rank, ticket = 0, 0, i//2, i//2
        else:
            pool = 4096 if shape == "spread" else 4095
            offset = i if pool == 4096 else (i-1)//2
            ticket, position = divmod(offset,8*pool)
            app, org = divmod(position,pool)
            rank = ticket*8 + app
            org += 4096-pool
        prefix = "org_%08d app%d " % (org,app)
        hold = "hld_%024d" % i
        for tag, route, target in (("u","usage","led_%024d" % (3*i+1)), ("h","hold",hold),
                                   ("c","capture:"+hold,"led_%024d" % (3*i+3))):
            h.update((prefix+f"{tag}{ticket} {route} {target} {rank}\n").encode("ascii"))
    return len(selected), h.hexdigest()


def check_source(s):
    require(s["read"] == [300,600] and s["meter"] == [1200,3000] and
            s["windowSeconds"] == 60 and s["ledgerLimit"] == 500, "default gates")
    require(s["queries"] == {
        "prior":"SELECT route, fingerprint, result_id FROM requests WHERE org_id = ? AND app = ? AND idem_key = ?",
        "readEntry":"SELECT * FROM ledger WHERE org_id = ? AND id = ?",
        "readHold":"SELECT * FROM holds WHERE id = ? AND org_id = ? AND app = ?",
        "listLedger":"SELECT * FROM ledger WHERE org_id = ? AND seq > ? ORDER BY seq LIMIT ?",
    }, "query predicates")
    require(s["migrations"] == {
        "0001_init.sql":"967230b52262918951a25d4eaab320c5d300e22a61178951b4e486be195d78a2",
        "0002_reconcile_and_reversals.sql":"832dcb26cc16a7df5c9ffadc3e2afa2b2d6da60920db3dfaa44e1cca169597a4",
        "0003_resolutions_and_charge_budgets.sql":"ccc4522e7e9550f761cab0fc77111adcaf4a7be51207a0da14bf2c5fda988878",
    }, "schema inputs")


def quota(path):
    """Derive the saturated bucket's lower bound without replaying the JS scheduler.

    For the four families at these sizes only one bucket binds after the
    initial burst. A feasible schedule with exactly this sum of waiting
    times also attains the last-admission bound.
    """
    data = json.loads(path.read_text())
    require(data["format"] == 1 and data["units"] == "ms", "admission format")
    rows = []
    for shape in (*LAYOUTS, "shared"):
        for n in (1,300,301,600,601,4096,1_000_000):
            if shape == "shared":
                workspaces, pairs, peak, principal = 1, min(8,n), n, ceildiv(n,8)
            else:
                workspaces, pairs, peak, principal, _ = population(shape,n)
            tail_app = max(0,principal-300)
            tail_org = max(0,peak-600)
            end = max(tail_app*200,tail_org*100)
            if tail_org*100 > tail_app*200:
                tail, step, key = tail_org, 100, "org.0"
            else:
                tail, step, key = tail_app, 200, "app.0"
            guard = dict(at=step-1,ok=False,key=key,retryAfterSeconds=1) if end else None
            rows.append(dict(shape=shape,jobs=n,burst=n-tail,finish=end,totalTime=step*tail*(tail+1)//2,
                             guard=guard,pairs=pairs,keys=pairs+workspaces))
    require(data["runs"] == rows, ("full buckets",path.name))
    return dict(runtime=data["runtime"], runs=len(rows), admitted=sum(x["jobs"] for x in rows),
                earlyRefusals=sum(x["guard"] is not None for x in rows),
                millionMs={x["shape"]: x["finish"] for x in rows if x["jobs"] == 1000000})


def review(path=BASE/"meter-sql.json"):
    data = json.loads(path.read_text())
    check_source(data["source"])
    require(data["format"] == 1, "measurement version")
    require([(r["shape"],r["jobs"]) for r in data["rows"]] ==
            [(s,n) for s in LAYOUTS for n in SIZES], "workload coverage")
    checked, reads, result = 0, 0, {}
    for r in data["rows"]:
        shape, n = r["shape"], r["jobs"]
        orgs, pairs, peak, subject, last = population(shape,n)
        require(r["counts"] == dict(wallets=orgs, holds=n, requests=3*n, ledger=3*n+orgs), (shape,n,"tables"))
        require(r["busiest"] == [3000000-2*peak,peak] and r["writes"] == 0, "opening and held balance")
        require(r["principalPairs"] == r["sharedFirstKey"] == pairs, "cross-app keys")
        count, digest = sample(shape,n,pairs)
        require(digest == r["sample"], (shape,n,"receipt ids and scopes"))
        require(set(r["queries"]) == set(VM), "point statements")
        checked += count
        for op,(per,steps) in VM.items():
            observed, low, high = r["queries"][op]
            require(observed == count*per and 0 < low <= high <= 64, (op,"observation counts"))
            reads += observed
            # The VM counts are tied to the engine. Do not require a new
            # engine to use the same opcodes.
            if data["source"]["sqlite"] == "3.53.1":
                require(low == high == steps, (op,"VM instructions"))
        ledger = r["ledger"]
        total = 1+3*peak
        pages = total//500+1
        require(ledger == dict(rows=total,pages=pages,cursors=pages-1,last="led_%024d" % (3*(last+1)),
                              plan=["SEARCH ledger USING INDEX ledger_org (org_id=? AND seq>?)"]), (shape,n,"ledger walk"))
        require(r["pageBytes"] == 4096 and r["bytes"] % 4096 == 0 and
                r["bytes"] >= 4096*sum(x[0] for x in r["pages"].values()), "page bounds")
        indexes = {}
        for query,table in PRIMARY.items():
            name = "sqlite_autoindex_"+table+"_1"
            prefix = "SEARCH "+table+" USING INDEX "+name+" "
            plans = r["plans"][query]
            require(len(plans) == 1 and plans[0].startswith(prefix), "point search")
            page_count,depth = r["pages"][name]
            require(0 < depth <= 6 and page_count >= depth and ((page_count == 1) == (depth == 1)), "index levels")
            indexes[table] = depth
        if n == SIZES[-1]:
            result[shape] = dict(wallets=orgs, pairs=pairs, busiestOrg=peak, busiestAppInOrg=subject,
                                 ledgerPages=pages, ledgerQuotaUnits=ceildiv(pages,300), indexLevels=indexes,
                                 databaseBytes=r["bytes"], observationQuotaUnits=max(ceildiv(subject,300),ceildiv(peak,600)))
    budgets = [quota(BASE/f"meter-load-node{v}.json") for v in (22,24)]
    require([b["runtime"] for b in budgets] == ["v22.24.0", "v24.22.3"], "installed runtimes")
    return dict(layouts=len(result), runs=len(data["rows"]), sampledJobs=checked, pointQueries=reads,
                sqlite=data["source"]["sqlite"], millionJobs=result, admission=budgets)


if __name__ == "__main__":
    if sys.argv[1:2] == ["--admission"]:
        measured = quota(Path(sys.argv[2]))
    else:
        measured = review(Path(sys.argv[1])) if len(sys.argv)>1 else review()
    print(json.dumps(measured, sort_keys=True, indent=2))
