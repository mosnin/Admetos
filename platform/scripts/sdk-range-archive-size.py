"""A streaming, read-only recount of the large temporary JSON Lines file and new SQLite root."""
from hashlib import sha256
import json
from pathlib import Path
import runpy
import sqlite3
import sys

home=runpy.run_path(str(Path(__file__).with_name("geometry-vectors.py")))["home"]


def require(ok,label):
    if not ok:
        raise ValueError(label)


def compact(value):
    return json.dumps(value,sort_keys=True,separators=(",",":")).encode()


def check(path,depth,plan):
    require(depth in (0,9),"unsupported cut")
    width=1<<depth
    archive=plan["archive"]
    header=archive["inventory"]
    org,new="org_original","org_reopened"
    table="admetos_sdk_v1"
    db=sqlite3.connect((path/"result.db").resolve().as_uri()+"?mode=ro",uri=True)
    db.execute("PRAGMA cache_size=-96")
    require(db.execute("SELECT COUNT(*) FROM "+table).fetchone()[0]==8*width+3,"wrong table length")
    def get(*parts):
        key=compact(["admetos",1,*parts]).decode()
        row=db.execute("SELECT v FROM "+table+" WHERE k=? AND at IS NULL AND queue IS NULL",(key,)).fetchone()
        require(row is not None,"missing row")
        return json.loads(row[0])
    info=get("installation","sheets",new)
    grant=info["grant"]
    require(get("physical-owner")==plan["owner"],"owner")
    private=dict(protocol="admetos.record.import.v1",grant=grant,**plan)
    require(get("record-import","sheets",new)==dict(importVersion=1,digest="sha256:"+sha256(compact(private)).hexdigest()),
            "import observation")
    file=path/"set.jsonl"
    logical=sha256()
    full=sha256()
    with file.open("rb") as f:
        first=next(f)
        require(first==compact(header)+b"\n" and header["orgId"]==org and header["kinds"]==[
            {"kind":"page","is":"document","schemaVersion":3,"live":7*width,"deleted":width}],"header")
        full.update(first)
        previous=""
        for n in range(8*width):
            line=next(f)
            logical.update(line)
            full.update(line)
            row=json.loads(line)
            name=row["subject"]
            require(previous<name and name.startswith("urn:admetos:sheets:page:") and len(name.split(":")[-1])==10,
                    "name ordering")
            previous=name
            require(home(org,name)>>(24-depth)==n%width,"writer sequence")
            content=None if n>=7*width else {"body":f"{n:08d}"+chr(97+n%26)*(192*1024-8)}
            data=dict(subject=name,value=content,version=2+n%31)
            require(line==compact(data)+b"\n","canonical bytes")
            require(get("record",new,name,grant["installationId"])==
                    dict(value=content,version=2+n%31,schemaVersion=3),"destination content")
        require(not f.read(1),"extra bytes")
    require(archive["digest"]=="sha256:"+full.hexdigest() and
            archive["recordsDigest"]=="sha256:"+logical.hexdigest(),"digest")
    db.close()
    return dict(bytes=file.stat().st_size,rows=8*width,deleted=width,values=7*width,writers=width)


if __name__=="__main__":
    print(json.dumps(check(Path(sys.argv[1]),int(sys.argv[2]),json.load(sys.stdin))))
