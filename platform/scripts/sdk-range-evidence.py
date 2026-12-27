"""Check the archived observations for agreement without rescanning any population.
Larger comparisons include the bindings selected by the independent implementation.
"""
from collections import Counter, defaultdict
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


def compare(name,label,n,repeat=None):
    stem=name+"-"+label+"-"
    raw=load(stem+"independent")
    out=raw["outcomes"]
    require(raw["experiment"]==1 and raw["records"]==n,stem+"population")
    if name not in ("growth","dense"):
        body=json.dumps(out,sort_keys=True,separators=(",",":")).encode()
        require(raw["digest"]==sha256(body).hexdigest(),stem+"digest")
    editions=[(22,""),(24,"")]
    if repeat:
        editions.append((repeat,"-repeat"))
    for node,suffix in editions:
        r=load(stem+"node"+str(node)+suffix)
        require(r["node"].startswith("v"+str(node)+".") and r["records"]==n and r["outcomes"]==out,stem+"results")
        if name=="ranges":
            require(r["checked"]==n and all(r[k]>0 for k in ("directoryMs","countMs","detailMs")),stem+"directory")
        if name=="range-peak":
            require(len(r["solveMs"])==len(out["plans"]) and r["orderMs"]>0,stem+"peak")
        if name in ("growth","dense"):
            metrics=r["observed"]
            require(len(metrics["planAndBindMs"])==len(out["windows"]) and metrics["rssKiB"]>0,stem+"growth")
    return out


