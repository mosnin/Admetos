"""Independent semantic check for the private interval interoperability cases.
Consumes the structurally valid fixtures only. Use sdk-schema-interop.py for
an independent JSON Schema check of the structures themselves.
"""
from bisect import bisect_right
import json
from pathlib import Path
import re
import runpy

HERE=Path(__file__).resolve().parent
HOME=runpy.run_path(str(HERE/"geometry-vectors.py"))["home"]
SCHEMAS={"range-partition.v1.schema.json","owner-binding.v2.schema.json","owner-split.v2.schema.json"}


def require(ok,detail):
    if not ok:
        raise ValueError(detail)


def word(text):
    # Bytewise big-endian code units preserve ECMAScript lexical order.
    return text.encode("utf-16-be","surrogatepass")


def scope(prefix):
    start=int(prefix+"0"*(24-len(prefix)),2)
    return (start,), (start+2**(24-len(prefix)),)


def key(app,point):
    h=point["home"]
    if "subject" not in point:
        return (h,)
    org=point["orgId"]
    subject=point["subject"]
    require(len(word(org))<=256 and not re.search(r"[\x00-\x1f\x7f]",org),"workspace")
    require(re.fullmatch(r"urn:admetos:"+re.escape(app)+r":[a-z][a-z0-9_]{0,39}:[A-Za-z0-9._~-]{1,128}",
                         subject) and h==HOME(org,subject),"address")
    return h,word(org),word(subject)


def partition(row):
    a,b=scope(row["prefix"])
    marks=[a,*(key(row["appId"],p) for p in row["boundaries"]),b]
    require(all(i<j for i,j in zip(marks,marks[1:])),"ordering")
    return marks


def binding(row):
    root=row["treeId"]
    prefix=row["prefix"]
    ident=row["ownerId"]
    lo,hi=scope(prefix)
    if row["ownerVersion"]==1:
        require((root==ident)==(prefix==""),"root")
        return lo,hi
    anchor=row["anchorId"]
    require(anchor!=ident and ident!=root and (prefix=="")==(root==anchor),"writer")
    require(all(v==v.lower() for v in (anchor,root,ident)),"spelling")
    first=row["lower"]
    end=row["upper"]
    require(first or end,"one explicit bound")
    for point in (first,end):
        if point:
            require(lo<key(row["appId"],point)<hi,"outside prefix")
    pair=(key(row["appId"],first) if first else lo,key(row["appId"],end) if end else hi)
    require(pair[0]<pair[1],"empty or reversed")
    return pair


def transition(row):
    parent,L,R=(row[k] for k in ("parent","left","right"))
    a,b=binding(parent)
    x,y=binding(L)
    u,v=binding(R)
    cut=row["cut"]
    pivot=key(parent["appId"],cut["at"])
    require((a,pivot,pivot,b)==(x,y,u,v),"coverage")
    require(len({r["ownerId"].lower() for r in (parent,L,R)})==3,"reuse")
    for field in ("treeId","appId","prefix"):
        require(parent[field]==L[field]==R[field],"change of "+field)
    require(L["anchorId"]==R["anchorId"]==parent.get("anchorId",parent["ownerId"]),"inheritance")
    counts=row["counts"]
    review=row["review"]
    total,shared=counts["parent"],counts["shared"]
    require(total<=review["maxRows"] and shared<=review["maxSharedRows"]<=review["maxRows"],"limits")
    require(counts["left"]+counts["right"]==total+shared,"row balance")
    for side in ("left","right"):
        require(counts[side]-shared>=cut[side+"Records"],"distinct records")


def verify(rows):
    accepted={}
    evaluated=0
    for case in rows:
        if case["schema"] not in SCHEMAS or not case["structural"]:
            continue
        parsed=True
        try:
            if case["schema"].startswith("range-partition"):
                partition(case["value"])
            elif case["schema"].startswith("owner-binding"):
                binding(case["value"])
            else:
                transition(case["value"])
        except ValueError:
            parsed=False
        require(case["runtime"]==parsed,"unexpected result for "+case["name"])
        evaluated+=1
        if parsed:
            accepted[case["name"]]=case["value"]

    earlier=accepted["prefix to home interval"]
    later=accepted["subdivide inside a shared home"]
    require(earlier["right"]==later["parent"],"missing parent")
    collision=accepted["UTF-16 collision order"]
    marks=partition(collision)
    a,b=collision["boundaries"][1:]
    require(a["orgId"]>b["orgId"] and word(a["orgId"])<word(b["orgId"]),"UTF-16 control")
    require([bisect_right(marks,key(collision["appId"],p))-1 for p in (a,b)]==[2,3],"rank")
    require(b==later["cut"]["at"] and evaluated==24 and len(accepted)==5,"coverage")
    return evaluated


if __name__=="__main__":
    source=HERE.parent/"docs/sdk/v1/interop.json"
    if not source.is_file():
        source=HERE.parent/"architecture/interop.json"
    print("Checked",verify(json.loads(source.read_text())["contracts"]),"interval semantics.")
