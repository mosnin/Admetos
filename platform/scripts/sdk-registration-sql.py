"""Local SQLite cost of capturing a tool policy change. No OAuth, network or service credentials."""
import argparse
from collections import Counter
from contextlib import closing
from functools import lru_cache
import json
from pathlib import Path
import platform
import resource
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory
from time import monotonic_ns, process_time_ns

MIGRATIONS = Path(__file__).resolve().parents[1] / "apps/accounts/migrations"
CASES = {
    "empty": (0, 0, "same"),
    "one": (1, 0, "same"),
    "oneOther": (1, 65536, "same"),
    "six": (4096, 0, "six"),
    "common": (65536, 0, "same"),
    "commonOther": (65536, 65536, "same"),
    "wide": (4096, 0, "wide"),
    "skew": (4096, 0, "skew"),
    "unique256": (256, 0, "unique"),
    "unique1024": (1024, 0, "unique"),
    "unique4096": (4096, 0, "unique"),
    "uniqueWide": (4096, 0, "uniqueWide"),
}


def check(value, message):
    if not value:
        raise RuntimeError(message)


def encode(obj):
    return json.dumps(obj, separators=(",", ":"))


def pin_number(i, shape):
    if shape.startswith("unique"):
        return i
    if shape == "skew":
        return 0 if i % 8 else i // 8 % 31 + 1
    return i % 6 if shape == "six" else 0


@lru_cache(maxsize=1)
def wide_suffix():
    fields = [{"name": f"edit_{j:03d}_" + "a" * 95, "effect": "write", "environment": "production",
               "target": {"argument": "urn"}} for j in range(320)]
    return "," + encode(fields)[1:]


@lru_cache(maxsize=32)
def pin(number, shape):
    if shape == "six" and number == 0:
        return None
    declarations = [{"name": "get", "effect": "read"}, {"name": "version_" + str(number), "effect": "write"}]
    text = encode(declarations)
    if shape == "uniqueWide" or (shape in ("wide", "skew") and not number):
        text = text[:-1] + wide_suffix()
    check(len(text) < 64 * 1024, "fixture byte budget")
    return text


def rss():
    return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss


# Keep the registered alternatives addressable without putting multiple
# versions of a migration in the regular migration directory.
VERSIONS = dict(sort="bab1146", distinct="74e96b4", keyed="3e8a7c2", reuse="c76528e")
MIGRATION = "0020_tool_release_audit.sql"


def trial(name, auto, source=None):
    n, unrelated, shape = CASES[name]
    with TemporaryDirectory(prefix="admetos-release-") as folder, closing(sqlite3.connect(Path(folder) / "accounts.db")) as db:
        db.executescript("pragma foreign_keys=on; pragma journal_mode=delete; pragma synchronous=full; "
                         "pragma temp_store=memory; pragma cache_size=-4096; pragma automatic_index=" + str(auto))
        for path in sorted(MIGRATIONS.glob("*.sql")):
            db.executescript((source if source and path.name == MIGRATION else path).read_text())
        check(db.execute("select unixepoch('subsec')").fetchone()[0] is not None, "requires SQLite 3.42 or later")
        before = [{"name": "get", "effect": "read"}]
        after = before + [{"name": "save", "effect": "write"}]
        raw = lambda tools: {"admetos": {"appId": "notes", "firstParty": False, "mcpTools": tools}}
        db.execute("""insert into oauthClient (id, clientId, softwareId, applicationType, metadata, redirectUris)
                   values ('row','web','notes','web',?,'[]')""", (encode(raw(before)),))
        ids = Counter(pin_number(i, shape) for i in range(n))
        total_bytes = sum(count * len(pin(key, shape) or "") for key, count in ids.items())
        for i in range(n + unrelated + 1):
            org = f"org_{i:08d}"
            db.execute("insert into organization (id,name,slug,createdAt) values (?,?,?,1)", (org, org, org))
            db.execute("""insert into appInstallation (id,organizationId,appId,scopes,status,installedBy,createdAt,updatedAt,tools)
                          values (?,?,?,'[]',?,'test',1,1,?)""",
                       (f"ins_{i:08d}", org, "notes" if i <= n else "other", "removed" if i == n else "active",
                        pin(pin_number(i, shape), shape) if i < n else None))
        db.execute("""insert into toolReview (id,clientId,appId,actorId,expires,previous,declarations,summary)
                    values ('release','web','notes','operator',unixepoch()+300,?,?,?)""",
                   (encode(before), encode(after), encode(dict(added="save", removed="", tightened="", loosened=""))))
        db.commit()
        page_size = db.execute("pragma page_size").fetchone()[0]
        db_size = db.execute("pragma page_count").fetchone()[0] * page_size
        metadata = encode(dict(**raw(after), admetosReview="release"))
        steps = 0

        def count():
            nonlocal steps
            steps += 1000
            return 0

        db.set_progress_handler(count, 1000)
        baseline = rss()
        start, cpu = monotonic_ns(), process_time_ns()
        db.execute("update oauthClient set metadata=? where clientId='web'", (metadata,))
        db.commit()
        wall, work, peak = monotonic_ns() - start, process_time_ns() - cpu, rss()
        db.set_progress_handler(None, 0)
        check(db.execute("select count(*) from toolRelease").fetchone()[0] == int(n > 0), "release lifetime")
        check(db.execute("select count(*) from toolReview").fetchone()[0] == 0, "draft consumed")
        check(db.execute("select count(*) from auditLog where action='operator.tools_published'").fetchone()[0] == 1,
              "activation")
        if db.execute("select 1 from sqlite_master where name='toolReleasePin'").fetchone():
            check(db.execute("select count(*) from toolReleasePin").fetchone()[0] == 0, "transient dictionary")
        after_size = db.execute("pragma page_count").fetchone()[0] * page_size
        freed = db.execute("pragma freelist_count").fetchone()[0] * page_size
        seen = bytearray(n)
        histogram = Counter()
        pin_bytes = address_bytes = 0
        for policy, recipients in db.execute("select pin,members from toolReleaseGroup"):
            members = json.loads(recipients)
            check(1 <= len(members) <= 256, "group size")
            histogram[len(members)] += 1
            pin_bytes += len(policy or "")
            address_bytes += len(recipients)
            for org, installation in members:
                i = int(org[4:])
                check(0 <= i < n and not seen[i] and org == f"org_{i:08d}" and installation == f"ins_{i:08d}",
                      "recipient")
                check(policy == pin(pin_number(i, shape), shape), "pin")
                seen[i] = 1
        check(all(seen), "coverage")
        target = Counter()
        for members in ids.values():
            full, last = divmod(members, 256)
            if full:
                target[256] += full
            if last:
                target[last] += 1
        check(histogram == target, "page boundaries")
        return dict(case=name, automaticIndex=bool(auto), active=n, unrelated=unrelated, removed=1,
                    distinct=len(ids), pageSize=page_size, databaseBytesBefore=db_size, sourcePinBytes=total_bytes,
                    databaseBytesAfter=after_size, freedBytes=freed,
                    capturedPinBytes=pin_bytes, memberBytes=address_bytes, groupSizes=histogram, checked=sum(seen),
                    stepsRoundedDown=steps, wallNs=wall, cpuNs=work, beforeKiB=baseline, peakKiB=peak)


