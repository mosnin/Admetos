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


def trial(name, auto):
    n, unrelated, shape = CASES[name]
    with TemporaryDirectory(prefix="admetos-release-") as folder, closing(sqlite3.connect(Path(folder) / "accounts.db")) as db:
        db.executescript("pragma foreign_keys=on; pragma journal_mode=delete; pragma synchronous=full; "
                         "pragma temp_store=memory; pragma cache_size=-4096; pragma automatic_index=" + str(auto))
        for path in sorted(MIGRATIONS.glob("*.sql")):
            db.executescript(path.read_text())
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


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--case", choices=CASES)
    parser.add_argument("--no-index", action="store_true", help="disable SQLite automatic indexes")
    args = parser.parse_args()
    check(sys.platform == "linux", "Linux ru_maxrss is required")
    if args.case:
        print(json.dumps(trial(args.case, int(not args.no_index))))
    else:
        results = []
        for name in CASES:
            for flags in ([[], ["--no-index"]] if name.startswith("unique") or name == "wide" else [[]]):
                line = subprocess.check_output([sys.executable, "-IBS", __file__, "--case", name, *flags])
                results.append(json.loads(line))
        print(json.dumps(dict(experiment=1, sqlite=sqlite3.sqlite_version, architecture=platform.machine(),
                              database="DELETE/FULL", tempStore="memory", cacheKiB=4096, observations=results), indent=2))
