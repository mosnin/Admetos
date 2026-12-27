"""Check the archived observations for agreement without rescanning any population.
Larger comparisons include the bindings selected by the independent implementation.
"""
from collections import defaultdict
from hashlib import sha256
import json
from pathlib import Path
import runpy

HERE=Path(__file__).resolve().parent
HOME=runpy.run_path(str(HERE/"geometry-vectors.py"))["home"]
BASE=HERE.parent/"docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE=HERE.parent/"architecture/evidence"


def require(ok,reason):
    if not ok:
        raise ValueError(reason)


def load(name):
    return json.loads((BASE/(name+".json")).read_text())


def both(name):
    results=[]
    for node in (22,24):
        r=load(name+"-node"+str(node))
        require(r.pop("node").startswith("v"+str(node)+"."),name)
        r.pop("observed",None)
        results.append(r)
    require(results[0]==results[1],name+" runtimes")
    return results[0]


def compare(name,label,n,nodes):
    stem=name+"-"+label+"-"
    raw=load(stem+"independent")
    out=raw["outcomes"]
    require(raw["experiment"]==1 and raw["records"]==n,stem+"population")
    if name!="growth":
        body=json.dumps(out,sort_keys=True,separators=(",",":")).encode()
        require(raw["digest"]==sha256(body).hexdigest(),stem+"digest")
    for node in nodes:
        r=load(stem+"node"+str(node))
        require(r["node"].startswith("v"+str(node)+".") and r["records"]==n and r["outcomes"]==out,stem+"results")
        if name=="ranges":
            require(r["checked"]==n and all(r[k]>0 for k in ("directoryMs","countMs","detailMs")),stem+"directory")
        if name=="range-peak":
            require(len(r["solveMs"])==len(out["plans"]) and r["orderMs"]>0,stem+"peak")
        if name=="growth":
            metrics=r["observed"]
            require(len(metrics["planAndBindMs"])==len(out["windows"]) and metrics["rssKiB"]>0,stem+"growth")
    return out


