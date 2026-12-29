"""Check the MCP release's migration order and SQLite definitions without reading business rows."""
from __future__ import annotations

import argparse
import json
import os
import re
import secrets
import sqlite3
import stat
import sys
from collections import Counter
from contextlib import closing
from hashlib import sha256
from pathlib import Path

from preflight import LOCAL_STORAGE, SOURCE, load

FORMAT = "admetos.mcp.schema/v3"
LIMIT = 96 * 1024
# Two ASCII bytes per symbol. Reserve ~ before splitting the JSON. Each
# substitution is a whole, non-overlapping token, never a nested reference.
ALPHABET = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_+"
TOKEN = re.compile(r'\\u[0-9a-f]{4}|\\n +|\\"[A-Za-z_][A-Za-z0-9_]*\\"|\\.|[A-Za-z_][A-Za-z0-9_]*| +|.')
# D1 owns internal bookkeeping. Exempt only its own objects and the
# migration ledger table. Count unexpected triggers on application tables.
OBJECTS = """select type, name, tbl_name, hex(sql) from sqlite_schema
 where sql is not null and name not glob 'sqlite_*'
   and not (name glob '_cf_*' and tbl_name glob '_cf_*')
   and not (type='table' and name='d1_migrations')"""


def encode(value) -> str:
    return json.dumps(value, ensure_ascii=True, sort_keys=True, separators=(",", ":"), allow_nan=False)


def fingerprint(data: bytes) -> str:
    return "sha256:" + sha256(data).hexdigest()


def require(condition: bool):
    if not condition:
        raise ValueError("invalid evidence")


def binding(service: str) -> str:
    return {"mcp": "METERS", "collab": "COLLAB_DB"}.get(service, "DB")


def replay(service: str, db: sqlite3.Connection):
    """Use only trusted repository files. A rendered deployment or an evidence directory
    must never be able to supply SQL to the verifier."""
    require(service in LOCAL_STORAGE)
    worker = SOURCE / "apps" / service
    root = SOURCE / ("packages" if service == "collab" else "apps") / service / "migrations"
    config, = load(SOURCE, service)["d1_databases"]
    require(config["binding"] == binding(service) and (worker / config["migrations_dir"]).resolve() == root)
    require(config.get("migrations_table", "d1_migrations") == "d1_migrations" and "migrations_pattern" not in config)
    files = sorted(root.glob("*.sql"))
    require(0 < len(files) <= 1024)
    db.execute("pragma foreign_keys=on")
    db.execute("create table d1_migrations (id integer primary key, name text unique)")
    digests = {}
    for path in files:
        require(not path.is_symlink() and path.is_file() and bool(re.fullmatch(r"[0-9]{4}_[a-z0-9_]+\.sql", path.name)))
        data = path.read_bytes()
        digests[path.name] = fingerprint(data)
        db.executescript(data.decode("utf-8"))
        db.execute("insert into d1_migrations(name) values (?)", (path.name,))
        db.commit()
    require(db.execute("pragma foreign_key_check").fetchone() is None)
    require(db.execute("pragma integrity_check").fetchall() == [("ok",)])
    return digests


def literal(value) -> str:
    # Every string stays inside one SQLite single-quoted literal. Encode
    # the delimiter, statement separator and comment introducers in JSON
    # as well, so a transport cannot split statements inside the data.
    data = encode(value).translate({ord(c): f"\\u{ord(c):04x}" for c in "';/-"})
    require(data.isascii() and not any(c in data for c in "';\n\r\x00"))
    return "'" + data + "'"


def unpack(text: str, words: list[str]) -> str:
    # text is already SQL-literal-safe JSON data. Decode before json_each.
    # This SELECT can only reconstruct data, never execute a definition.
    require(0 < len(words) <= len(ALPHABET) and all("~" not in w for w in words))
    require(text.isascii() and not any(c in text for c in "';/-\n\r\x00"))
    return f"""(with recursive unpacked(i,data) as (
      select 0,'{text}'
      union all select i+1,replace(data,'~'||substr('{ALPHABET}',i+1,1),
        json_extract({literal(words)},'$['||i||']')) from unpacked where i<{len(words)}
    ) select data from unpacked where i={len(words)})"""


