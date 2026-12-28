"""Independently recompute the browser placement streams and check the signed SQLite trials.
No packages or network required. Run --generate to reconstruct the full population report.
"""
import argparse
from array import array
from hashlib import sha256
import json
from pathlib import Path
import runpy
import sys

HERE = Path(__file__).resolve().parent
HOME = runpy.run_path(str(HERE / "geometry-vectors.py"))["home"]
BASE = HERE.parent / "docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent / "architecture/evidence"

APP = "demo"
ISSUER = "https://accounts.admetos.invalid"
CLIENT = "fixture.demo"
REGISTRATION = dict(appId=APP, issuer=ISSUER, clientId=CLIENT)
DEPTHS = (0, 3, 12)
PATTERNS = ("people", "sessions", "one-session")


def check(cond, detail):
    if not cond:
        raise ValueError(detail)


def coordinate(subject, sid):
    parts = ["admetos", 1, "web-end", APP, ISSUER, CLIENT, subject, sid]
    key = json.dumps(parts, ensure_ascii=False, separators=(",", ":")).encode("utf-16-le")
    a, b = 0x811C9DC5, 0x01000193
    for i in range(0, len(key), 2):
        word = key[i] | (key[i + 1] << 8)
        a = (a ^ word) * 0x01000193 & 0xFFFFFFFF
        b = (b ^ word) * 0x5BD1E995 & 0xFFFFFFFF
    return HOME(APP, f"urn:admetos:{APP}:web_session:{a:08x}{b:08x}")


def vectors():
    return [[subject, sid, f"v1/{coordinate(subject, sid):06x}"] for subject, sid in [
        ("usr_test0001", "session-test-12"), ("usr_test0001", "session-test-2568"),
        ("é", "東京"), ("e\u0301", "ab🎋cd"), ("a\\b", 'x"y')]]


