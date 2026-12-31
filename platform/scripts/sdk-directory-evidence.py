"""Replay the directory questions, admissible groupings and UTF-8 payload sizes independently."""
from collections import Counter, defaultdict
from functools import lru_cache
import json
import math
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"
home = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]
ORG = "org_00000000"
MODES = ("single","microtask","timer")


def require(ok,why):
    if not ok:
        raise ValueError("directory comparison: "+str(why))


def wire(value):
    return json.dumps(value,separators=(",",":")).encode("ascii")


@lru_cache(None)
def place(app,org,kind,identity):
    # These synthetic spellings use only single-byte ASCII.
    a,b = 0x811C9DC5,0x01000193
    for c in wire([kind,identity]):
        a = ((a^c)*0x01000193) & 0xffffffff
        b = ((b^c)*0x5bd1e995) & 0xffffffff
    return home(org,f"urn:admetos:{app}:principal:{a:08x}{b:08x}")


def example(app,actors,workspaces,count,width,depth):
    calls = largest = singletons = 0
    for start in range(0,count,width):
        sizes=Counter()
        for i in range(start,min(count,start+width)):
            org=f"org_{i%workspaces:08d}"
            if actors=="agent":
                identity="agt_0000000000000000" if app=="demo" else "agt_test0001"
                key=place(app,org,"agent",identity)
            else:
                key=place(app,org,"person",f"usr_{i+(1000 if actors=='five' else 0):09d}")
            sizes[org,key>>(24-depth)] += 1
        for n in sizes.values():
            for i in range(0,n,32):
                k=min(n-i,32)
                calls += 1
                singletons += int(k==1)
                largest = max(largest,k)
    return dict(depth=depth,calls=calls,singletons=singletons,largest=largest)


def waves():
    rows=[]
    for n in (5,4096):
        for kind,k in (("agent",1),("people",1),("people",128),("people",n)):
            if k>n: continue
            for width in ([5] if n==5 else [16,256]):
                costs=[example("demo",kind,k,n,width,depth) for depth in (0,6,12,24)]
                rows.append(dict(count=n,actors=kind,workspaces=k,width=width,costs=costs))
    return rows


def sizes(app,kind,total,denied,depth,envelopes,mode):
    identity = {"kind":"agent","id":"agt_test0001"} if kind=="agent" else dict(
        kind="person",id="usr_000000123",role="admin",teams=[])
    req = len(wire(dict(queryVersion=1,appId=app,orgId=ORG,nonce="a"*36,keyId="conformance",actor=identity,
                        issuedAt=1800000000,expiresAt=1800000300)))
    res = len(wire(dict(decisionVersion=1,queryHash="sha256:"+"0"*64,checkedAt=1800000000000,
                        validUntil=1800000005000,grant=dict(installationId="a"*36,revision=1))))
    sent=total*req
    received=(total-denied)*res+denied*len(b"null")
    if mode!="single":
        empty=wire(dict(batchVersion=1,appId=app,orgId=ORG,layoutRevision=1,cell="0"*depth,questions=[]))
        sent+=len(empty)*envelopes+total-envelopes
        received+=len(wire(dict(batchVersion=1,answers=[])))*envelopes+total-envelopes
    return sent,received

def examine(report):
    config=report["config"]
    n=config["count"]
    app=config["appId"]
    repeats=1 if n==32 else 3
    require(n in (32,256) and config==dict(parallel=8,size=32,waitMs=2,width=128,repetitions=repeats,
            count=n,orgId=ORG,appId=app) and report["experiment"]==1,"configuration")
    expected=[(db,actors,depth,total,r,d,MODES[(r+i)%3])
        for db in ("memory","sqlite") for r in range(repeats)
        for actors,total,depth in (("five",5,0),("people",n,0),("people",n,6),("people",n,12),("agent",n,12))
        for d in (0,8) for i in range(3)]
    measurements=report["measurements"]
    require(len(measurements)==len(expected),"completeness")
    sums=defaultdict(Counter)
    for m,scenario in zip(measurements,expected):
        require(tuple(m[k] for k in ("storage","actors","depth","total","repeat","injectedMs","mode"))==scenario,"order")
        storage,actors,depth,total,r,d,mode=scenario
        ideal=example(app,actors,1,total,128,depth)["calls"]
        require(m["ideal"]==ideal,"lower bound")
        denied=1 if actors=="five" else total//16 if actors=="people" else 0
        require(m["received"]==m["checked"]==total and m["approved"]==m["read"]==total-denied and
                m["denied"]==denied,"read agreement")
        hist={int(size):count for size,count in m["sizes"].items()}
        require(all(1<=size<=32 and type(count) is int and count>0 for size,count in hist.items()),"limits")
        k=sum(hist.values())
        require(k==m["envelopes"] and ideal<=k<=total and sum(i*j for i,j in hist.items())==total,"dispatch")
        require(mode!="single" or hist=={1:total},"one question per request")
        require(sizes(app,actors,total,denied,depth,k,mode)==(m["bytesOut"],m["bytesBack"]),"byte counts")
        require(1<=m["peak"]<=min(8,k) and math.isfinite(m["elapsedMs"]) and m["elapsedMs"]>0,"transport limits")
        for b in ("callMs","groupMs","connectionMs"):
            row=m[b]
            require(0<=row["mean"]<=row["max"]<=m["elapsedMs"] and 0<=row["p95"]<=row["max"],b)
        sums[mode].update({k:m[k] for k in ("total","envelopes","approved","denied","bytesOut","bytesBack")})
    return dict(trials=len(measurements),byMode={m:dict(sums[m]) for m in MODES})


def review():
    bounds=waves()
    results={}
    for v in (22,24):
        name=f"node{v}"
        def load(prefix):
            report=json.loads((BASE/(prefix+"-"+name+".json")).read_text())
            require(report["node"].startswith(f"v{v}."),"runtime")
            return report
        r=load("directory-waves")
        require(r["experiment"]==1 and r["capacity"]==32 and r["rows"]==bounds,"ideal envelopes")
        service=load("directory-batches")
        require(service["config"]["appId"]=="field-notes" and service["config"]["count"]==256,"application")
        results[name]=examine(service)
    return dict(waveCases=sum(len(r["costs"]) for r in bounds),services=results)


if __name__=="__main__":
    if len(sys.argv)==3 and sys.argv[1]=="--check":
        print(json.dumps(examine(json.loads(Path(sys.argv[2]).read_text())),indent=2))
    elif len(sys.argv)==1:
        print(json.dumps(review(),indent=2))
    else:
        raise SystemExit("Use sdk-directory-evidence.py [--check report.json]")
