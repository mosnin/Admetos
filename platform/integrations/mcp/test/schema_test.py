"""Run the generated SQL on real SQLite metadata, independent of any configured D1 target."""
import json
import os
import sqlite3
import subprocess
import sys
import tempfile
import unittest
from contextlib import closing
from itertools import combinations
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
import schema_check as check
from schema_local import command_timeout


def cli(*args):
    return subprocess.run([sys.executable, "-B", str(ROOT / "schema_check.py"), *args],
                          capture_output=True, text=True, check=False)


def query(db, sql):
    cursor = db.execute(sql)
    row, = cursor.fetchall()
    return dict(zip((key[0] for key in cursor.description), row))


def wrapper(row):
    return [{"success": True, "results": [row], "meta": {"changed_db": False, "rows_written": 0}}]


class DatabaseCheck(unittest.TestCase):
    def test_local_full_history_has_a_bounded_per_migration_budget(self):
        self.assertEqual(command_timeout("migrations", 1), 180)
        self.assertEqual(command_timeout("migrations", 42), 564)
        self.assertEqual(command_timeout("migrations", 1_000), 900)
        self.assertEqual(command_timeout("execute", 42), 180)

    def test_compact_data_round_trips_every_scalar_width_and_sql_delimiter(self):
        texts = [
            "one ' double '' semicolon ; -- /* */ \t\r\n",
            "'; select 'literal'; \u2028\u2029äéße\u0301数据🇦🇹🦆", r"""\"'";\/\r\n\t\u1234\ud83d""",
            "".join(chr(i) for i in range(1, 256)),
            "".join(map(chr, (0x7ff, 0x800, 0xd7ff, 0xe000, 0xffff, 0x10000, 0x10ffff))),
        ]
        for c in "';/-\\\"":
            for n in range(1, 16):
                texts.append("\\" * n + c * n + "\\u0027" * n)
        objects = [("trigger", "k" + str(i) + "';", "name--", text.encode().hex().upper())
                   for i, text in enumerate(texts)]
        sql, _ = check.definitions(objects)
        self.assertTrue(sql.isascii())
        for separator in (";", "--", "/*", "*/"):
            self.assertNotIn(separator, sql)
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("pragma query_only=on")
            self.assertEqual(db.execute(sql).fetchall(), objects)
        for bad in ("00", "C0", "FF", "EDA080", "0061"):
            with self.assertRaises(ValueError):
                check.definitions([("table", "name", "owner", bad)])

    def test_reserved_symbols_cannot_expand_twice_or_become_statements(self):
        # Exercise every code as genuine text, with adjacent backslashes.
        text = "".join("\\" * i + "~" + c for i, c in enumerate(check.ALPHABET))
        text += " ' ; /* */ -- 日本語🇦🇹\n" + r"\\u007e~a\~b"
        rows = [("trigger", "name'~z", "owner~A", (text + " repeatedIdentifier" * 800).encode().hex().upper())]
        normal, steps = check.definitions(rows)
        self.assertEqual(steps, 0)
        sql, steps = check.definitions(rows, len(normal) - 100)
        self.assertGreater(steps, 0)
        self.assertLessEqual(len(sql), len(normal) - 100)
        for separator in (";", "--", "/*", "*/"):
            self.assertNotIn(separator, sql)
        self.assertTrue(sql.isascii())
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("pragma query_only=on")
            self.assertEqual(db.execute(sql).fetchall(), rows)
            table = [f"word{i}" for i in range(len(check.ALPHABET))]
            coded = "".join("~" + c for c in check.ALPHABET)
            self.assertEqual(db.execute("select " + check.unpack(coded, table)).fetchone(), ("".join(table),))
        for invalid in ([], ["~a"], ["x"] * (len(check.ALPHABET) + 1)):
            with self.assertRaises(ValueError):
                check.unpack("", invalid)
        with self.assertRaises(ValueError):
            check.definitions(rows, 64)

    def test_minimum_steps_match_every_dictionary_of_eight_tokens(self):
        # Count actual serialized bytes for all 256 choices. Selection and
        # substitution here never call the production tokenizer or ranking.
        words = ["field" + str(i) + ("X" * i) for i in range(8)]
        source = " ".join(word for i, word in enumerate(words) for _ in range(201 - i * 17))
        quoted = check.literal(source)
        best = [len(quoted)]
        for k in range(1, len(words)+1):
            sizes = []
            for table in combinations(words, k):
                text = quoted[1:-1]
                for token, code in zip(table, check.ALPHABET):
                    text = text.replace(token, "~" + code)
                sizes.append(len(check.unpack(text, list(table))))
            best.append(min(sizes))
        self.assertEqual(sorted(set(best), reverse=True), best)
        observed = []
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("pragma query_only=on")
            for limit in sorted({n + delta for n in best for delta in (-1, 0, 1)}):
                feasible = [k for k, n in enumerate(best) if n <= limit]
                if not feasible:
                    with self.assertRaises(ValueError):
                        check.pack(quoted, limit)
                    observed.append([limit, -1, 0])
                    continue
                sql, steps = check.pack(quoted, limit)
                self.assertEqual(steps, min(feasible))
                self.assertEqual(len(sql), best[steps])
                self.assertEqual(db.execute("select " + sql).fetchone(), (json.dumps(source),))
                observed.append([limit, steps, len(sql)])
        if os.environ.get("MCP_EVIDENCE"):
            # The wrapper size and the source lengths suffice for independent
            # reconstruction. No names or schema definitions leave this check.
            print("MCP_SCHEMA_PACKING", check.encode({
                "lengths": [[len(word), source.count(word)] for word in words],
                "framing": len(check.unpack("", [""])) - 3,
                "observed": observed,
            }))

    def test_each_statement_stays_inside_the_read_only_budget(self):
        self.assertEqual(check.FORMAT, "admetos.mcp.schema/v3")
        self.assertEqual(check.LIMIT, 96 * 1024)
        for service in check.LOCAL_STORAGE:
            summary, statement, _ = check.compile_service(service, "b" * 32)
            self.assertEqual(summary["statementBytes"], len(statement))
            self.assertLessEqual(summary["dictionaryEntries"], len(check.ALPHABET))
            if service == "accounts":
                self.assertGreater(summary["dictionaryEntries"], 0)
            self.assertLessEqual(len(statement), 96 * 1024)
            self.assertEqual(statement.count(b";"), 1)
            self.assertTrue(statement.endswith(b";\n"))

    def directory(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        return Path(tmp.name) / "plan"

    def test_source_and_complete_outputs_without_business_reads(self):
        root = self.directory()
        source = check.run("source", None)
        self.assertEqual(source["compared"], 0)
        draft = check.run("plan", root)
        self.assertEqual(source["contract"], draft["contract"])
        self.assertEqual(len(draft["databases"]), 11)
        self.assertGreaterEqual(sum(s["migrations"] for s in draft["databases"]), 80)
        self.assertGreaterEqual(sum(s["objects"] for s in draft["databases"]), 430)
        for s in draft["databases"]:
            service = s["service"]
            with closing(sqlite3.connect(":memory:")) as db:
                check.replay(service, db)
                db.execute("pragma query_only=on")
                reads = set()

                def allow(action, name, *_, observed=reads):
                    if action == sqlite3.SQLITE_READ:
                        observed.add(name)
                    return sqlite3.SQLITE_OK

                db.set_authorizer(allow)
                row = query(db, (root / (service + ".sql")).read_text())
                # Some SQLite versions invoke the authorizer for CTEs too.
                self.assertLessEqual(reads, {"d1_migrations", "sqlite_master", "sqlite_schema", "json_each",
                                             "ledger", "applied", "expected", "actual", "unpacked"})
            (root / (service + ".json")).write_text(json.dumps(wrapper(row)))
        release = cli("--check", root)
        self.assertEqual(release.returncode, 0, release.stdout)
        self.assertEqual(json.loads(release.stdout)["compared"], 11)
        (root / "mcp.json").write_bytes((root / "accounts.json").read_bytes())
        (root / "collab.json").unlink()
        result = cli("--check", root)
        self.assertEqual(result.returncode, 1)
        errors = json.loads(result.stdout)["errors"]
        self.assertIn("service", errors["mcp"])
        self.assertIn("missing-or-invalid-result", errors["collab"])

    def test_missing_changed_or_unexpected_schema(self):
        _, sql, expected = check.compile_service("accounts", "1" * 32)
        with closing(sqlite3.connect(":memory:")) as db:
            check.replay("accounts", db)
            db.execute("create table _cf_internal(value)")
            self.assertEqual(query(db, sql.decode()), expected)
            db.execute("drop trigger mcpBoundary_changed")
            db.execute("create trigger mcpBoundary_changed after update on mcpBoundary begin select 1; end")
            db.execute("drop index auditLog_mcp_settings")
            db.execute("create index extra on mcpBoundary(updatedAt)")
            db.execute("create trigger _cf_custom after update on mcpBoundary begin select 1; end")
            changed = query(db, sql.decode())
            self.assertEqual(changed["missingOrChanged"], 2)
            self.assertEqual(changed["extraOrChanged"], 3)
            self.assertEqual(changed["wrongPosition"], 0)

    def test_order_and_full_ledger_even_when_definitions_match(self):
        _, sql, expected = check.compile_service("accounts", "2" * 32)
        with closing(sqlite3.connect(":memory:")) as db:
            check.replay("accounts", db)
            db.execute("update d1_migrations set id=-id where id in (1,2)")
            db.execute("insert into d1_migrations(name) values ('unrecognized')")
            changes = query(db, sql.decode())
            self.assertEqual(changes["wrongPosition"], 2)
            self.assertEqual(changes["missingOrChanged"], 0)
            self.assertEqual(changes["migrations"], expected["migrations"] + 1)

    def test_rejects_changed_queries_untrusted_statements_and_reused_output_paths(self):
        root = self.directory()
        self.assertEqual(cli("--plan", root).returncode, 0)
        original = (root / "accounts.sql").read_bytes()
        self.assertEqual(cli("--plan", root).returncode, 2)
        self.assertEqual((root / "accounts.sql").read_bytes(), original)
        (root / "accounts.sql").write_text("private-text")
        result = cli("--check", root)
        self.assertEqual(result.returncode, 2)
        self.assertNotIn("private-text", result.stdout + result.stderr)
        (root / "accounts.sql").write_bytes(original)
        (root / "plan.json").write_text('{"plan":"bad"}')
        self.assertEqual(cli("--check", root).returncode, 2)

    def test_only_one_bounded_successful_report_without_changes_or_mixed_plans(self):
        root = self.directory()
        root.mkdir()
        path = root / "one.json"
        _, _, real = check.compile_service("mcp", "0" * 32)
        for sample in [
            [], wrapper(real) * 2, [{"success": False, "results": [real]}],
            [{"success": True, "results": [real, real]}],
            [{"success": True, "results": [real], "meta": []}],
            [{"success": True, "results": [real], "meta": {"rows_written": 1}}],
            wrapper({**real, "objects": False}), wrapper({**real, "extra": "private-text"}),
            wrapper({**real, "wrongPosition": -1}),
        ]:
            path.write_text(json.dumps(sample))
            self.assertEqual(check.inspect_result(path, real), ["missing-or-invalid-result"])
        for data in [b"{}", b"\xff", b"{" * 1200, b" " * (check.LIMIT + 1),
                     json.dumps(wrapper(real)).replace('"success":', '"success":true,"success":').encode()]:
            path.write_bytes(data)
            self.assertEqual(check.inspect_result(path, real), ["missing-or-invalid-result"])
        path.write_text(json.dumps(wrapper({**real, "plan": "f" * 32})))
        self.assertEqual(check.inspect_result(path, real), ["plan"])
        link = root / "link"
        link.symlink_to(path)
        self.assertEqual(check.inspect_result(link, real), ["missing-or-invalid-result"])


if __name__ == "__main__":
    unittest.main()