def pack(quoted: str, room: int) -> tuple[str, int]:
    if len(quoted) <= room:
        return quoted, 0
    # JSON escapes survive a literal backslash preceding the reserved byte.
    raw = quoted[1:-1].replace("~", r"\u007e")
    tokens = TOKEN.findall(raw)
    require("".join(tokens) == raw)
    candidates = []
    for token, count in Counter(tokens).items():
        saved = (len(token) - 2) * count
        if saved <= 0:
            continue
        # One comma per additional dictionary entry. At fixed k the
        # framing cost is constant, so the k largest net gains are optimal.
        gain = saved - len(encode(token)) - 1
        if gain > 0:
            candidates.append((-gain, token, saved))
    size = len(raw)
    chosen = []
    for _, token, saved in sorted(candidates)[:len(ALPHABET)]:
        chosen.append((saved, token))
        size -= saved
        # Expand small deltas first to minimize intermediate bytes.
        table = [word for _, word in sorted(chosen)]
        overhead = len(unpack("", table))
        if size + overhead <= room:
            codes = {word: "~" + code for word, code in zip(table, ALPHABET)}
            text = "".join(codes.get(word, word) for word in tokens)
            result = unpack(text, table)
            require(len(result) == size + overhead)
            return result, len(table)
    raise ValueError("metadata statement exceeds the bounded dictionary")


def definitions(objects, room: int = LIMIT) -> tuple[str, int]:
    # Transfer UTF-8 definitions once, then reconstruct precisely the
    # uppercase hex field used in the source fingerprint and both EXCEPTs.
    rows = []
    for kind, name, owner, encoded in objects:
        text = bytes.fromhex(encoded).decode("utf-8")
        require(all("\x00" not in s for s in (kind, name, owner, text)))
        rows.append([kind, name, owner, text])
    start = """select json_extract(value,'$[0]'), json_extract(value,'$[1]'),
          json_extract(value,'$[2]'), hex(json_extract(value,'$[3]')) from json_each("""
    data, steps = pack(literal(rows), room - len(start) - 1)
    return start + data + ")", steps


def compile_service(service: str, plan: str):
    require(bool(re.fullmatch("[0-9a-f]{32}", plan)))
    with closing(sqlite3.connect(":memory:")) as db:
        migrations = replay(service, db)
        objects = db.execute(OBJECTS + " order by type, name").fetchall()
        require(bool(objects))
        contract = fingerprint(encode([FORMAT, service, binding(service), migrations, objects]).encode())
        # Compare complete definitions as hex. The only executable SQL in
        # the output is the fixed metadata SELECT. Exact comparison also
        # catches a changed trigger body with the same name and columns.
        start = f"""with
 ledger(position, filename) as (select key, value from json_each({literal(list(migrations))})),
 applied(position, filename) as (select row_number() over (order by id) - 1, name from d1_migrations),
 expected(kind, identifier, owner, definition) as (
   """
        end = f"""
 ),
 actual(kind, identifier, owner, definition) as ({OBJECTS})
select '{plan}' as plan, '{service}' as service, '{contract}' as contract,
 (select count(*) from applied) as migrations,
 (select count(*) from actual) as objects,
 (select count(*) from (select * from ledger except select * from applied)) as wrongPosition,
 (select count(*) from (select * from expected except select * from actual)) as missingOrChanged,
 (select count(*) from (select * from actual except select * from expected)) as extraOrChanged;
"""
        catalog, steps = definitions(objects, LIMIT - len(start) - len(end))
        sql = start + catalog + end
        require(sql.isascii() and len(sql.encode()) <= LIMIT)
        expected = {"plan": plan, "service": service, "contract": contract, "migrations": len(migrations), "objects": len(objects),
                        "wrongPosition": 0, "missingOrChanged": 0, "extraOrChanged": 0}
        db.execute("pragma query_only=on")
        cursor = db.execute(sql)
        row, = cursor.fetchall()
        require(dict(zip((col[0] for col in cursor.description), row)) == expected)
        summary = {"service": service, "binding": binding(service), "contract": contract, "objects": len(objects),
                       "migrations": len(migrations), "latest": list(migrations)[-1],
                       "statementBytes": len(sql), "dictionaryEntries": steps}
        return summary, sql.encode(), expected


