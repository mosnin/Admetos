"""Reconcile the archived principal and record counts without repeating placement."""
from pathlib import Path
import json

BASE=Path(__file__).resolve().parent.parent/"docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE=Path(__file__).resolve().parent.parent/"architecture/evidence"


def load(name):
    return json.loads((BASE/(name+".json")).read_text())


def require(ok,reason):
    if not ok:
        raise ValueError("locality: "+reason)


def review():
    original=load("geometry-crosscheck")["matches"]
    results={}
    for label,n in (("five",5),("million",10**6),("billion",10**9)):
        stem="locality-"+label+"-"
        ref=load(stem+"independent")
        r=ref["result"]
        require(ref["experiment"]==1 and ref["profiles"]==n,"population")
        require(ref["controls"]==dict(binary=528,cases=533,beatsGreedy=142,beatsIdentity=335,invalid=3),"finite check")
        for major in (22,24):
            report=load(stem+"node"+str(major))
            require(report["node"].startswith("v"+str(major)+".") and
                    all(report[k]==ref[k] for k in ("experiment","profiles","result")), "runtime")
            cost=report["observed"]
            require(cost["elapsedMs"]>=cost["countMs"]>0 and cost["peakKiB"]>0,"resource measurement")
        if label!="five":
            require(r["profiles"]["digest"]==original[label+"Groups"],"original record marginal")
        for key in ("profiles","people","agents","personal","delegated"):
            bins=4096 if key=="profiles" else 2**24
            count=(n+99)//100 if key=="agents" else n
            h=r[key]
            require(len(bytes.fromhex(h["digest"]))==32 and h["total"]==count,"histogram")
            require(0<=h["smallest"]<=count/bins<=h["largest"]<=count and
                    int(h["empty"]==0)==int(h["smallest"]>0) and
                    0<bins-h["empty"]<=min(count,bins) and count<=(bins-h["empty"])*h["largest"],"occupancy")
        x,y=r["people"],r["agents"]
        require(max(x["largest"],y["largest"])<=r["peak"]<=x["largest"]+y["largest"] and
                max(0,2**24-x["empty"]-y["empty"])<=r["sharedHomes"]<=2**24-max(x["empty"],y["empty"]),"shared")
        reduced=[]
        previous={}
        for cut,plan,depth in zip(r["cuts"],ref["assignments"],[12,9,6,2,0],strict=True):
            require(cut["depth"]==plan["depth"]==depth,"depth")
            k=2**depth
            for key in ("personal","delegated","total"):
                z=cut[key]
                count=n*(2 if key=="total" else 1)
                require(0<z["links"]<=min(k*k,count) and count<=z["links"]*z["peak"] and
                        z["peak"]<=min(z["maxFrom"],z["maxTo"]) and
                        z["diagonal"]<=z["bound"]==min(z["rowBound"],z["columnBound"])<=count,"paired counts")
                require(max(z["rowBound"],z["columnBound"])<=min(count,k*z["peak"]) and
                        count<=k*min(z["maxFrom"],z["maxTo"]),"margins")
                if depth==12 and key!="total":
                    require(z["peak"]==r[key]["largest"] and z["links"]==k*k-r[key]["empty"] and
                            z["maxTo"]==r["profiles"]["largest"],"finest")
                if key in previous:
                    before=previous[key]
                    require(before["links"]>=z["links"] and all(z[j]>=before[j] for j in
                            ("peak","maxFrom","maxTo","diagonal")),"fold")
                previous[key]=z
            p,a,t=cut["personal"],cut["delegated"],cut["total"]
            require(p["maxTo"]==a["maxTo"] and 2*p["maxTo"]==t["maxTo"] and
                    p["diagonal"]+a["diagonal"]==t["diagonal"] and
                    max(p["links"],a["links"])<=t["links"]<=p["links"]+a["links"],"overlap")
            moved=plan["moved"]
            require(plan["identity"]==t["diagonal"] and max(t["diagonal"],plan["greedy"])<=plan["optimum"]<=t["bound"]
                    and plan["score"]==plan["optimum"]*(k+1)+k-moved,"assignment")
            require(len(bytes.fromhex(plan["proof"]))==32 and 0<=plan["cycles"]*2<=moved<=k and
                    (moved==0)==(plan["cycles"]==0)==(plan["identity"]==plan["optimum"]) and
                    plan["steps"]==moved+plan["cycles"],"transition")
            if depth==0:
                require(t["links"]==1 and t["diagonal"]==2*n,"root")
            reduced.append(dict(groups=k,links=t["links"],identity=t["diagonal"],local=plan["optimum"],
                                moved=moved,steps=plan["steps"]))
        results[label]=dict(people=n,agents=y["total"],sharedHomes=r["sharedHomes"],peak=r["peak"],cuts=reduced)
    return results


if __name__=="__main__":
    print(json.dumps(review(),indent=2))
