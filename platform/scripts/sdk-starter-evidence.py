"""Reconcile two generator formats, two templates, two locations and two Node versions."""
import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "architecture" if (ROOT / "architecture").is_dir() else ROOT / "docs/sdk/v1"
BASE = DOCS / "evidence"


def require(ok, what):
    if not ok:
        raise ValueError("project: " + what)


def identity(text):
    return len(text) == 64 and len(bytes.fromhex(text)) == 32


def products(report, before):
    require(report["experiment"] == 1 and report["installedSample"] is before, "method")
    require(len(report["rows"]) == 2, "starters")
    expected = [("weather-status", "read", ["status"], 8), ("team-log", "notes", ["get", "receipt", "save"], 25)]
    for row, (app, template, tools, count) in zip(report["rows"], expected, strict=True):
        require(row["template"] == template and row["app"] == app, "application")
        if "webhook" in row:
            require(not before and template == "notes" and row["webhook"] == "activated and retired", "webhook exercise")
            count += 1
        require(row["generated"] == count + (0 if before else 8) and row["dependencies"] == 6, "dependencies")
        build = row["original"]
        require(build["tools"] == tools and all(identity(build[k]) for k in ("manifest", "contract")), "product")
        if before:
            require(row["moved"] == "missing relative packages" and "restored" not in row, "expected loss")
        else:
            require(row["moved"] == "identical" and row["restored"] == build, "reconstruction")
            require(row["plan"].startswith("sha256:") and identity(row["plan"][7:]), "review")
            require(0 < row["vendorBytes"] < row["bytes"], "size")
    if not before:
        a, b = report["rows"]
        require(a["vendorBytes"] == b["vendorBytes"] and a["plan"] != b["plan"], "shared dependencies")


def review(observations=()):
    summary = {}
    first = {}
    for major in (22, 24):
        for method in ("before", "after"):
            data = json.loads((BASE / f"starter-{method}-node{major}.json").read_text())
            require(data["node"].startswith(f"v{major}.") and data["platform"] == "linux", "runtime")
            products(data, method == "before")
            if method == "after":
                checks = data["checks"]
                require(checks["kinds"] == dict(created=1, error=49, info=2, planned=3), "response counts")
                require(checks["validated"] == sum(checks["kinds"].values()) and checks["rejected"] == 12, "validation")
                require(sum(checks["errors"].values()) == checks["kinds"]["error"] and checks["errors"] ==
                        dict(arguments=6, changed=3, exists=7, integrity=3, invalid_id=19, invalid_origin=7,
                             invalid_template=1, parent=1, unavailable=2), "refusals")
            data.pop("node")
            require(first.setdefault(method, data) == data, "runtime difference")
    for old, new in zip(first["before"]["rows"], first["after"]["rows"], strict=True):
        require(old["original"] == new["original"], "changed product")
        require(new["bytes"] - old["bytes"] > new["vendorBytes"] > old["bytes"], "increment")
        summary[old["template"]] = dict(sharedFiles=old["generated"], portableFiles=new["generated"],
                                         addedBytes=new["bytes"] - old["bytes"], vendorBytes=new["vendorBytes"])
    for path in observations:
        current = json.loads(path.read_text())
        products(current, False)
        for before, actual in zip(first["after"]["rows"], current["rows"], strict=True):
            # A repack, even a README change, can alter archive digests and byte counts.
            require(before["original"] == actual["original"], "new product differs from reviewed baseline")
    return summary


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("observations", type=Path, nargs="*", help="optional fresh move reports")
    print(json.dumps(review(parser.parse_args().observations), indent=2))
