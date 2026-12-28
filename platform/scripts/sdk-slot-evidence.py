"""Recompute durable webhook state, sends, overload and order from the input schedule."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import runpy

HERE = Path(__file__).resolve().parent
BASE = (HERE.parent / ("architecture" if HERE.name == "checks" else "docs/sdk/v1")) / "evidence"
NOW = 2_000_000
BEFORE = "56af48e75180add0f03b5ec154139a50f8ef11c2b8cbe4d6ce67790e6a9b4e6d"
BROADCASTS = [0,1,2,9,10,11,32,48,49,50,98,99,100,101,256,1024]
SCHEDULE = [("broadcast", n, 10) for n in BROADCASTS] + [
    ("replay",1,1), ("competing",1,1), ("last",1,1), ("full",1,1),
    ("order",1,2), ("many",1,100), ("many",1,1), ("paused",1,1), ("completed",1,1),
    ("decline",5,10), ("ambiguous",5,10), ("reclaimed",2,1),
] + [("mixed",32,cap) for cap in (1,2,10,100)]


def check(condition, note):
    if not condition:
        raise ValueError("webhook admission: " + note)


def load(name):
    return json.loads((BASE / ("slots-" + name + ".json")).read_bytes())


def fingerprint(rows):
    # Cross-subscription order is unobservable. Preserve order inside each.
    wire = json.dumps(sorted(rows,key=lambda t:t[0]),separators=(",",":"))
    return sha256(wire.encode()).hexdigest()


def offered(n=0, shed=0):
    return dict(sent=n,shed=shed)


def expected(i, old, upgraded, last="C"):
    kind, n, cap = SCHEDULE[i]
    states, sent, batches, answers = [], [], [], []

    def sub(j):
        return f"org_trial{i}-{j}"

    def slot(j, event="now", at=NOW, live=NOW):
        return [sub(j),event,at,live]

    def snap(rows, overflow=None):
        active = sum(r[-1] is not None for r in rows)
        lost = [] if overflow is None else [[sub(0),overflow,NOW,0,"shed: the subscription's backlog is full",None]]
        record = dict(active=active,waiting=len(rows)-active,errors=lost)
        if upgraded:
            record["charged"] = 0 if old else sum((r[-1] or 0) >= NOW for r in rows)
        if len(rows) > 10:
            record["digest"] = fingerprint(rows)
        else:
            record["slots"] = rows
        states.append(record)

    def send(rows):
        batches.append(len(rows))
        sent.extend(r[:2] for r in rows)

    if kind == "broadcast":
        rows = [slot(j) for j in range(n)]
        page = 1 if old else 96
        for a in range(0,n,page):
            send(rows[a:a+page])
        answers = [offered(n)]
        snap(rows)
    elif kind == "replay":
        # Duplicate admission used to return the existing active row.
        for step in range(4):
            again = old and step >= 2
            head = slot(0,"A",live=NOW+step if again else NOW)
            snap([head] + ([slot(0,"B",NOW+1,None)] if step else []))
            if not step or again:
                send([head])
            answers.append(offered(int(not step or again)))
    elif kind == "competing":
        answers = [offered(),offered(1)]
        send([slot(0)])
        snap([slot(0)])
    elif kind in ("last","full"):
        partial = kind == "last"
        rows = [slot(0,f"pending{j}",1,None) for j in range(10_000-int(partial))]
        if partial:
            second = "D" if last == "C" else "C"
            rows.append(slot(0,last,live=None))
            if old:
                rows.append(slot(0,second,live=None))
            snap(rows,None if old else second)
            answers = [offered(),offered(shed=int(not old))]
        else:
            snap(rows,"now")
            answers = [offered(shed=1)]
    elif kind == "order":
        # D A C D B, followed by completion of D and release of C.
        first = [slot(0,k) for k in "DA"]
        send(first)
        snap(first + [slot(0,k,live=None) for k in "CB"])
        next_row = slot(0,"C",live=NOW+5)
        snap([first[1],next_row,slot(0,"B",live=None)])
        send([next_row])
        answers = [offered(2)]
    elif kind == "many":
        rows = [slot(0,f"r{j}",live=NOW if j<cap else None) for j in range(100)]
        snap(rows)
        send(rows[:cap])
        answers = [offered(cap)]
    elif kind == "paused":
        snap([slot(0,live=None)])
        rows = [slot(0,live=NOW+2)]
        snap(rows)
        send(rows)
        answers = [offered(),offered()]
    elif kind == "completed":
        rows = [slot(0,at=NOW+1,live=NOW+1)]
        snap(rows)
        send([slot(0)])
        send(rows)
        answers = [offered(1),offered(1)]
    elif kind in ("decline","ambiguous","reclaimed"):
        rows = [slot(j) for j in range(n)]
        first = rows[:1] if old else rows
        if kind == "decline":
            batches.append(len(first))
        else:
            send(first)
        answers = [dict(uncertain=True)]
        if kind == "reclaimed":
            send(rows[:1])
            snap([slot(0,live=None if old else NOW),slot(1,live=None)])
        else:
            snap([slot(j,live=None) for j in range(n)])
            later = [slot(j,live=NOW+1) for j in range(n)]
            snap(later)
            for batch in ([[r] for r in later] if old else [later]):
                send(batch)
            answers.append(offered(n))
    else:
        # Eight independent quartets: empty, paused, active at cap,
        # and three FIFO waiters before the new offer.
        rows, empty, waiting = [], [], []
        for start in range(0,n,4):
            empty.append(slot(start))
            rows.extend([slot(start),slot(start+1,live=None)])
            rows.extend(slot(start+2,f"f{j}",1,2) for j in range(cap))
            rows.append(slot(start+2,live=None))
            prior = [slot(start+3,k,1 if j<3 else NOW,NOW if j<cap else None)
                     for j,k in enumerate(("w0","w1","w2","now"))]
            rows.extend(prior)
            waiting.append(prior[:cap])
        if old:
            for first, other in zip(empty,waiting):
                send([first])
                send(other)
        else:
            send(empty)
            send(sum(waiting,[]))
        snap(rows)
        answers = [offered(len(sent))]
    return dict(kind=kind,n=n,cap=cap,states=states,offers=answers,
                failed=int(kind in ("decline","ambiguous","reclaimed")),
                sent=sent if len(sent)<=10 else dict(length=len(sent),digest=fingerprint(sent))), batches

def replay(report):
    check(report["experiment"] == 2, "use the corrected integer subscription fixtures")
    old = report["implementation"] == BEFORE
    upgraded = report["upgrade"]
    check(upgraded or old, "admission schema")
    check(bool(report["runtime"]) != bool(report["sqlite"]), "database runtime")
    rows = report["rows"]
    check(len(rows)==len(SCHEDULE), "schedule size")
    for i,r in enumerate(rows):
        target, batches = expected(i,old,upgraded)
        if r["kind"]=="last" and r["states"]!=target["states"]:
            target, batches = expected(i,old,upgraded,last="D")
        for k,v in target.items():
            check(r[k]==v, f"{i} {r['kind']} {k}")
        lengths = batches if len(batches)<=10 else {str(k):batches.count(k) for k in set(batches)}
        check(r["lengths"]==lengths, f"{i} transport batches")
        m = r["metrics"]
        check(0 <= m["maxBinds"] <= 100 and 0 <= m["maxText"] <= 100000 and
              0 <= m["maxBytes"] <= 256*1024 and 0 <= m["bytes"] and
              len(batches) == m["sends"] and max(batches,default=0) == m["largest"] <= 100, f"{i} limits")
        check(0 <= m["batches"] <= m["calls"] <= m["statements"] and
              0 <= m["maxBatch"] <= 2 and m["bytes"] >= m["maxBytes"], f"{i} transaction counters")
        if i < len(BROADCASTS):
            n = BROADCASTS[i]
            calls = 4*n if old else (n+95)//96
            check(m["calls"] == m["statements"] == calls and m["batches"]==0, f"{i} admission calls")
        for k in ("read","written"):
            check((isinstance(m[k],int) and m[k] >= 0) if report["runtime"] else m[k] is None, f"{i} database counter")
    return "upgrade" if old and upgraded else "before" if old else "current"


def measure(report):
    layouts = ("sequence","separate","combined","both","registered","compatible")
    schedule = [(layout,d,c) for layout in layouts for d in (0,1,64,1024,10000) for c in (1,10,100)]
    check(report["selected"] == report["layouts"]["compatible"], "additive migration")
    check(len(report["rows"])==len(schedule), "physical layouts")
    at_capacity = {}
    for r, (layout,depth,cap) in zip(report["rows"],schedule):
        check((r["layout"],r["depth"],r["cap"]) == (layout,depth,cap), "physical schedule")
        steps = min(32,depth+1)
        overflow = int(depth==10000)
        left = depth+1-steps-overflow
        check(r["steps"]==steps and r["result"]==offered(shed=overflow), "active slot limit")
        check(r["state"] == dict(total=cap+left,active=cap,tagged=cap,overflow=overflow,
                                 counted=left if layout in layouts[-2:] else None), "same ending queue")
        for phase,calls,sql in (("cold",1,1),("arrival",3,4),("drain",steps*2,steps*2)):
            costs = r["stats"][phase]
            check(costs["calls"]==calls and costs["statements"]==sql, "physical calls")
            check(costs["read"]>=0 and costs["written"]>=0, "physical counters")
        if depth==10000 and cap==1:
            at_capacity[layout] = {k:[v["read"],v["written"]] for k,v in r["stats"].items()}
    return at_capacity


def compare_handlers(hashes):
    check_handler = runpy.run_path(str(HERE / "sdk-fanout-evidence.py"))["handler"]
    n = 0
    for layout in ("before","fallback","rolling","current"):
        for major in (22,24):
            for worker in (True,False):
                name = layout+("-d1" if worker else "")+"-node"+str(major)
                report = load("handlers-"+name)
                prior = json.loads((BASE / ("webhooks-"+name+".json")).read_bytes())
                check(report["admission"]==hashes["implementation"], "fan-out admission")
                if layout=="before":
                    check(report["implementation"]==prior["implementation"], "old selection")
                else:
                    check(report["implementation"]==hashes.setdefault("queue",report["implementation"]), "queue identity")
                    for key in ("selection","contract"):
                        check(report[key]==prior[key], "stable "+key)
                check(report["node"].startswith(f"v{major}."), "fan-out runtime")
                rows = check_handler(report,layout,worker)
                for a,b in zip(rows.values(),prior["rows"]):
                    check({k:v for k,v in a.items() if k!="calls"}=={k:v for k,v in b.items() if k!="calls"},
                          f"{name} {a['name']} service parity")
                    n += 1
    return n


def delivery(report, sdk="0.9.0"):
    home = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]
    a,b,subject = "org_workspaceA","org_workspaceB","urn:admetos:notes:note:demo"
    old = "baseline" in report
    check(report["version"]==sdk and report["experiment"]==1, "installed preview")
    routes = [[org,home(org,subject)] for org in [a]*(2 if old else 6)+[b]]
    facts = dict(routes=routes,committed=[2,1])
    if old:
        check(report["baseline"]["backpressure"]==BEFORE, "prior worker")
        facts.update(legacy=2,replies=[204]*3,newClaims=1,retiredIgnored=2,measured=[0,0],restarts=1)
    else:
        replies = [204,204,204,403,503,204,204]
        user,agent = ["user","usr_example1"],["agent","agt_reviewer1"]
        facts.update(events=3,workspaces=2,staleDiscarded=2,duplicateOffers=1,ambiguousQueueSends=1,
                     lostReplies=1,restarts=3,replies=replies,attempts=[None]+replies[1:],audits=1,
                     receipts=3,chain=[user],actors=[[a,*user],[a,*agent],[b,*user]])
    check(all(report[k]==v for k,v in facts.items()), "installed inbox replay")
    return facts


def compare_deliveries(hashes):
    runs = {}
    for kind in ("inbox","transition"):
        for major in (22,24):
            report = load(kind+"-node"+str(major))
            check(report["node"].startswith(f"v{major}."), "delivery runtime")
            check(("baseline" in report)==(kind=="transition"), "delivery mode")
            check(report["code"]["backpressure"]==hashes["implementation"] and
                  report["code"]["queue"]==hashes["queue"] and
                  report["code"]["delivery-claim"]==hashes["claims"], "service source")
            for part, val in report["code"].items():
                check(len(bytes.fromhex(val))==32 and hashes.setdefault(part,val)==val, "stable "+part)
            facts = delivery(report)
            check(runs.setdefault(kind,facts)==facts, "installed replay parity")
    return runs


def review():
    reports, samples, hashes = {}, {}, {}
    for mode in ("before","upgrade","current"):
        for major in (22,24):
            for worker in (False,True):
                data = load(mode+("-d1" if worker else "")+"-node"+str(major))
                check(data["node"].startswith(f"v{major}.") and bool(data["runtime"])==worker, "runtime")
                check(replay(data)==mode, "version")
                for part in ("implementation","migration","claims"):
                    if part=="migration" and mode=="before" or part=="claims" and mode!="current":
                        continue
                    name = "prior" if mode!="current" and part=="implementation" else part
                    val = data[part]
                    check(len(bytes.fromhex(val))==32 and hashes.setdefault(name,val)==val, name)
                metrics = []
                for r in data["rows"]:
                    m = r["metrics"]
                    metrics.append(m)
                check(reports.setdefault((mode,worker),metrics)==metrics, "runtime parity")
                if worker:
                    samples[mode] = {str(i):{k:metrics[i][k] for k in ("calls","statements","read","written","sends")}
                                     for i in (1,6,15,18,19,21,28,31)}
    for (mode,worker), series in reports.items():
        peer = reports[mode,not worker]
        for record, other in zip(series,peer):
            check(all(record[k]==other[k] for k in record if k not in ("read","written")), "adapter parity")
    physical = None
    for major in (22,24):
        trial = load("pressure-node"+str(major))
        check(trial["experiment"]==1 and trial["node"].startswith(f"v{major}."), "physical runtime")
        for part in ("implementation","migration"):
            check(trial[part]==hashes[part], "physical "+part)
        costs = measure(trial)
        check(physical is None or physical==trial["rows"], "physical parity")
        physical = trial["rows"]
    check(costs["compatible"]["drain"]==[320,160] and costs["sequence"]["drain"]==[319760,96], "release measurements")
    check(costs["compatible"]["arrival"]==[15,4] and costs["sequence"]["arrival"]==[20016,4], "arrival measurements")
    return dict(cases=len(SCHEDULE)*len(reports)*2,physical=len(physical)*2,handlers=compare_handlers(hashes),
                delivery=compare_deliveries(hashes),atCapacity=costs,samples=samples)


if __name__=="__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--observe",type=Path,action="append",default=[],help="verify fresh admission or physical results")
    result = review()
    for path in parser.parse_args().observe:
        data = json.loads(path.read_bytes())
        if "layouts" in data:
            measure(data)
        elif "routes" in data:
            delivery(data, json.loads((BASE.parent / "api.json").read_bytes())["packages"]["@admetos/sdk"]["version"])
        else:
            replay(data)
    print(json.dumps(result,indent=2))
