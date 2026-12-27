"""Price private writer messages and recompute complete images from deterministic product rows."""
from argparse import ArgumentParser
from functools import lru_cache
from hashlib import sha256
from itertools import islice
import json
from pathlib import Path
import runpy
import struct

HERE = Path(__file__).resolve().parent
BASE = HERE.parent/"docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent/"architecture/evidence"
HOME = runpy.run_path(str(HERE/"geometry-vectors.py"))["home"]
PEAK_DIGEST = "83f67d925528539f0c61cd0fa343e451e20057e7a4667b62f3135efd4507c291"
PEAK = "011000011101"
ORG = "org_example1"
SIDES = ("left", "right")
BODY = "Studio · 東京 " * 24
SHA, ID, DATE = "0"*64, "0"*36, "0"*24
ENVELOPE = dict(transferVersion=1, slot=ID, session=SHA)


def require(test, label):
    if not test:
        raise ValueError(label)


def text(data):
    return json.dumps(data, separators=(",", ":"), ensure_ascii=False)


def size(data):
    return len(text(data).encode())


def key(*args):
    return text(["admetos", 1, *args])


@lru_cache(maxsize=None)
def owner(n, prefix):
    coordinate = f'{HOME(ORG, "urn:admetos:demo:profile:"+str(n)):024b}'
    require(coordinate.startswith(prefix), "profile outside prefix")
    return SIDES[int(coordinate[len(prefix)])]


def payload(row):
    return sum(len((s or "").encode()) for s in row[:3])


def populate(ids, trace, prefix):
    # Data in BINARY primary key order. Both shared rows precede every record.
    yield None, (key("agent", "demo", ORG, "agt_test0001"), "withdrawn", None, None)
    member = dict(installationId="i", role=None, teams=[], erased=True, validFrom=1)
    yield None, (key("member", "demo", ORG, "usr_12345678"), text(member), key("person-erasure", "demo"), 0)
    latest = []
    for i, n in enumerate(ids):
        if trace == "tail" and i * 2 >= len(ids):
            continue
        if trace == "replace" and i % 64 == 0:
            n = 10**9 + i
        edit = trace == "all" or trace == "spread" and i % 64 == 0 or trace == "cluster" and i*64 < len(ids)
        latest.append((n, edit))
    if trace == "replace":
        latest.sort(key=lambda item: str(item[0]))
    for n, edit in latest:
        k = key("record", ORG, "urn:admetos:demo:profile:"+str(n), "lifetime-1")
        v = text(dict(schemaVersion=1, version=1+edit,
                      value=dict(displayName="Person "+str(n), status="B" if edit else "A", bio=BODY)))
        yield owner(n, prefix), (k, v, None, None)


def empty_traffic():
    return dict(calls=0, request=0, reply=0, largestRequest=0, replaced=0, compared=0, trimmed=0)


def hop(traffic, request, reply, extra_bytes=0):
    sent = size(request)+extra_bytes
    traffic["calls"] += 1
    traffic["request"] += sent
    traffic["reply"] += size(reply)
    traffic["largestRequest"] = max(traffic["largestRequest"], sent)
    traffic["compared"] += request.get("kind") == "compare"
    traffic["replaced"] += request.get("kind") == "replace"
    traffic["trimmed"] += reply.get("kind") == "trimmed"


