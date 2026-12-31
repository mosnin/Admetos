"""Replay installed interval decisions offline. Defaults to the small grids.
For population trials provide a fresh output directory outside the kit.
For the separate Linux archive trial use --scale archive with at least 3 GiB of temporary space.
The billion trial repeats several whole censuses and can take hours.
"""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import sys

HERE=Path(__file__).resolve().parent
EVIDENCE=HERE.parent/"docs/sdk/v1/evidence"
if not EVIDENCE.is_dir():
    EVIDENCE=HERE.parent/"architecture/evidence"


def require(ok,message):
    if not ok:
        raise ValueError(message)


def load(path):
    return json.loads(path.read_bytes())


def run(args,dest=None):
    print("+",*[str(x) for x in args],flush=True)
    if dest is None:
        subprocess.run(args,check=True)
    else:
        with dest.open("xb") as f:
            subprocess.run(args,stdout=f,check=True)
        return load(dest)


def node(script,project,*rest):
    return ["node",HERE/("sdk-"+script+".mjs"),project,*rest]


def python(script,*rest):
    return [sys.executable,"-IBS",HERE/("sdk-"+script+".py"),*rest]


def archive(project,work,wide):
    require(sys.platform=="linux","The record file replay requires Linux")
    size="wide" if wide else "one"
    case="archive-size-"+size
    command=node("range-archive-size",project)
    command[1:1]=["--max-old-space-size=48","--max-semi-space-size=4"]
    if wide:
        command.append("--wide")
    observed=run(command,work/(case+".json"))
    require(observed["outcomes"]==load(EVIDENCE/(case+"-node22.json"))["outcomes"],case+" replay")


def small(project,work):
    run(python("intervals"))
    for script,reference,options in [
        ("range-cuts","range-peak-cuts",["--peak"]),
        ("range-cuts","range-peak-cuts",["--pages"]),
        ("growth-cuts","growth-order-node22",[]),
        ("growth-cuts","growth-order-node22",["--pages"]),
        ("range-pressure","range-pressure-node22",[]),
        ("growth-size","growth-size-node22",[]),
        ("range-contraction","contraction-orders-node22",[]),
        ("range-price","contraction-prices-node22",["--small"]),
    ]:
        run(node(script,project,*options,"--check",EVIDENCE/(reference+".json")))
    if sys.platform=="linux":
        archive(project,work,False)
        # Stop only temporary child processes spawned by these synthetic fixtures.
        for case, options in [("growth-move",[]),("contraction",["--join"]),("contraction-plan",["--plan"]),
                              ("archive-move",["--archive"])]:
            observed=run(node("range-move",project,*options),work/(case+".json"))
            require(observed["outcomes"]==load(EVIDENCE/(case+"-node22.json"))["outcomes"],case+" replay")
    else:
        print("Skipping archive and forced-stop exercises, which requires Linux.")


def population(project,work,scale,workers):
    require(shutil.which("g++"),"Use a compiler with C++17 support for population trials")
    extra=["--billion"] if scale=="billion" else []

    def reference(label):
        return EVIDENCE/f"{label}-{scale}-independent.json"

    for label,verify in [("ranges",["--verify-all"]),("range-peak",[])]:
        output=work/(label+".json")
        observed=run(node(label,project,*extra,*verify,f"--workers={workers}"),output)
        require(observed["outcomes"]==load(reference(label))["outcomes"],label+" archive")
        if verify:
            require(observed["checked"]==observed["records"],"directory census")
        run(python(label+"-recount",*extra,output,reference(label)),work/f"{label}-recount.json")

    for label,modes in [("growth",["single","reuse"]),("dense",["dense"])]:
        folder=work/label
        calculation=work/f"{label}-recount.json"
        observed=run(python(label+"-recount","--inputs",folder,*extra,"--check",reference(label)),calculation)
        for mode in modes:
            options=[] if mode=="single" else ["--"+mode]
            result=run(node("growth",project,folder,*options),work/f"{mode}.json")
            require(result["records"]==observed["records"] and result["mode"]==mode and
                    result["outcomes"]==observed["outcomes"],mode+" migration")
        if label=="growth":
            replay=run(node("growth-compare",project,folder,calculation),work/"repeated.json")
            require(replay["decisions"]==len(observed["outcomes"]["windows"]),"repeated windows")
            price=reference("contraction")
            captures=[]
            for shape,options in [("balanced",[]),("chain",["--chain"])]:
                target=work/("return-"+shape+".json")
                run(node("range-shrink",project,folder,*options),target)
                captures.append(target)
            run(python("range-shrink","--inputs",folder,"--check",price,"--compare",*captures),
                work/"return-recount.json")


if __name__=="__main__":
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument("project",nargs="?",type=Path,default=HERE.parent/"field-notes")
    p.add_argument("--scale",choices=["small","archive","million","billion"],default="small")
    p.add_argument("--output",type=Path,help="New directory. Required for population trials.")
    p.add_argument("--workers",type=int,choices=range(1,9),default=2)
    args=p.parse_args()
    app=args.project.resolve()
    require((app/"node_modules/@admetos/sdk/package.json").is_file(),"Install the kit's field-notes project first")
    require(shutil.which("node"),"Node 22.24 or Node 24 required")
    population_trial=args.scale in ("million","billion")
    if population_trial and not args.output:
        p.error("population trials require --output")
    def replay(dest):
        if population_trial:
            population(app,dest,args.scale,args.workers)
        elif args.scale=="archive":
            archive(app,dest,True)
        else:
            small(app,dest)

    if args.output:
        dest=args.output.resolve()
        dest.mkdir()
        replay(dest)
    else:
        from tempfile import TemporaryDirectory
        with TemporaryDirectory() as tmp:
            replay(Path(tmp))
    print("Passed",args.scale,"interval replay.")