def census(label,n):
    small=n==10**6
    survey=compare("ranges",label,n,[22,24] if small else [22])
    prices=compare("range-peak",label,n,[22,24] if small else [24])
    retained=compare("growth",label,n,[22,24])
    for field in ("hotRankDigest","hotRankDigestById"):
        require(prices[field]==retained[field],field)
    require(survey["histogram"]==prices["histogram"]==retained["histogram"],"input sample")
    if not small:
        require(prices["histogram"]==load("geometry-crosscheck")["matches"]["billionHomes"],"original census")
    top=survey["mostPopulated"]
    home=top["home"]
    require(top["records"]==top["oldPeak"]==sum(top["sizes"])==len(set(top["ids"])),"local conservation")
    require(top["ids"]==sorted(top["ids"],key=str) and all(
            HOME("org_example1","urn:admetos:demo:profile:"+str(i))==home for i in top["ids"]),"shared home")
    demand=n+8990*(n//1000)

    def placement(r,k):
        require(0<=r["internal"]<r["positions"]<=k,"directory size")
        for key,total in (("counts",n),("demand",demand)):
            p=r[key]
            require(p["total"]==total and 0<p["min"]<=p["max"] and
                    p["min"]*r["positions"]<=total<=p["max"]*r["positions"],"load conservation")

    optimum={}
    for p in prices["plans"]:
        k,w=p["groups"],p["weighted"]
        placement(p,k)
        peak=p["peak"]
        bad=p["rejected"]
        require(peak==p["demand" if w else "counts"]["max"] and peak>=p["lowerBound"] and
                bad["limit"]==peak-1 and bad["covered"]["records"]<n and
                (bad["positions"]==k or bad["nextWeight"]>bad["limit"]),"threshold")
        require(p["runs"]==((2001 if small else 1998043) if w else 1),"coalescing")
        optimum[k,w]=peak
    require(set(optimum)=={(1,False),(5,True),(4096,False),(4097,False),(4096,True),(4097,True)},"peak cases")
    for p in survey["plans"]:
        k,w=p["groups"],p["weighted"]
        for side in ("whole","exact"):
            r=p[side]
            placement(r,k)
            require(r["demand" if w else "counts"]["max"]>=optimum[k,w],"minimum peak")
        require(p["exact"]["maximumError"]<=p["whole"]["maximumError"],"target distance")
        if not w:
            counts=p["exact"]["counts"]
            require(counts["max"]==-(-n//k) and counts["min"]==n//k,"unit balance")
    configs=defaultdict(list)
    for choice in retained["windows"]:
        k,w=choice["maxPositions"],choice["weighted"]
        peak=choice["peak"]
        require((k,w) not in optimum or peak>=optimum[k,w],"retained cost")
        baseline=survey["prefix"]["demand" if w else "counts"]["max"]
        added=choice["positions"]-4096
        moved=choice["affectedRecords"]
        require(0<=choice["internal"]<=added<=k-4096 and
                0<=choice["affectedPositions"]<=min(added,moved) and moved<=choice["maxAffectedRecords"]<=n and
                moved<=int(choice["recordCopies"])<=moved*choice["maxDepth"] and
                choice["fixedSplits"]==0 and 0<=choice["byOrderedPosition"]<=n,"movement")
        require((peak==baseline)==(not moved)==(not added) and peak<=baseline and
                choice["rejected"] in ("record","positions","movement"),"retained peak")
        configs[k,w].append(choice)
    require(set(configs)=={(k,w) for k in (4096,4097,4112,4608,8192) for w in (False,True)},"migration cases")
    for rows in configs.values():
        price=rows[-1]["peak"]
        first=rows[-1]["affectedRecords"]
        budgets=[r["maxAffectedRecords"] for r in rows]
        require(budgets==sorted({0,n//1000,n//100,first,max(0,first-1),n}),"movement controls")
        require([r["peak"] for r in rows]==sorted((r["peak"] for r in rows),reverse=True) and
                all((r["peak"]==price)==(r["maxAffectedRecords"]>=first) for r in rows),"budget boundary")
    return dict(profiles=n,sharedHome=home,localRecords=top["records"],thresholds=len(optimum),
                weightedPeak4096=optimum[4096,True],growthWindows=len(retained["windows"]),
                weightedFirstSplit=configs[4097,True][-1],weightedAdditional512=configs[4608,True][-1])


def review():
    cuts,prices=load("range-cuts"),load("range-peak-cuts")
    cert=prices.pop("certificate")
    require(cuts==prices and cuts["populations"]==sum(4**i for i in range(1,8)) and
            cuts["improved"]+cuts["regressed"]+cuts["tied"]==cuts["cases"]==8*cuts["populations"] and
            cert["checked"]==cuts["cases"] and cert["maximumReduction"]==cuts["peakGap"],"cut grid")
    for case in ("firstGap","largestGap","firstRegression"):
        data=cuts[case]
        require(sum(data["values"])==sum(data["whole"])==sum(data["exact"])==sum(data["optimum"]) and
                max(data["optimum"])<max(data["exact"]),"counterexample")
    pressure=both("range-pressure")["grid"]
    require(pressure["initial"]==pressure["workspaceRefusal"]+pressure["exceedsOldWithoutRange"]+pressure["legal"]
            and pressure["adopt"]+pressure["hold"]==pressure["changes"]==64*pressure["legal"] and
            pressure["falseAdoptOldCounts"]>0 and pressure["falseHoldOldCounts"]>0,"live limits")
    before=both("growth-cuts")["grid"]
    check=both("growth-order")
    grid,order=check["grid"],check["order"]
    require(before==dict(grid,copies=order["medianCopies"]) and
            order["chosenCopies"]==grid["copies"]<before["copies"] and order["fewerCopies"]>0 and
            grid["windows"]==grid["record"]+grid["positions"]+grid["movement"]==106095,"growth grid")
    large=both("growth-size")
    n=large["records"]
    require(n==2**53-1 and [t["k"] for t in large["outcomes"]]==[1,3,513,32769,65279,65280,65536],"limits")
    for t in large["outcomes"]:
        k=t["k"]
        h=(k-1).bit_length()
        cap=-(-n//k)
        require(t["peak"]==cap and t["maxDepth"]==h and
                int(t["recordCopies"])==n*h-cap*(2**h-k) and (t["fixedSplits"]==0)==(2**h-k<=256),
                "large plan price")
    files=both("range-files")["outcomes"]
    growth=both("growth-move")["outcomes"]
    change=growth.pop("growth")
    rows=growth["files"].pop("committedRows")
    records=growth["files"].pop("committedRecords")
    require(files==growth and rows==change["committedCopies"]==1134 and
            int(change["recordCopies"])==records==change["maxDepth"]*change["affectedRecords"]==312 and
            change["unchanged"]==416 and change["heldAt"]==103 and change["steps"]==files["decisions"]==7,
            "physical schedule")
    require(files["records"]==files["whole"]==sum(files["served"])==files["verified"]==files["otherActorMisses"]
            ==files["replayed"]==files["retired"]==files["delivered"]==104 and
            files["served"]==files["files"]["leaves"]==[files["rangePeak"]]*8 and
            [r["committed"] for r in files["stops"]]==[False,False,True] and
            [r["parentRows"] for r in files["stops"]]==[367,367,0] and
            files["files"]["checks"]==19,"writer evidence")
    populations={name:census(name,n) for name,n in (("million",10**6),("billion",10**9))}
    require(populations["billion"]["sharedHome"]==files["home"] and
            populations["billion"]["localRecords"]==files["records"],"physical sample")
    return dict(cases=cuts["cases"],minimumPeakChecks=cert["checked"],liveChanges=pressure["changes"],
                installationWindows=grid["windows"],copiesSaved=before["copies"]-grid["copies"],
                jointFilesChecked=files["files"]["checks"],recordsCopied=records,committedRowCopies=rows,
                **populations)


if __name__=="__main__":
    print(json.dumps(review(),indent=2))
