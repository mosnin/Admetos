"""Compare a local Node review with the installed Python SDK. No database."""

import importlib
import importlib.util
import json
import sys
from pathlib import Path


def check(root: Path) -> None:
    here = Path(__file__).resolve().parent
    spec = importlib.util.spec_from_file_location("reviewed_read", here / "__init__.py")
    if spec is None or spec.loader is None:
        raise RuntimeError("Missing product")
    package = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = package
    spec.loader.exec_module(package)
    product = importlib.import_module("reviewed_read.product")
    candidate = json.loads((root / "postgres-review.json").read_bytes())
    catalog = product._build(product.Closed(), product._unavailable, product._refuse).catalog
    if (
        candidate != product.review()
        or product.MANIFEST != json.loads((root / "admetos.app.json").read_bytes())
        or catalog.listing["tools"] != json.loads((root / "tools-list.json").read_bytes())
    ):
        raise ValueError("Mismatched PostgreSQL product review")
    print("The two SDKs agree on the candidate", candidate["pin"])


if __name__ == "__main__":
    if len(sys.argv) != 2:
        raise SystemExit("Supply the local review directory")
    check(Path(sys.argv[1]))
