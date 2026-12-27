"""Recount the simple catalogs from the retained product observations."""
from collections import Counter
import json
from pathlib import Path

BASE = Path(__file__).resolve().parent.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = Path(__file__).resolve().parent.parent / "architecture/evidence"

# The denominators are product contracts at the recorded revision. A new
# release may change them. Replay before updating the expected observations.
# name: (manifest tools, tools in the selected view, open inputs, differing hints).
CASES = {
    "drive": (21,21,0,10), "cards": (4,4,0,4), "candor": (18,18,0,5),
    "messaging-person": (2,0,0,0), "messaging-read": (2,1,0,0), "messaging-both": (2,2,0,1),
    "research-none": (8,0,0,0), "research-read": (8,4,4,4), "research-all": (8,8,8,8),
    "jobdesk": (1,1,0,0), "fieldnotes": (3,3,0,0),
}


def require(ok,reason):
    if not ok:
        raise ValueError(reason)


def review():
    a,b = [json.loads((BASE / f"adoption-node{v}.json").read_text()) for v in (22,24)]
    require(a.pop("node").startswith("v22.") and b.pop("node").startswith("v24."), "runtimes")
    require(a == b and a["experiment"] == 1, "runtime disagreement")
    require(list(CASES) == [r["name"] for r in a["trials"]], "inventory order")
    seen = set()
    totals = Counter()
    for r in a["trials"]:
        name = r["name"]
        declared, listed, opened, hints = CASES[name]
        digest = r["sourceDigest"]
        require(digest.startswith("sha256:") and len(bytes.fromhex(digest[7:])) == 32 and digest not in seen, name)
        seen.add(digest)
        expected = {}
        generated = name in ("jobdesk","fieldnotes")
        if listed and not generated:
            expected = dict(outputShape=listed,errorProfile=listed)
        if opened:
            expected["inputShape"] = opened
        if hints:
            expected["annotations"] = hints
        require(r == dict(name=name,sourceDigest=digest,coverage="view" if "-" in name else "inventory",
                          declared=declared,listed=listed,missingOutput=0 if generated else listed,needs=expected), name)
        if not generated and declared == listed:
            totals.update(products=1,tools=listed,closedInputs=listed-opened,missingOutputs=listed,
                          differentHints=hints)
    return dict(catalogs=len(CASES),broadestProductViews=dict(totals),starterTools=4)


if __name__=="__main__":
    print(json.dumps(review(),indent=2))
