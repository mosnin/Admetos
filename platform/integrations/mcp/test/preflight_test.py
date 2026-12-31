"""Exercise the release command offline with synthetic top-level renders."""
import json
import re
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
import uuid

SOURCE = Path(__file__).resolve().parents[3]
PROGRAM = SOURCE / "integrations/mcp/preflight.py"


class Preflight(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        for path in (SOURCE / "apps").glob("*/wrangler.toml"):
            target = self.root / path.relative_to(SOURCE)
            target.parent.mkdir(parents=True)
            render = re.sub(r'^database_id\s*=\s*"[^"]*"', lambda _: f'database_id = "{uuid.uuid4()}"',
                            path.read_text(), flags=re.MULTILINE)
            target.write_text(re.sub(r'^MCP_CLIENT_ID\s*=\s*"[^"]*"', 'MCP_CLIENT_ID = "client-fixture"',
                                     render, flags=re.MULTILINE))

        self.policy = self.root / "apps/mcp/definitions.json"
        self.policy.write_bytes((SOURCE / "apps/mcp/definitions.json").read_bytes())

    def check(self, passed, *args, root=None):
        result = subprocess.run([sys.executable, "-B", PROGRAM, "--root", root or self.root, *args],
                                text=True, capture_output=True, check=False)
        self.assertNotIn("private-test-value", result.stdout + result.stderr)
        self.assertEqual(result.returncode, 0 if passed else 1)
        self.assertEqual(result.stderr, "")
        report = json.loads(result.stdout)
        self.assertEqual(report["passed"], passed)
        return report

    def test_placeholders_fail_release_but_are_visible_in_ci(self):
        for target in self.root.glob("apps/*/wrangler.toml"):
            target.write_text(re.sub(r'^database_id\s*=\s*"[^"]*"', 'database_id = "REPLACE_WITH_D1_ID"',
                                     target.read_text(), flags=re.MULTILINE)
                              .replace('MCP_CLIENT_ID = "client-fixture"', 'MCP_CLIENT_ID = ""'))
        src = self.check(True, "--source")
        self.assertFalse(src["configurationComplete"])
        self.assertIn("mcp.MCP_CLIENT_ID", src["placeholders"])
        self.assertEqual(src["privateProducts"] + 3, len(src["placeholders"]) - 1)
        self.assertEqual(self.check(False)["placeholders"], src["placeholders"])

    def test_accepts_an_isolated_render(self):
        result = self.check(True)
        self.assertEqual(result["distinctDatabases"], result["privateProducts"] + 3)
        self.assertTrue(result["configurationComplete"])
        self.assertGreaterEqual(result["reviewedTools"], 125)
        self.assertGreater(result["providerInputs"], 0)

    def test_private_policy_requires_an_independent_identity_and_exactly_one_consumer(self):
        path = self.root / "apps/mcp/wrangler.toml"
        source = path.read_text()
        pin = ("--policy-service", "private-test-value")
        port = '\n[[services]]\nbinding="MCP_POLICY"\nservice="private-test-value"\nentrypoint="McpPolicy"\n'
        mode = source.replace('MCP_PROFILE = "enterprise"', 'MCP_PROFILE = "enterprise"\nMCP_POLICY_TRANSPORT = "service"')
        render = mode + port
        self.check(False, *pin)
        path.write_text(mode.replace('"service"', '"https"'))
        self.check(True)
        for config in [source + port, mode, mode.replace('"service"', '"any"'), render]:
            path.write_text(config)
            self.check(False)
        self.check(False, "--source")
        self.check(False, *pin, *pin)
        self.check(False, "--policy-service", "other-policy")
        self.assertTrue(self.check(True, *pin)["configurationComplete"])
        for bad in [render + port, render + 'environment = "beta"\n',
                    render.replace('"McpPolicy"', '"McpIssuer"'), render.replace('"McpPolicy"', '"default"'),
                    render.replace('entrypoint="McpPolicy"', ""),
                    render.replace('MCP_PROFILE =', 'MCP_POLICY = "private-test-value"\nMCP_PROFILE =')]:
            path.write_text(bad)
            self.check(False, *pin)
        for duplicate in ["admetos-mcp", "admetos-accounts", "admetos-drive", "admetos-events", "bad name"]:
            path.write_text(render.replace("private-test-value", duplicate))
            self.check(False, "--policy-service", duplicate)
        path.write_text(render)
        extra = self.root / "apps/edge/wrangler.toml"
        for variant in [port, port.replace("services", "env.preview.services"),
                        port.replace('"MCP_POLICY"', '"EXTRA"').replace('entrypoint="McpPolicy"', "")]:
            extra.write_text('name = "example-edge"\n' + variant)
            self.check(False, *pin)

    def test_private_resolution_is_an_explicit_enterprise_choice(self):
        path = self.root / "apps/mcp/wrangler.toml"
        source = path.read_text()
        for mode in ("private-reads", "off", "on"):
            path.write_text(source.replace('MCP_BATCH_DISCOVERY = "on"', f'MCP_BATCH_DISCOVERY = "{mode}"'))
            self.assertTrue(self.check(True)["configurationComplete"])

    def test_scoped_metadata_is_canonical_and_bound_to_active_private_products(self):
        path = self.root / "apps/mcp/wrangler.toml"
        source = path.read_text()

        def apply(raw, accepted):
            path.write_text(source.replace('MCP_METADATA_CACHE = "credential"',
                                           "MCP_METADATA_CACHE = '" + raw + "'"))
            report = self.check(accepted)
            if not accepted:
                self.assertIn("mcp.MCP_METADATA_CACHE", report["errors"])

        def setting(*apps):
            return json.dumps({"partition": "credential", "products": list(apps), "v": 1}, separators=(",", ":"))

        good = setting("candor", "drive")
        for raw in [setting(), good, good.replace("credential", "token")]:
            apply(raw, True)
        for raw in [setting("private-test-value"), setting("connections"), setting("drive", "candor"),
                    setting("drive", "drive"), good + " ", good.replace('"v":1', '"v":1,"v":1'),
                    good.replace('"v":1', '"v":true'), good.replace("credential", "global"),
                    setting(*["x" + str(i).zfill(3) for i in range(129)])]:
            apply(raw, False)
        policy = json.loads(self.policy.read_bytes())
        drive = next(p for p in policy["products"] if p["app"] == "drive")
        drive["tools"][0]["readTicket"] = "fixed-single-use"
        self.policy.write_text(json.dumps(policy))
        apply(good, False)

    def test_directory_encoding_is_opt_in(self):
        path = self.root / "apps/mcp/wrangler.toml"
        source = path.read_text()
        for mode in ('MCP_DIRECTORY_ENCODING = "compact"', ""):
            path.write_text(source.replace('MCP_DIRECTORY_ENCODING = "json"', mode))
            self.assertTrue(self.check(True)["configurationComplete"])

    def test_personal_ticket_tools_are_opt_in(self):
        path = self.root / "apps/mcp/wrangler.toml"
        source = path.read_text()
        for mode in ('MCP_TICKET_TOOLS = "guarded"', ""):
            path.write_text(source.replace('MCP_TICKET_TOOLS = "standard"', mode))
            self.assertTrue(self.check(True)["configurationComplete"])

    def test_private_grouped_issuance_requires_an_explicit_mode(self):
        path = self.root / "apps/mcp/wrangler.toml"
        source = path.read_text()
        for mode in ("private-reads", "separate"):
            path.write_text(source.replace('MCP_GROUP_GRANTS = "separate"', f'MCP_GROUP_GRANTS = "{mode}"'))
            self.assertTrue(self.check(True)["configurationComplete"])

    def test_rejects_incomplete_or_replaced_metadata_reviews(self):
        source = self.policy.read_bytes()
        for change in ("missing", "digest", "duplicate", "unbound", "extra", "provider", "route"):
            policy = json.loads(source)
            app = policy["products"][0]
            tool = app["tools"][0]
            if change == "missing":
                policy["products"].pop(0)
            if change == "digest":
                tool["digest"] = "sha256:" + "a" * 64
            if change == "duplicate":
                app["tools"].append(tool)
            if change == "unbound":
                tool["digest"] = "private-test-value"
            if change == "extra":
                tool["trust"] = True
            if change == "provider":
                tool["providerInput"] = True
            if change == "route":
                app["url"] = "https://example.org/elsewhere"
            self.policy.write_text(json.dumps(policy))
            self.check(False)
        self.policy.unlink()
        self.check(False)

    def test_transport_must_be_explicit_and_an_inline_list_can_only_narrow(self):
        path = self.root / "apps/mcp/wrangler.toml"
        text = path.read_text()
        policy = json.loads(self.policy.read_text())
        item = {"app": "notes", "url": "https://notes.example.org/mcp",
                "tools": [{"name": "read", "digest": "sha256:" + "c" * 64}]}
        policy["products"].append(item)
        self.policy.write_text(json.dumps(policy))
        self.check(False)
        item["transport"] = "public"
        self.policy.write_text(json.dumps(policy))
        self.assertTrue(any("Public routes" in r for r in self.check(True)["manualReview"]))
        rows = [{"app": p["app"], "url": p["url"], "binding": "MCP_PRODUCT_" + p["app"].upper().replace("-", "_")}
                for p in policy["products"] if p["transport"] == "service"]
        rows.append({"app": "notes", "url": item["url"], "public": True})
        path.write_text(text.replace('MCP_ROUTES = "reviewed"', "MCP_ROUTES = '" + json.dumps(rows) + "'"))
        self.check(True)
        for mode in ("service", "disabled", "other"):
            item["transport"] = mode
            self.policy.write_text(json.dumps(policy))
            self.check(False)
        path.write_text(text)
        item["transport"] = "disabled"
        self.policy.write_text(json.dumps(policy))
        self.check(True)

    def test_suspension_requires_both_route_and_binding_removal(self):
        path = self.root / "apps/mcp/wrangler.toml"
        self.check(False, "--suspend", "research")
        self.check(False, "--suspend", "other")
        rows = [{"app": p["app"], "url": p["url"], "binding": "MCP_PRODUCT_" + p["app"].upper().replace("-", "_")}
                for p in json.loads(self.policy.read_text())["products"] if p["app"] != "research"]
        render = path.read_text().replace('MCP_ROUTES = "reviewed"', "MCP_ROUTES = '" + json.dumps(rows) + "'")
        path.write_text(render)
        self.check(False, "--suspend", "research")
        path.write_text(re.sub(r'\[\[services\]\]\nbinding = "MCP_PRODUCT_RESEARCH"\nservice = "[^"]+"\n', '', render))
        self.check(False)
        result = self.check(True, "--suspend", "research")
        self.assertEqual(result["suspendedProducts"], 1)
        self.assertTrue(result["manualReview"])

    def test_new_product_can_use_different_storage(self):
        path = self.root / "apps/mcp/wrangler.toml"
        path.write_text(path.read_text() + '\n[[services]]\nbinding = "MCP_PRODUCT_NOTES"\nservice = "notes-svc"\n')
        extra = self.root / "apps/notes/wrangler.toml"
        extra.parent.mkdir()
        extra.write_text('name = "notes-svc"\n[vars]\nPUBLIC_URL = "https://notes.example.org"\n'
                         'ISSUER = "https://accounts.admetos.org"\n')
        self.check(False)
        policy = json.loads(self.policy.read_text())
        policy["products"].append({"app": "notes", "url": "https://notes.example.org/mcp", "transport": "service",
                                   "tools": [{"name": "read", "digest": "sha256:" + "c" * 64}]})
        self.policy.write_text(json.dumps(policy))
        result = self.check(True)
        self.assertTrue(any("additional product" in review for review in result["manualReview"]))
        for value in ["single-use", "fixed-single-use", "other", True, None, {}]:
            tool = policy["products"][-1]["tools"][0]
            tool["readTicket"] = value
            self.policy.write_text(json.dumps(policy))
            valid = value in ("single-use", "fixed-single-use")
            report = self.check(valid)
            if valid:
                self.assertTrue(any("shared redemption store" in line for line in report["manualReview"]))
        del tool["readTicket"]
        self.policy.write_text(json.dumps(policy))
        source = extra.read_text()
        first = (self.root / "apps/mcp/wrangler.toml").read_text()
        duplicate = re.search(r'^database_id\s*=\s*"([^"]+)"', first, re.MULTILINE)[1]
        for ident, passed in [(str(uuid.uuid4()), True), (duplicate, False), ("private-test-value", False),
                              ("REPLACE_WITH_D1_ID", False)]:
            extra.write_text(source + '\n[[d1_databases]]\nbinding = "private-test-value"\n'
                             f'database_id = "{ident}"\n')
            report = self.check(passed)
            if passed:
                self.assertEqual(report["distinctDatabases"], result["distinctDatabases"] + 1)
        extra.write_text(source)
        extra.write_text(extra.read_text().replace("notes-svc", "wrong-worker"))
        self.check(False)

    def test_sensitive_fields_are_never_in_the_error_report(self):
        path = self.root / "apps/mcp/wrangler.toml"
        text = path.read_text()
        for setting in ['POLICY_SECRET = "private-test-value"', 'MCP_CLIENT_SECRET = "private-test-value"',
                        'invalid = private-test-value']:
            path.write_text(text.replace("[vars]", "[vars]\n" + setting))
            self.check(False, "--source")

    def test_confines_private_issuer_and_gateway_objects_to_the_gateway(self):
        for app, config in [
            ("edge", '[[services]]\nbinding="private-test-value"\nservice="admetos-accounts"\nentrypoint="McpIssuer"'),
            ("web", '[[env.preview.services]]\nbinding="MCP_ACCOUNTS"\nservice="admetos-accounts"\nentrypoint="McpIssuer"'),
            ("cards", '[[durable_objects.bindings]]\nname="private-test-value"\nclass_name="McpProofStore"\nscript_name="admetos-mcp"'),
            ("mcp", '[[migrations]]\ntag="v7"\ndeleted_classes=["McpProofStore"]'),
            ("mcp", '[[migrations]]\ntag="v6"\nnew_sqlite_classes=["Unused"]'),
        ]:
            path = self.root / "apps" / app / "wrangler.toml"
            before = path.read_text()
            with self.subTest(app=app, config=config.splitlines()[0]):
                path.write_text(before + "\n" + config + "\n")
                try:
                    self.check(False)
                finally:
                    path.write_text(before)

    def test_independent_config_drift_is_detected(self):
        for app, old, new in [
            ("mcp", "https://govern.sh", "https://invalid host"),
            ("mcp", "https://govern.sh", "https://policy.local"),
            ("mcp", "https://govern.sh", "https://example.org/.base"),
            ("mcp", 'MCP_PROFILE = "enterprise"', 'MCP_PROFILE = "development"'),
            ("mcp", 'MCP_METADATA_CACHE = "credential"', 'MCP_METADATA_CACHE = "shared"'),
            ("accounts", 'MCP_KEY_RECHECK = "compare"', 'MCP_KEY_RECHECK = "stale"'),
            ("accounts", 'MCP_PUBLIC_RECHECK = "compare"', 'MCP_PUBLIC_RECHECK = "skip"'),
            ("mcp", 'MCP_SEARCH_VIEW = "compatible"', 'MCP_SEARCH_VIEW = "url"'),
            ("mcp", 'MCP_TICKET_TOOLS = "standard"', 'MCP_TICKET_TOOLS = "all"'),
            ("mcp", 'MCP_DIRECTORY_ENCODING = "json"', 'MCP_DIRECTORY_ENCODING = "small"'),
            ("mcp", 'MCP_GROUP_GRANTS = "separate"', 'MCP_GROUP_GRANTS = "all"'),
            ("mcp", 'MCP_BATCH_DISCOVERY = "on"', 'MCP_BATCH_DISCOVERY = "maybe"'),
            ("mcp", "MCP_BROWSER_ORIGINS = '[]'", "MCP_BROWSER_ORIGINS = '[\"*\"]'"),
            ("mcp", 'class_name = "OperationStore"', 'class_name = "Other"'),
            ("mcp", 'class_name = "McpProofStore"', 'class_name = "Other"'),
            ("mcp", 'entrypoint = "McpIssuer"', 'entrypoint = "Other"'),
            ("mcp", 'new_sqlite_classes = ["McpProofStore"]', 'new_sqlite_classes = []'),
            ("mcp", 'new_sqlite_classes = ["McpProofStore"]', 'new_classes = ["McpProofStore"]'),
            ("mcp", 'class_name = "McpProofStore"', 'class_name = "McpProofStore"\nscript_name = "private-test-value"'),
            ("mcp", 'new_sqlite_classes = ["OperationStore"]', 'new_sqlite_classes = []'),
            ("mcp", 'service = "admetos-drive"', 'service = "admetos-events"'),
            ("mcp", 'binding = "MCP_PRODUCT_DRIVE"', 'binding = "MCP_PRODUCT_EVENTS"'),
            ("mcp", "https://mcp.admetos.org", "https://mcp.example.org"),
            ("collab", 'entrypoint = "DriveStore"', 'entrypoint = "Other"'),
            ("research", 'ISSUER = "https://accounts.admetos.org"', 'ISSUER = "https://accounts.example.org"'),
        ]:
            path = self.root / "apps" / app / "wrangler.toml"
            text = path.read_text()
            with self.subTest(app=app, field=old):
                self.assertIn(old, text)
                path.write_text(text.replace(old, new))
                try:
                    self.check(False)
                finally:
                    path.write_text(text)


if __name__ == "__main__":
    unittest.main()