def unique(pairs):
    values = dict(pairs)
    require(len(values) == len(pairs))
    return values


def bounded(path: Path) -> bytes:
    require(stat.S_ISREG(path.lstat().st_mode))
    fd = os.open(path, os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0))
    with os.fdopen(fd, "rb") as file:
        info = os.fstat(fd)
        require(stat.S_ISREG(info.st_mode) and 0 < info.st_size <= LIMIT)
        data = file.read(LIMIT + 1)
        require(len(data) == info.st_size)
        return data


def read_json(path: Path):
    return json.loads(bounded(path).decode("utf-8"), object_pairs_hook=unique,
                      parse_constant=lambda _: require(False))


def inspect_result(path: Path, expected: dict):
    try:
        output = read_json(path)
        require(type(output) is list and len(output) == 1)
        entry = output[0]
        require(entry["success"] is True and "error" not in entry)
        meta = entry.get("meta", {})
        require(type(meta) is dict and all(meta.get(key, 0) == 0 for key in ("changes", "rows_written", "changed_db")))
        require(type(entry["results"]) is list and len(entry["results"]) == 1)
        actual = entry["results"][0]
        require(type(actual) is dict and actual.keys() == expected.keys())
        require(all(type(actual[k]) is type(v) for k, v in expected.items()))
        require(all(actual[k] >= 0 for k in expected if type(expected[k]) is int))
        return [key for key in expected if actual[key] != expected[key]]
    except (OSError, KeyError, ValueError, TypeError, RecursionError):
        return ["missing-or-invalid-result"]


def run(mode: str, root: Path | None):
    if mode == "check":
        require(root is not None and not root.is_symlink() and root.is_dir())
        plan = read_json(root / "plan.json")["plan"]
    else:
        plan = secrets.token_hex(16) if mode == "plan" else "0" * 32
    sources = {s: compile_service(s, plan) for s in sorted(LOCAL_STORAGE)}
    summaries = [summary for summary, _, _ in sources.values()]
    contract = fingerprint(encode([FORMAT, summaries]).encode())
    details = {"format": FORMAT, "contract": contract, "databases": summaries}
    index = (encode({**details, "plan": plan}) + "\n").encode()
    require(len(index) <= LIMIT)
    errors = {}
    if mode == "plan":
        root.mkdir(mode=0o700, exist_ok=False)
        for service, (_, sql, _) in sources.items():
            with (root / (service + ".sql")).open("xb") as output:
                output.write(sql)
        with (root / "plan.json").open("xb") as output:
            output.write(index)
    if mode == "check":
        require(bounded(root / "plan.json") == index)
        for service, (_, sql, expected) in sources.items():
            require(bounded(root / (service + ".sql")) == sql)
            issues = inspect_result(root / (service + ".json"), expected)
            if issues:
                errors[service] = issues
    return {**details, "mode": mode, "passed": not errors,
            "compared": len(sources) - len(errors) if mode == "check" else 0, "errors": errors}


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    options = parser.add_mutually_exclusive_group(required=True)
    options.add_argument("--source", action="store_true", help="Replay the trusted source migrations in fresh memory databases")
    options.add_argument("--plan", type=Path, help="Create a new directory of read-only metadata queries for the release")
    options.add_argument("--check", type=Path, help="Compare all eleven Wrangler JSON results in the plan directory")
    args = parser.parse_args()
    mode = "source" if args.source else "plan" if args.plan else "check"
    try:
        result = run(mode, args.plan or args.check)
    except (OSError, KeyError, ValueError, TypeError, RecursionError, sqlite3.Error):
        print(encode({"format": FORMAT, "mode": mode, "passed": False, "error": "source-or-plan"}))
        return 2
    print(encode(result))
    return 0 if result["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