def check_pages(label,n,reference):
    reports=[load(f"dense-{label}-node{v}") for v in (22,24)]
    stats=[]
    for r in reports:
        m=r["observed"]
        s=m["stats"]
        pages=-(-n//4096)
        require(r["mode"]=="dense" and not s["failed"] and s["pages"]==pages and s["pageSize"]==4096 and
                s["directoryBytes"]==8+40*pages and s["cacheLimitBytes"]==8<<20 and
                s["cachedBytes"]<=min(8*n,s["cacheLimitBytes"]) and s["cachedPages"]<=min(pages,256) and
                s["hits"]>0 and 0<s["rereads"]==m["readPages"]-pages and
                len(m["builds"])==1 and 0<m["builds"][0]<m["elapsedMs"],"page bounds")
        stats.append(s)
    require(stats[0]==stats[1],"page accesses")
    dense=compare("dense",label,n)
    require(dense["histogram"]==reference["histogram"] and len(bytes.fromhex(dense["weights"]))==32 and
            n<=dense["units"]<=254*n and 0<dense["homesInDetail"]<=dense["recordsInDetail"]<=n,"dense census")
    a,b,*windows=dense["windows"]
    optimum={}
    for k,r in zip((4096,4097),(a,b)):
        require(r["weighted"] and 0<=r["internal"]<r["positions"]==r["maxPositions"]==k and
                r["peak"]*k>=dense["units"] and r["runs"]==n,"dense peak")
        optimum[k,True]=r["peak"]
    require(a["peak"]>=b["peak"] and all(c["runs"]==n and c["weighted"] for c in windows),"dense pricing")
    baseline=windows[0]["peak"]
    configs=check_movement(windows,n,optimum,{True:baseline},{(k,True) for k in (4096,4097,4608)})
    require(configs[4097,True][-1]["peak"]<baseline and
            configs[4608,True][-1]["peak"]<configs[4097,True][-1]["peak"],"dense growth")
    return dict(units=dense["units"],peak4096=a["peak"],peak4097=b["peak"],deployedPeak=baseline,
                growthWindows=len(windows),additional512=configs[4608,True][-1],access=stats[0])


def reuse():
    controls=load("growth-billion-independent")["outcomes"]
    digest=sha256(json.dumps(controls,separators=(",",":")).encode()).hexdigest()
    windows=controls["windows"]
    # Before coalescing, the generator emits one run per hot record plus
    # one for each contiguous cold segment. The uniform sample has one.
    hot_runs=(10**6+(windows[-1]["runs"]+1)//2)
    reads=sum(hot_runs if w["weighted"] else 1 for w in windows)
    processes=0
    for v,suffix in ((22,""),(24,""),(22,"-repeat"),(24,"-repeat")):
        r=load(f"growth-reuse-node{v}{suffix}")
        require(r["records"]==10**9 and r["node"].startswith(f"v{v}.") and
                r["digest"]==digest and r["histogram"]==controls["histogram"] and
                r["decisions"]==len(windows)==54,"reuse reference")
        require([t["mode"] for t in r["trials"]]==["single","reuse","reuse","single"],"trial order")
        for trial in r["trials"]:
            processes+=1
            single=trial["mode"]=="single"
            price=trial["buildMs"]
            require(trial["sourceScans"]==(len(windows) if single else 2) and
                    trial["runReads"]==(reads if single else 1+hot_runs) and
                    (price is None if single else price>0) and
                    trial["elapsedMs"]>=trial["planMs"]+trial["bindMs"]+(price or 0) and
                    min(trial["rssKiB"],trial["planMs"],trial["bindMs"])>0,"reuse measurements")
    return dict(processes=processes,decisions=len(windows),freshReadRuns=reads,reusedReadRuns=1+hot_runs)


def census(label,n):
    small=n==10**6
    survey=compare("ranges",label,n,None if small else 22)
    prices=compare("range-peak",label,n,None if small else 24)
    retained=compare("growth",label,n)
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
    baseline={w:survey["prefix"]["demand" if w else "counts"]["max"] for w in (False,True)}
    expected={(k,w) for k in (4096,4097,4112,4608,8192) for w in (False,True)}
    configs=check_movement(retained["windows"],n,optimum,baseline,expected)
    return dict(profiles=n,sharedHome=home,localRecords=top["records"],thresholds=len(optimum),
                weightedPeak4096=optimum[4096,True],growthWindows=len(retained["windows"]),
                weightedFirstSplit=configs[4097,True][-1],weightedAdditional512=configs[4608,True][-1],
                dense=check_pages(label,n,retained))


def check_movement(windows,n,optimum,baselines,expected):
    configs=defaultdict(list)
    for choice in windows:
        k,w=choice["maxPositions"],choice["weighted"]
        peak=choice["peak"]
        require((k,w) not in optimum or peak>=optimum[k,w],"retained cost")
        baseline=baselines[w]
        added=choice["positions"]-4096
        moved=choice["affectedRecords"]
        require(0<=choice["internal"]<=added<=k-4096 and
                0<=choice["affectedPositions"]<=min(added,moved) and moved<=choice["maxAffectedRecords"]<=n and
                moved<=int(choice["recordCopies"])<=moved*choice["maxDepth"] and
                choice["fixedSplits"]==0 and 0<=choice["byOrderedPosition"]<=n,"movement")
        require((peak==baseline)==(not moved)==(not added) and peak<=baseline and
                choice["rejected"] in ("record","positions","movement"),"retained peak")
        configs[k,w].append(choice)
    require(set(configs)==expected,"migration cases")
    for rows in configs.values():
        price=rows[-1]["peak"]
        first=rows[-1]["affectedRecords"]
        budgets=[r["maxAffectedRecords"] for r in rows]
        require(budgets==sorted({0,n//1000,n//100,first,max(0,first-1),n}),"movement controls")
        require([r["peak"] for r in rows]==sorted((r["peak"] for r in rows),reverse=True) and
                all((r["peak"]==price)==(r["maxAffectedRecords"]>=first) for r in rows),"budget boundary")
    return configs


def archive_size(name,depth):
    result=both("archive-size-"+name)
    facts=result["outcomes"]
    width=2**depth
    raw=192*1024
    n=8*width
    present=7*width
    require(result["experiment"]==1 and result["platform"]=="linux" and result["arch"]=="x64" and
            result["sdk"]=="0.9.0" and facts["depth"]==depth and facts["rows"]==n and
            facts["field"]==raw and facts["raw"]==present*raw and facts["firstFields"]==width*raw and
            facts["passes"]==5 and facts["byteCeiling"] is True and n<=facts["candidates"]<=10**10 and
            facts["reads"]==dict(keys=n,values=n,peakHeads=width),"size controls "+name)
    file=facts["archive"]
    header=dict(archiveVersion=1,appId="sheets",orgId="org_original",snapshotId="size-1",
                kinds=[{"kind":"page","is":"document","schemaVersion":3,"live":present,"deleted":width}])
    def length(row):
        return len(json.dumps(row,sort_keys=True,separators=(",",":")).encode())+1
    # The generated identifiers have ten ASCII digits. Bodies are printable ASCII without escapes.
    size=length(header)+present*raw+sum(length(dict(subject="urn:admetos:sheets:page:0000000000",
        version=2+i%31,value=dict(body="") if i<present else None)) for i in range(n))
    require(file["inventory"]==header and file["bytes"]==size and
            facts["independent"]==dict(bytes=size,rows=n,deleted=width,values=present,writers=width) and
            all(file[k].startswith("sha256:") and len(bytes.fromhex(file[k][7:]))==32
                for k in ("digest","recordsDigest")),"stream accounting "+name)
    memory=[]
    for ver in (22,24):
        o=load("archive-size-"+name+"-node"+str(ver))["observed"]
        rows=o["measurements"]
        stages=["start","seeded"]
        for step in ("inspected","exported","verified","committed","reopened"):
            stages.extend("row-"+str(i) for i in range(512,n+1,512))
            stages.append(step)
        peak=o["maxRSSKiB"]
        heap=o["heapLimit"]
        require([x["stage"] for x in rows]==stages+["confirmed"] and
                all(0<x["heapUsed"]<=heap and x["external"]>0 and 0<x["rss"]<=1024*x["maxRSSKiB"]
                    for x in rows) and [r["maxRSSKiB"] for r in rows]==sorted(r["maxRSSKiB"] for r in rows)
                and rows[-1]["maxRSSKiB"]<=peak,"memory observations "+name)
        if depth:
            require(peak*1024<size and heap<raw*width,"archive working set")
        memory.append(dict(node=ver,maxRSSKiB=peak,heapLimit=heap))
    return dict(writers=width,rows=n,bytes=size,firstFields=width*raw,memory=memory)


def archive():
    sample=load("ranges-billion-independent")["outcomes"]["mostPopulated"]
    observed=both("archive-move")["outcomes"]
    copied=observed.pop("archive")
    require(observed==both("growth-move")["outcomes"] and copied["writers"]==[1,8],"archive physical cut")
    subjects=sorted("urn:admetos:demo:profile:"+str(i) for i in sample["ids"])
    homes={HOME("org_example2",urn) for urn in subjects}
    require(len(subjects)==104 and all(HOME("org_example1",s)==sample["home"] for s in subjects),"archive source")
    require(len(homes)==copied["homeCount"]==104 and
            len({n>>12 for n in homes})==copied["prefixCount"]==101,"archive destination")
    groups=[]
    for depth,occupied,peak in [(0,1,104),(4,16,10),(8,82,3),(12,101,2),(16,104,1),(24,104,1)]:
        sizes=Counter(n>>(24-depth) for n in homes)
        require(len(sizes)==occupied and max(sizes.values())==peak,"transfer cell counts")
        groups.append(dict(depth=depth,occupied=occupied,peak=peak))
    def line(value):
        return (json.dumps(value,sort_keys=True,separators=(",",":"))+"\n").encode()
    def digest(value):
        return "sha256:"+sha256(value).hexdigest()
    inventory=dict(archiveVersion=1,appId="demo",orgId="org_example1",snapshotId="population-104",
                   kinds=[{"kind":"profile","is":"document","schemaVersion":1,"live":104,"deleted":0}])
    rows=b"".join(line(dict(subject=s,version=1,value=dict(title=f"Profile {i}"))) for i,s in enumerate(subjects))
    content=line(inventory)+rows
    require(copied["archive"]==dict(inventory=inventory,bytes=len(content),digest=digest(content),
                                    recordsDigest=digest(rows)),"archive content")
    require(copied["checked"]==dict(rows=107,profiles=104,importedAccess=0,importedOperations=0,events=0) and
            copied["reads"]==copied["absent"]==104 and copied["oldWorkspace"]==copied["unadmitted"]==2,
            "logical import")
    require(copied["stops"]==[dict(phase=p,copied=n,committed=m>1,rows=m)
            for p,n,m in [("copy",51,1),("before",104,1),("after",104,107)]],"import interruptions")
    return dict(records=104,bytes=len(content),writers=copied["writers"],homes=len(homes),prefixes=101,
                groups=groups,observed=[r["rows"] for r in copied["stops"]],
                streams=[archive_size("one",0),archive_size("wide",9)])


def reunification():
    fixed=both("contraction")["outcomes"]
    priced=both("contraction-plan")["outcomes"]
    operations=fixed.pop("contraction")
    quote=priced.pop("contraction")
    prices=quote.pop("prices")
    sequence=quote["steps"]
    require(fixed==priced and fixed["remaining"]==108 and fixed["served"]==[104] and
            all(fixed[k]==104 for k in ("records","verified","otherActorMisses","replayed","retired","delivered")),
            "post-contraction delivery")
    require(operations["files"]==quote["files"] and operations["stops"]==quote["stops"] and
            [r["committed"] for r in quote["stops"]]==[False]*3+[True] and
            [r["target"] for r in quote["stops"]]==[0]*3+[367] and
            [r["copied"] for r in quote["stops"]]==[110,367,367,367],"stop and recover")
    actual=quote["files"]
    require(actual["checks"]==actual["emptyFiles"]+actual["files"]==29 and actual["witnesses"]==14 and
            actual["joins"]==len(sequence)==7 and actual["sourceRows"]==367,"writer files")
    for steps in (operations["steps"],sequence):
        require([s["active"] for s in steps]==list(range(7,0,-1)) and
                sum(s["targetBytes"] for s in steps)==actual["bytesCopied"] and
                sum(s["sourceBytes"] for s in steps)==actual["inputBytes"] and
                sum(s["records"] for s in steps)==actual["recordsCopied"]==312 and
                sum(s["target"] for s in steps)==actual["rowsCopied"]==1113 and
                sum(s["left"]+s["right"] for s in steps)==actual["inputRows"]==1134,"movement")
        for row in steps:
            require(row["target"]+row["shared"]==row["left"]+row["right"] and
                    row["sourceBytes"]==row["targetBytes"]+row["sharedBytes"],"one consolidation")
    require(prices["refresh"]==316 and len(prices["cases"])==8 and
            sequence==sorted(sequence,key=lambda s:s["targetBytes"]),"price order")
    pending={(i,i+1) for i in range(8)}
    for (a,m,b),row in zip(prices["spans"],sequence,strict=True):
        require((a,m) in pending and (m,b) in pending and row["records"]==13*(b-a),"planned children")
        pending.difference_update(((a,m),(m,b)))
        pending.add((a,b))
    require(pending=={(0,8)},"planned final writer")
    for policy in prices["cases"]:
        count=8-policy["after"]
        chosen=sequence[:count]
        paid=sum(s["targetBytes"] for s in chosen)
        undo=sum(s["sourceBytes"] for s in chosen)
        saving=count*prices["refresh"]
        require(paid==policy["copiedBytes"]<=policy["budget"] and undo==policy["reverse"] and
                saving==policy["avoidedPerRefresh"] and
                policy["recordCopies"]==sum(s["records"] for s in chosen) and
                policy["savedSharedBytes"]==sum(s["sharedBytes"] for s in chosen) and
                policy["savedSharedRows"]==3*count and
                all(s["records"]<=policy["maxUnits"] for s in chosen),"budget quote")
        require((not saving and policy["recoverAfter"] is None and policy["withReturn"] is None) or
                (saving and policy["recoverAfter"]==-(-paid//saving) and policy["withReturn"]==-(-(paid+undo)//saving)),
                "refresh horizon")
        if count<len(sequence):
            blocked=sequence[count]
            require(paid+blocked["targetBytes"]>policy["budget"] or blocked["records"]>policy["maxUnits"],"next price")
    tree=both("contraction-orders")["outcomes"]
    grid=tree["grid"]
    require(tree["home"]==priced["home"] and tree["totals"]=={
        k:sum(r[k] for r in grid) for k in tree["totals"]} and tree["totals"]["orders"]==5913,"cut count")
    for r in grid:
        require(sum(r["options"].values())==r["frontiers"] and sum(int(k)*v for k,v in r["options"].items())==r["siblings"]
                and r["siblings"]<=r["adjacent"] and r["visible_cuts"]==2**(r["n"]-1),"possible choices")
    effort=both("contraction-prices")
    require(effort["totals"]=={k:sum(r[k] for r in effort["grid"]) for k in effort["totals"]} and
            effort["totals"]["reviews"]==172440 and effort["totals"]["checks"]==1359020,"budget table")
    for r in effort["grid"]:
        require(r["verifiedSteps"]+r["reviews"]==r["targets"] and
                r["checks"]==2*r["breakpoints"]-r["reviews"],"affordability")
    for node in (22,24):
        depth=load("contraction-depth-node"+str(node))["outcomes"]
        require(depth==dict(positions=65536,depth=65535,decisions=131070,reports=196605,identities=196606,
                            before=65536,available=1,after=1,checked=262144,bindingsRead=327677),"deep tree")
    profiles={}
    for kind in ("million","billion"):
        prefix="contraction-"+kind+"-"
        independent=load(prefix+"independent")["outcomes"]
        previous=load("growth-"+kind+"-independent")
        profiles[kind]={}
        for shape in ("balanced","chain"):
            ref=independent[shape]
            for node in (22,24):
                sdk=load(prefix+shape+"-node"+str(node))
                require(sdk["outcomes"]==ref and sdk["shape"]==shape and
                        sdk["node"].startswith("v"+str(node)+"."),"recovery comparison")
            require(ref["total"]==previous["records"] and ref["histogram"]==previous["outcomes"]["histogram"] and
                    ref["hotRankDigestById"]==previous["outcomes"]["hotRankDigestById"] and
                    ref["units"]==ref["total"]+ref["extra"]*(ref["total"]//1000),"same population")
            for case,p in ref["profiles"].items():
                require(p["after"]+p["steps"]==65536 and p["copiedRows"]==p["recordCopies"]+p["steps"]*ref["shared"] and
                        p["copiedBytes"]==p["recordCopies"]*ref["unit"]+p["savedSharedBytes"] and
                        p["savedSharedBytes"]==ref["common"]*p["steps"] and
                        p["savedSharedRows"]==ref["shared"]*p["steps"],"work")
                if case=="onePass":
                    ceiling=ref["total"]*ref["unit"]+65536*ref["common"]
                    require(p["copiedBytes"]<=ceiling<p["copiedBytes"]+p["nextBytes"],"budget")
            outcomes=ref["profiles"]
            profiles[kind][shape]=dict(copies=outcomes["all"]["recordCopies"],remaining=outcomes["onePass"]["after"])
            require(outcomes["all"]["after"]==1 and outcomes["leave4096"]["after"]==4096 and
                    (shape!="balanced" or outcomes["all"]["recordCopies"]==16*ref["total"]),"full return")
    return dict(tree["totals"],checks=effort["totals"]["checks"],depth=depth["depth"],
                files=actual["checks"],bytesCopied=actual["bytesCopied"],**profiles)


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
                reuse=reuse(),contraction=reunification(),archive=archive(),**populations)


if __name__=="__main__":
    print(json.dumps(review(),indent=2))