def census(n, pattern):
    # File-format digest covers the entire ordered little-endian stream, including duplicates.
    if pattern == "one-session":
        stream = array("I", [coordinate("usr_test0001", "session-test-0")]) * n
    else:
        stream = array("I", (coordinate("usr_synthetic" + str(i) if pattern == "people" else "usr_test0001",
                                        "session-test-" + str(i)) for i in range(n)))
    check(stream.itemsize == 4, "expected uint32")
    occupied = pairs = peak = 0
    previous = None
    cells = {depth: [0] * (1 << depth) for depth in DEPTHS}
    for x in sorted(stream):
        if x != previous:
            previous = x
            run = 0
            occupied += 1
        pairs += run
        run += 1
        peak = max(peak, run)
        for depth in DEPTHS:
            cells[depth][x >> (24 - depth)] += 1
    summaries = []
    for depth, group in cells.items():
        group.sort()
        check(sum(group) == n, "total volume")
        summaries.append(dict(depth=depth, occupied=sum(bool(v) for v in group), min=group[0],
                              peak=group[-1], p99=group[(99 * len(group) - 1) // 100]))
    if sys.byteorder != "little":
        stream.byteswap()
    return dict(n=n, pattern=pattern, occupied=occupied, pairs=pairs, peak=peak,
                cells=summaries, sha256=sha256(stream).hexdigest())


def population():
    return dict(registration=REGISTRATION, vectors=vectors(),
                population=[census(n, pattern) for n in (5, 1_000_000) for pattern in PATTERNS])


def read(path):
    return json.loads(Path(path).read_bytes())


def review_signed(data, sdk):
    check(data["webExperiment"] == 1 and data["sdk"] == sdk and data["sqlite"], "versions")
    def budget(reads, writes):
        return dict(selections=1, transactions=1, lookups=reads, otherReads=0, writes=writes)
    expected = []
    for depth in (0, 3):
        for size in (1, 8, 128):
            pages = [8] * ((size + 1) // 8)
            if (size + 1) % 8:
                pages.append((size + 1) % 8)
            expected.append(dict(size=size, depth=depth, blocked=size, read=budget(5, 0), first=budget(1, 1),
                                 again=budget(1, 0), closed=budget(2, 0), pages=pages))
    check(data["signed"] == expected, "one lookup and at most one write to end every browser")


def compare(data, independent, sdk="0.9.0"):
    review_signed(data, sdk)
    check({k: data[k] for k in independent} == independent, "independent ordered placement streams")


def review():
    def evidence(name):
        return read(BASE / ("web-" + name + ".json"))
    independent = evidence("independent")
    check(independent["registration"] == REGISTRATION and independent["vectors"] == vectors(), "profile")
    rows = independent["population"]
    check(len(rows) == 6, "workloads")
    for i, pattern in enumerate(PATTERNS):
        check(rows[i] == census(5, pattern), "five sign-ins")
        row = rows[i+3]
        check(row["pattern"] == pattern and row["n"] == 1_000_000 and len(bytes.fromhex(row["sha256"])) == 32,
              "large input")
        check(row["pairs"] >= row["n"] - row["occupied"] and 1 <= row["peak"] <= row["n"], "exact home")
        check(len(row["cells"]) == len(DEPTHS), "depths")
        for d, cell in zip(DEPTHS, row["cells"]):
            check(d == cell["depth"] and 1 <= cell["occupied"] <= 1 << d and
                  cell["min"] <= cell["p99"] <= cell["peak"] and cell["peak"] >= row["peak"] and
                  cell["peak"] * cell["occupied"] >= row["n"], "prefix groups")
    check(rows[-1]["occupied"] == 1 and rows[-1]["pairs"] == 499_999_500_000, "one session")
    for major in (22, 24):
        run = evidence("node" + str(major))
        check(run["node"].startswith(f"v{major}."), "tested runtime")
        compare(run, independent)
    browser = evidence("browser")
    check(browser["webBrowserVersion"] == 1 and browser["chromium"] and browser["checks"] == [
        dict(width=width, signedIn=2, persisted=True, localLogout=True, backchannel=True, axe=True)
        for width in (1280, 390)], "form behavior")
    pair = independent["vectors"][:2]
    check(pair[0][0] == pair[1][0] and pair[0][1] != pair[1][1] and pair[0][2] == pair[1][2],
          "independent sign-ins at one home")
    cases = dict(active="111", local="011", delivered="001", repeated="001", early="001", missed="111",
                 expired="000", withdrawn="000")
    flow = evidence("flow")
    check(flow == dict(webFlowVersion=1, home=pair[0][2], sessions=[pair[0][1], pair[0][1], pair[1][1]],
                       outcomes={event: [x == "1" for x in bits] for event, bits in cases.items()}),
          "all three browser decisions, including an early notice and a duplicate after restart")
    bundle = evidence("bundle")
    check(bundle["experiment"] == 1 and bundle["esbuild"] == "0.28.2" and bundle["identity"] is True and
          bundle["languages"] == ["en", "el", "fr", "ja"] and len(bytes.fromhex(bundle["digest"])) == 32,
          "web product toolchain and locale identity")
    entries = {row["name"]: row for row in bundle["results"]}
    check(len(entries) == len(bundle["results"]) == 10 and
          entries["localized"]["selected"] == sorted(bundle["languages"]), "explicit languages")
    for key in ("contract", "server", "agent", "client", "web"):
        row = entries[key]
        check(row["selected"] == ["en"] and row["localeFiles"] == 1 and
              0 < row["gzip"] < row["minified"] < 384 * 1024, "entry size and selection")
    return dict(handlesPerRun=2 * (1 + 8 + 128), databaseFiles=[1, 8], signedReplays=12,
                serverBytes=entries["web"]["minified"], gzipBytes=entries["web"]["gzip"],
                endReads=1, endWrites=1, flowCases=len(cases), widths=[1280, 390], people=rows[3], sessions=rows[4], repeated=rows[5])


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--generate", action="store_true")
    parser.add_argument("--full", action="store_true", help="recompute every placement instead of reading the independent result")
    parser.add_argument("reports", type=Path, nargs="*")
    args = parser.parse_args()
    if args.generate:
        check(not args.reports and not args.full, "use --generate alone")
        print(json.dumps(population(), indent=2, ensure_ascii=False))
    else:
        check(args.reports, "supply one or more SDK reports")
        expected = population() if args.full else read(BASE / "web-independent.json")
        for path in args.reports:
            compare(read(path), expected, json.loads((BASE.parent / "api.json").read_bytes())["packages"]["@admetos/sdk"]["version"])
        print("Checked every placement stream and the six signed SQL workloads per runtime.")
