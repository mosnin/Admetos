"""Independently recount the per-workspace population and check installed SDK outputs."""
import argparse
from hashlib import sha256
import json
from pathlib import Path
import struct
import subprocess
from tempfile import TemporaryDirectory


def check(ok, label):
    if not ok:
        raise ValueError(label)


def expected(n, lo, hi, empty, histogram):
    ceiling = (hi + 243) // 244
    global_count = (n + 999_999) // 1_000_000
    minimum = max(global_count, 1, ceiling)
    control = dict(rows=n, total=n, identified=n, placed=n)
    limits = dict(total=1_000_000, perWorkspace=1000, perCell=244)
    config = dict(copies=1024, unavailable=24, limits=limits, expected=control,
                  layout=dict(geometryVersion=1, revision=1, depth=12, splits=[]))
    review = dict(kind="fits" if minimum <= 1000 else "shortfall", available=1000, minimum=minimum,
                  peak=dict(total=n, perWorkspace=1, perCell=hi),
                  required=dict(total=global_count, perWorkspace=1, perCell=ceiling))
    return dict(experiment=1, config=config, outcome=dict(smallest=lo, largest=hi, empty=empty,
                                                         histogram=histogram, review=review))


def recount(billion):
    with TemporaryDirectory() as folder:
        exe = Path(folder) / "counts"
        subprocess.run(["c++", "-O3", "-std=c++17", str(Path(__file__).with_name("geometry-crosscheck.cpp")),
                        "-o", str(exe)], check=True)
        data = subprocess.check_output([exe, "--dispersed", *([] if billion else ["--million"])])
    bins = struct.unpack("<4096I", data)
    n = 10**9 if billion else 10**6
    check(sum(bins) == n, "population")
    if not billion:
        check((min(bins), max(bins)) == (192, 306), "earlier million-workspace survey")
    return expected(n, min(bins), max(bins), bins.count(0), sha256(data).hexdigest())


def compare(observed, reference):
    reading = dict(observed)
    node = reading.pop("node")
    reading.pop("platform")
    reading.pop("arch")
    stats = reading.pop("observed")
    check(stats["elapsedMs"] > 0 and stats["rssKiB"] > 0, "measurement")
    check(reading == reference, "installed population and independent counts")
    return node


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--billion", action="store_true")
    cli.add_argument("installed", nargs="*", type=Path)
    args = cli.parse_args()
    control = recount(args.billion)
    for path in args.installed:
        compare(json.loads(path.read_text()), control)
    print(json.dumps(control, sort_keys=True, indent=2))