def pages(ids, prefix, trace, seeded, width):
    # Consume one prior image in lockstep with the current source, including
    # all previously present keys in the open terminal interval.
    old = iter(populate(ids, "quiet", prefix) if seeded else ())
    prior = next(old, None)
    fresh = populate(ids, trace, prefix)
    images = {side:sha256(b"admetos.writer-transfer/1\n") for side in SIDES}
    current = {side:dict(after="", scanned=0, sourceBytes=0, shared=0, rows=0, bytes=0) for side in SIDES}
    wire = {side:empty_traffic() for side in SIDES}
    reports = {side:dict(pages=0, sentRows=0, sentBytes=0, reusedRows=0, reusedBytes=0,
                         passes=0, trims=0) for side in SIDES}
    start, shared_bytes = "", 0
    while True:
        block = list(islice(fresh, width))
        high = block[-1][1][0] if len(block)==width else None
        previous = []
        while prior and (high is None or prior[1][0] <= high):
            previous.append(prior)
            prior = next(old, None)
        amount = sum(payload(r) for _,r in block)
        common = sum(s is None for s,_ in block)
        shared_bytes += sum(payload(r) for s,r in block if s is None)
        for side in SIDES:
            cost, cursor, report = wire[side], current[side], reports[side]
            rows = [r for s,r in block if s in (None, side)]
            stale = [r for s,r in previous if s in (None, side)]
            child_bytes = sum(payload(r) for r in rows)
            window = dict(after=start, through=high, scanned=len(block), sourceBytes=amount, shared=common,
                          image=dict(rows=len(rows), bytes=child_bytes, sha256=SHA))
            encoded = [text(r).encode() for r in rows]
            for raw in encoded:
                images[side].update(raw+b"\n")
            while True:
                if (report["pages"] + report["trims"]) % 4096 == 0:
                    hop(cost, dict(**ENVELOPE, kind="start"),
                        dict(**ENVELOPE, kind="position", cursor=cursor, seeded=seeded))
                    report["passes"] += 1
                same = rows == stale
                if seeded:
                    action = "trimmed" if len(stale)>32 else "accepted" if same else "different"
                    hop(cost, dict(**ENVELOPE, kind="compare", window=window), dict(**ENVELOPE, kind=action))
                    if action == "trimmed":
                        stale = stale[32:]
                        report["trims"] += 1
                        continue
                reuse = seeded and same
                if not reuse:
                    extra = sum(map(len, encoded)) + max(0,len(rows)-1)
                    hop(cost, dict(**ENVELOPE, kind="replace", window=window, rows=[]),
                        dict(**ENVELOPE, kind="accepted"), extra)
                report["pages"] += 1
                report["reusedRows" if reuse else "sentRows"] += len(rows)
                report["reusedBytes" if reuse else "sentBytes"] += child_bytes
                break
            cursor["after"] = high
            cursor["scanned"] += len(block)
            cursor["sourceBytes"] += amount
            cursor["shared"] += common
            cursor["rows"] += len(rows)
            cursor["bytes"] += child_bytes
        if high is None:
            break
        start = high
    results = {}
    for side, info in current.items():
        rows, count = info["rows"], info["bytes"]
        reports[side].update(scanned=info["scanned"], rows=rows, bytes=count)
        results[side] = dict(records=rows-info["shared"], rows=rows, bytes=count, sha256=images[side].hexdigest())
    data = dict(parent=info["scanned"], shared=info["shared"], bytes=info["sourceBytes"], sharedBytes=shared_bytes,
                left=current["left"]["rows"], right=current["right"]["rows"])
    return reports, wire, results, data


def control(o, prefix):
    n = o["profiles"]
    parent = dict(geometryVersion=1, ownerVersion=1, treeId=ID, ownerId=ID, prefix=prefix, appId="demo")
    review = dict(reference="trial-1", maxRows=n+2, maxSharedRows=2)
    plan = dict(transferVersion=1, parent=parent, review=review, left=ID, right=ID, maxBytes=2048*(n+2))
    raw = o["source"]
    counts = {k:raw[k] for k in ["parent","left","right","shared"]}
    images = {k:{a:b for a,b in v.items() if a!="records"} for k,v in o["images"].items()}
    stop = dict(plan=plan, attempt=ID, stoppedAt=DATE, counts=counts,
                bytes=raw["bytes"], sharedBytes=raw["sharedBytes"], **images)
    require(o["config"] == dict(plan=size(plan),stop=size(stop)), "plan or stop size")
    decision = dict(splitVersion=1, parent=parent, left=dict(parent,prefix=prefix+"0"),
                    right=dict(parent,prefix=prefix+"1"), review=review, counts=counts, recordedAt=DATE)
    publish = empty_traffic()
    hop(publish, dict(**ENVELOPE,kind="seal"), dict(**ENVELOPE,kind="sealed"))
    activation = empty_traffic()
    hop(activation, parent, dict(state="committed",transfer=stop,decision=decision))
    for label,expected in (("stop",empty_traffic()),("commit",publish),("open",activation)):
        require(all(x==expected for x in o["costs"][label]["wires"].values()), "control "+label)