def combine(runs):
    names = list(VERSIONS)
    first = runs[0][names[0]]
    settings = {k: v for k, v in first.items() if k != "observations"}
    measured = ("databaseBytesBefore", "databaseBytesAfter", "freedBytes", "stepsRoundedDown",
                "wallNs", "cpuNs", "beforeKiB", "peakKiB")
    rows = [{k: v for k, v in item.items() if k not in measured} for item in first["observations"]]
    cases = [dict(**item, measurements={name: [] for name in names}) for item in rows]
    for run in runs:
        for name, sample in run.items():
            check({k: v for k, v in sample.items() if k != "observations"} == settings, "SQLite settings")
            check([{k: v for k, v in item.items() if k not in measured}
                   for item in sample["observations"]] == rows, "unequal audience and pin contents")
            for case, sample_row in zip(cases, sample["observations"]):
                case["measurements"][name].append({k: sample_row[k] for k in measured})
    return dict(**settings, versions=VERSIONS, order=[list(run) for run in runs], observations=cases)


def compare():
    runs = []
    with TemporaryDirectory(prefix="admetos-sql-input-") as directory:
        source = Path(directory) / MIGRATION
        for order in (list(VERSIONS), list(reversed(VERSIONS))):
            run = {}
            for name in order:
                ref = VERSIONS[name] + ":platform/apps/accounts/migrations/" + MIGRATION
                source.write_bytes(subprocess.check_output(["git", "show", ref], cwd=MIGRATIONS))
                line = subprocess.check_output([sys.executable, "-IBS", __file__, "--source", str(source)])
                run[name] = json.loads(line)
            runs.append(run)
    return combine(runs)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--no-index", action="store_true", help="disable SQLite automatic indexes")
    parser.add_argument("--compare", action="store_true", help="two orders of the four retained Git revisions")
    parser.add_argument("--source", type=Path, help="substitute a trusted local edition of migration 0020")
    args = parser.parse_args()
    check(sys.platform == "linux", "Linux ru_maxrss is required")
    if args.compare:
        check(not args.case and not args.source and not args.no_index, "compare requires the complete matrix")
        print(json.dumps(compare(), indent=2))
    elif args.case:
        print(json.dumps(trial(args.case, int(not args.no_index), args.source)))
    else:
        check(not args.no_index, "use --no-index with one case")
        results = []
        edition = ["--source", str(args.source)] if args.source else []
        for name in CASES:
            for flags in ([[], ["--no-index"]] if name.startswith("unique") or name == "wide" else [[]]):
                line = subprocess.check_output([sys.executable, "-IBS", __file__, "--case", name, *flags, *edition])
                results.append(json.loads(line))
        print(json.dumps(dict(experiment=1, sqlite=sqlite3.sqlite_version, architecture=platform.machine(),
                              database="DELETE/FULL", tempStore="memory", cacheKiB=4096, observations=results), indent=2))
