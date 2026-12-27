"""Reconstruct a synthetic interval history from SQLite in read-only mode.
Invoked by sdk-range-move.mjs after growth and optionally contraction.
No SDK, grants, external services or expected writer assignment as input.
"""
from collections import Counter
from contextlib import closing
import json
from pathlib import Path
import runpy
import sqlite3
import sys
from uuid import UUID


HOME = runpy.run_path(str(Path(__file__).with_name("geometry-vectors.py")))["home"]
HEADER = '["admetos",1,"physical-owner"]'


def require(ok, message):
    if not ok:
        raise ValueError(message)


def read_db(path):
    with closing(sqlite3.connect(path.as_uri()+"?mode=ro",uri=True)) as db:
        require(db.execute("pragma integrity_check").fetchall()==[("ok",)],"integrity")
        if not db.execute("select 1 from sqlite_schema where type='table'").fetchall():
            return None
        return {k:(v,queue,at) for k,v,queue,at in db.execute("select k,v,queue,at from admetos_sdk_v1")}


def as_address(org,subject):
    require(org=="org_example1" and subject.startswith("urn:admetos:demo:profile:"),"fixture")
    return HOME(org,subject),org,subject


def row_address(key,value):
    parts = json.loads(key)
    require(parts[:2]==["admetos",1],"wire version")
    kind = parts[2]
    if kind in ("installation","agent","member"):
        return None
    if kind=="event":
        event = json.loads(value[0])["event"]
        require(parts[3:]==["demo",event["orgid"],event["id"]],"event id")
        return as_address(event["orgid"],event["subject"])
    require(kind in ("operation","record","receipt-retirement"),"unexpected row")
    point = as_address(*parts[3:5])
    if kind=="operation":
        receipt = json.loads(value[0])["receipt"]
        require(as_address(receipt["orgId"],receipt["subject"])==point and
                parts[5:7]==[receipt["principal"]["kind"],receipt["principal"]["id"]],"receipt key")
    return point


def dataset(folder):
    before = json.loads((folder/"source.json").read_text())
    source = {r["k"]:(r["v"],r["queue"],r["at"]) for r in before}
    require(len(before)==len(source),"source uniqueness")
    root = json.loads(source.pop(HEADER)[0])
    require(root["ownerVersion"]==1 and root["ownerId"]==root["treeId"] and root["prefix"]=="","root")
    addresses = {key:row_address(key,value) for key,value in source.items()}
    counts = Counter(json.loads(key)[2] for key in addresses)
    keys = sorted(p for k,p in addresses.items() if json.loads(k)[2]=="record")
    require(len(keys)==len(set(keys))==104 and len({k[0] for k in keys})==1,"collision")
    require(counts==Counter(installation=1,agent=1,member=1,record=104,operation=104,
                            event=104,**{"receipt-retirement":52}),"source kinds")

    return source, root, addresses, counts, keys


def verify(folder):
    source, root, addresses, counts, keys = dataset(folder)
    active = []
    decisions = []
    ids = set()
    seen = set()
    files = {}
    committed = Counter()

    def visit(binding,first,end,lower,upper):
        ident = binding["ownerId"]
        require(str(UUID(ident))==ident and ident not in ids,"identity")
        ids.add(ident)
        name = "root.db" if ident==root["treeId"] else ident+".db"
        seen.add(name)
        rows = read_db(folder/name)
        require(bool(rows) and HEADER in rows and rows[HEADER][1:]==(None,None),"header")
        head = json.loads(rows.pop(HEADER)[0])
        if head==binding:
            require(binding["ownerVersion"]==2,"expected child")
            scope = set(keys[first:end])
            expected = {k:v for k,v in source.items() if addresses[k] in scope or addresses[k] is None}
            require(rows==expected,"row contents, schedule or placement")
            active.append(end-first)
            files[name] = len(rows)
            return len(rows)

        require(not rows and head["splitVersion"]==2 and head["parent"]==binding,"retirement")
        cut = head["cut"]
        boundary = cut["at"]
        pivot = as_address(boundary["orgId"],boundary["subject"])
        require(pivot[0]==boundary["home"],"forged home")
        edge = keys.index(pivot)
        require(first<edge<end and [cut["leftRecords"],cut["rightRecords"]]==[edge-first,end-edge],"rank")
        require(head["review"]["reference"]=="trial-"+str(first)+"-"+str(end),"review")
        size = []
        for side,start,stop,lo,hi in (("left",first,edge,lower,boundary),("right",edge,end,boundary,upper)):
            child = head[side]
            require(child==dict(root,ownerVersion=2,anchorId=root["ownerId"],ownerId=child["ownerId"],
                                lower=lo,upper=hi),"interval")
            size.append(visit(child,start,stop,lo,hi))
        n = sum(size)-3
        require(head["counts"]==dict(left=size[0],right=size[1],parent=n,shared=3),"stored count")
        committed['records'] += end-first
        committed['rows'] += sum(size)
        decisions.append(edge)
        return n

    require(visit(root,0,len(keys),None,None)==len(source),"source count")
    require(sorted(decisions)==list(range(13,104,13)) and active==[13]*8,"reconstruction")
    unused = {p.name for p in folder.glob("*.db")}-seen
    require(len(unused)==4 and all(read_db(folder/name) is None for name in unused),"orphan files")
    return dict(source=len(source),kinds=dict(sorted(counts.items())),scheduled=sum(v[1] is not None for v in source.values()),
                files=len(seen),emptyFiles=len(unused),leaves=active,activeRows=sorted(files.values()),
                committedRecords=committed['records'],committedRows=committed['rows'],
                pivots=sorted(decisions),sumActive=sum(files.values()),checks=len(seen)+len(unused))