def check_one(o, ids, prefix):
    name = o["name"]
    trace, width, seed, n = (o[k] for k in ("trace","width","seed","profiles"))
    require(n == len(ids) and name == f'{n}-{"seed" if seed else "cold"}-{trace}-{width}', "trial identity")
    require(o["baseline"] == dict(written=n, removed=0), "before")
    changed = 0 if trace in ("quiet","tail") else n if trace=="all" else (n+63)//64
    removed = n//2 if trace=="tail" else changed if trace=="replace" else 0
    require(o["writes"] == dict(written=changed,removed=removed), "background writes")
    control(o, prefix)
    stages = [("copy", "final", trace, seed)]
    if seed:
        stages.append(("seed", "initial","quiet", False))
    else:
        require(o["initial"] is None and "seed" not in o["costs"], "unexpected seed")
    for phase, label, data, compare in stages:
        reports, wire, result, counts = pages(ids,prefix,data,compare,width)
        require(reports == o[label], name+" "+label+" checkpoints")
        require(wire == o["costs"][phase]["wires"], name+" "+label+" traffic")
        if phase == "copy":
            require(result == o["images"], name+" content")
            require(counts == o["source"], name+" split totals")
        counters = o["costs"][phase]["sql"]
        for side in SIDES:
            report = reports[side]
            require(counters[side]["inserted"]==report["sentRows"], name+" inserted rows")
            require(counters[side]["writes"]==wire[side]["calls"], name+" target work")
        sql = counters["source"]
        expected = sum(x["passes"]+x["pages"]+x["trims"] for x in reports.values())
        require(sql["reads"]==expected and sql["scanRows"]>=2*counts["parent"], name+" scan")
    require(o["costs"]["stop"]["sql"]["source"]["scanRows"] == o["source"]["parent"], name+" source stop")
    require(o["costs"]["commit"]["sql"]["source"]["scanRows"] == o["source"]["parent"], name+" source release")
    for side in SIDES:
        for step in ("commit","open"):
            require(o["costs"][step]["sql"][side]["scanRows"] == o["images"][side]["rows"], name+" destination readback")
    print(name, "ok", flush=True)


def verify(report, selected=None):
    require(report["experiment"]==1 and len(report["outcomes"])==len(report["observed"]), "experiment format")
    source = report["source"]
    if source["prefix"]:
        require(source==dict(prefix=PEAK,population=10**9,pairs=PEAK_DIGEST), "chosen population")
        ids = None
        if selected:
            raw = selected.read_bytes()
            require(sha256(raw).hexdigest()==PEAK_DIGEST, "peak inputs")
            ids = sorted((n for _,n in struct.iter_unpack("<II",raw)), key=str)
        expected = ["245818-cold-spread-32", "245818-seed-spread-32"]
        a,b = report["outcomes"]
        require(a["images"]==b["images"] and a["source"]==b["source"], "peak split equality")
        require([a["images"][s]["records"] for s in SIDES]==[123090,122728], "peak population")
        for o in report["outcomes"]:
            if ids is not None:
                check_one(o,ids,PEAK)
            else:
                control(o,PEAK)
                print(o["name"],"control and totals only. Pass --peak for an independent content replay.")
    else:
        require(source==dict(prefix="",population=4096),"small population")
        expected = ["5-cold-quiet-32","4096-cold-spread-32"] + [
            "4096-seed-"+k+"-32" for k in ("quiet","spread","cluster","replace","tail","all")
        ] + ["4096-seed-spread-"+str(n) for n in (16,8,4,1)]
        for o in report["outcomes"]:
            require(o["profiles"] in (5,4096),"small count")
            check_one(o, sorted(range(o["profiles"]),key=str), "")
    require(expected == [o["name"] for o in report["outcomes"]], "workload coverage")


def compare(first,second):
    a,b = [json.loads(path.read_text()) for path in (first,second)]
    require(a["node"].startswith("v22.") and b["node"].startswith("v24."),"runtimes")
    for field in ("experiment","source","outcomes"):
        require(a[field]==b[field],field+" runtime agreement")
    return a


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--peak", type=Path, help="replay all profiles using the selected file from sdk-transfer-peak.py")
    parser.add_argument("reports", nargs="*", type=Path, help="two JSON reports from Node 22 and 24")
    args = parser.parse_args()
    if args.reports:
        require(len(args.reports)==2,"provide a pair of reports")
        verify(compare(*args.reports), args.peak)
    else:
        for kind in ("small","peak"):
            pair = [BASE/f"transfer-{kind}-node{n}.json" for n in (22,24)]
            verify(compare(*pair),args.peak)
