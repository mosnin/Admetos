"""Check the exact subset of interop.json that the native preview implements."""
import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
VECTORS = ROOT / "sdk" / "tests" / "fixtures" / "interop.json"
SCHEMAS = {
    "cell-layout": 4, "range-partition": 10, "layout-entry": 3,
    "principal-query": 4, "principal-decision": 3, "installation-snapshot": 6,
    "record-receipt": 3, "prepared-operation-key": 4,
}


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--source", type=Path, default=ROOT.parent / "docs/sdk/v1/interop.json")
    cli.add_argument("--write", action="store_true")
    args = cli.parse_args()
    data = json.loads(args.source.read_text(encoding="utf8"))
    if data["fixtureVersion"] != 1 or len(data["json"]) != 13 or len(data["placement"]) != 8:
        raise ValueError("Review the new wire vectors")
    output = {k: data[k] for k in ("fixtureVersion", "json", "placement")}
    output["contracts"] = []
    for name, size in SCHEMAS.items():
        rows = [c for c in data["contracts"] if c["schema"] == f"{name}.v1.schema.json"]
        if len(rows) != size:
            raise ValueError(f"Review {name} coverage")
        output["contracts"].extend(rows)
    raw = (json.dumps(output, ensure_ascii=True, indent=2) + "\n").encode()
    if args.write:
        VECTORS.parent.mkdir(exist_ok=True)
        VECTORS.write_bytes(raw)
    if VECTORS.read_bytes() != raw:
        raise ValueError("Rust vectors diverged from the platform")
    print(len(output["contracts"]), "runtime decisions,", len(data["json"]), "digests,",
          len(data["placement"]), "placements match")


if __name__ == "__main__":
    main()