def verify_join(folder):
    """Check the two retired witnesses at each join, including exact movement costs."""
    source, root, addresses, _, keys = dataset(folder)
    files = {p.name: read_db(p) for p in folder.glob("*.db")}
    shared = {k:v for k,v in source.items() if addresses[k] is None}
    require(len(shared)==3,"shared state")
    seen = set()
    total = Counter()

    def image(first, end):
        scope = set(keys[first:end])
        return shared | {k:v for k,v in source.items() if addresses[k] in scope}

    def size(rows):
        return sum(len((k+v+(q or "")).encode("utf-8")) for k,(v,q,_) in rows.items())

    def claim(binding):
        ident = binding["ownerId"]
        require(str(UUID(ident))==ident and UUID(ident).version==4,"uuid")
        file = "root.db" if ident==root["ownerId"] else ident+".db"
        require(file not in seen and bool(files.get(file)),"file identity")
        seen.add(file)
        data = files[file].copy()
        head, queue, at = data.pop(HEADER)
        require(queue is None and at is None,"scheduled header")
        return json.loads(head), data, head

    def fold(binding, first, end, lo, hi):
        head, data, raw = claim(binding)
        require(not data,"retired payload")
        if end-first==13:
            require("joinVersion" in head,"expected a retired leaf")
            return binding, head, raw
        mid = (first+end)//2
        home, org, subject = keys[mid]
        boundary = dict(home=home,orgId=org,subject=subject)
        require(head["splitVersion"]==2 and head["parent"]==binding and head["cut"]["at"]==boundary,"cut")
        require([head["cut"]["leftRecords"],head["cut"]["rightRecords"]]==[mid-first,end-mid],"ranks")
        halves = []
        for side,start,stop,a,b in (("left",first,mid,lo,boundary),("right",mid,end,boundary,hi)):
            child = head[side]
            require(child==dict(root,ownerVersion=2,anchorId=root["ownerId"],ownerId=child["ownerId"],
                                lower=a,upper=b),"child")
            halves.append(fold(child,start,stop,a,b))
        (left, fact, witness), (right, other, second) = halves
        require(fact==other and witness==second and fact["joinVersion"]==1,"mismatched retirement")
        require(fact["pair"]==dict(parent=binding,left=left,right=right),"sibling lineage")
        target = fact["target"]
        expected = binding | {"ownerId":target["ownerId"]}
        if first==0 and end==len(keys):
            expected["treeId"] = target["ownerId"]
        require(target==expected,"fresh replacement")
        a,b,t = image(first,mid), image(mid,end), image(first,end)
        require(fact["counts"]==dict(left=len(a),right=len(b),shared=len(shared),target=len(t),
                                    sourceBytes=size(a)+size(b),sharedBytes=size(shared),targetBytes=size(t)),"counts")
        require(fact["review"]==dict(reference="quiet",maxRows=400,maxSharedRows=3,maxBytes=1048576),"review")
        total.update(joins=1, recordsCopied=end-first, rowsCopied=len(t), bytesCopied=size(t),
                     inputRows=len(a)+len(b), inputBytes=size(a)+size(b))
        header, rows, raw = claim(target)
        if binding==root:
            require(header==target and rows==source,"final binding, values and schedules")
        else:
            require(not rows and "joinVersion" in header,"replacement not retired")
        return target, header, raw

    fold(root,0,len(keys),None,None)
    unused = set(files)-seen
    require(len(seen)==22 and len(unused)==7 and all(files[p] is None for p in unused),"file set")
    require(total["joins"]==7 and total["recordsCopied"]==312 and total["rowsCopied"]==1113,"movement")
    return dict(sourceRows=len(source),files=len(seen),emptyFiles=len(unused),checks=len(files),
                witnesses=2*total["joins"],**total)


if __name__=="__main__":
    require(sys.argv[2:] in ([],["--join"]),"unexpected arguments")
    check = verify_join if sys.argv[2:] else verify
    print(json.dumps(check(Path(sys.argv[1]).resolve()),sort_keys=True))
