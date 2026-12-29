"""Review and lifecycle tests for generated private record Workers."""
import copy
import itertools
import json
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from target_records import TOOLS, fixture
from target import build, compare, inputs, records, review

CLI = TOOLS / "target/compile.py"


def target_for(pins, enabled=()):
    t = copy.deepcopy(pins)
    for i, item in enumerate(t["recordServices"]["workers"]):
        item["enabled"] = i in enabled
    return t


class RecordTargets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.apps = inputs.products()
        cls.fixture = fixture(2)
        cls.settings = target_for(cls.fixture, {0})
        cls.plan, cls.files, cls.checks = review.candidate(inputs.pretty(cls.settings))

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()

    def run_cli(self, success, *args):
        proc = subprocess.run([sys.executable, "-I", "-B", "-S", CLI, *args], capture_output=True,
                              cwd=self.root, timeout=150)
        self.assertEqual(proc.returncode, 0 if success else 1, proc.stdout[:256])
        self.assertEqual(proc.stderr, b"")
        self.assertNotIn(b"private-operator-value", proc.stdout)
        return json.loads(proc.stdout)

    def test_candidate_pins_every_worker_including_suspended_but_admits_only_active_services(self):
        receipt, files = self.plan, self.files
        self.assertEqual(receipt["services"], 15)
        self.assertEqual(receipt["activeTools"], 126)
        self.assertEqual(receipt["activeProducts"], 9)
        self.assertEqual(receipt["databases"], 13)
        self.assertEqual(self.checks["distinctDatabases"], 12)
        self.assertEqual(receipt["suspended"], ["lab-b"])
        self.assertEqual(receipt["recordServices"]["proposalId"], self.settings["recordServices"]["review"]["proposalId"])
        self.assertTrue(self.checks["passed"] and self.checks["configurationComplete"])
        self.assertFalse(receipt["deployed"] or receipt["approved"] or receipt["verifiedLive"])
        summary = inputs.canonical(review.summary(receipt, self.checks, "check"))
        self.assertNotIn(b"lab-", summary)
        self.assertNotIn(b"proposalId", summary)
        manifest = lambda name: json.loads(files[f"apps/{name}/admetos.app.json"])
        load = lambda name: tomllib.loads(files[f"apps/{name}/wrangler.toml"].decode())
        by_app = {r["app"]: r for r in json.loads(files["apps/mcp/definitions.json"])["products"]}
        self.assertEqual(len(by_app), 10)
        self.assertIn(b"lab-a", files["apps/mcp/wrangler.toml"])
        self.assertNotIn(b"lab-b", files["apps/mcp/wrangler.toml"])
        for row in inputs.record_workers(self.settings):
            app = row["app"]
            cfg = load(app)
            self.assertEqual(cfg, records.config(self.settings, row))
            self.assertEqual(cfg["vars"], {"ISSUER": self.settings["origins"]["accounts"], "PUBLIC_URL": row["origin"]})
            self.assertEqual(cfg["routes"], [])
            self.assertFalse(cfg["workers_dev"] or cfg["preview_urls"])
            self.assertNotIn("services", cfg)
            self.assertEqual(cfg["d1_databases"][0]["database_id"], row["databaseId"])
            self.assertEqual(by_app[app]["url"], manifest(app)["mcp"]["url"])
            self.assertFalse(manifest(app)["publisher"].get("firstParty", False))
            self.assertEqual(by_app[app]["tools"][0]["readTicket"], "fixed-single-use")
            self.assertEqual(manifest(app)["mcp"]["tools"][0]["access"]["principals"], ["person"])
            for file in records.OUTPUTS:
                name = f"apps/{app}/{file}"
                self.assertEqual(receipt["outputs"][name], inputs.digest(files[name]))
        subject = build.subject(receipt, "sha256:" + "0" * 64)
        self.assertEqual([r["app"] for r in subject["products"]], sorted([*self.apps, "lab-a"]))

    def test_preparation_is_offline_in_a_new_directory_and_has_no_grant(self):
        inp, out = self.root / "target.json", self.root / "reviews"
        settings = self.run_cli(True, "--template", "--records", "lab-b,lab-a")
        self.assertIsNone(settings["recordServices"]["review"])
        self.assertEqual(settings, inputs.example(self.apps, ["lab-a", "lab-b"]))
        inp.write_bytes(inputs.pretty(settings))
        prepared = self.run_cli(True, "--input", inp, "--prepare-records", out)
        self.assertFalse(prepared["approved"] or prepared["deployed"] or prepared["verifiedLive"])
        self.assertEqual(prepared["recordWorkers"], 2)
        files = sorted(str(p.relative_to(out)) for p in out.rglob("*") if p.is_file())
        self.assertEqual(files, sorted(["current.json", *[
            f"reviews/{name}/{file}.json" for name, file in itertools.product(["lab-a", "lab-b"], ["admetos.app", "tools-list"])
        ]]))
        self.run_cli(False, "--input", inp, "--plan")
        self.run_cli(False, "--input", inp, "--prepare-records", out)
        self.run_cli(False, "--input", inp, "--prepare-records", self.root / "other", "--expect", self.plan["id"])
        for names in ["", "drive", "lab,lab", "lab,../x", "xx,not_valid", "accounts", "a", "lab-,ok"]:
            self.run_cli(False, "--template", "--records", names)
        self.run_cli(False, "--schema", "--records", "lab")
        inp.write_bytes(inputs.pretty(self.settings))
        self.run_cli(False, "--input", inp, "--prepare-records", self.root / "other")
        self.assertFalse((self.root / "other").exists())

    def test_untrusted_identity_and_activation_fields_do_not_reach_the_generator(self):
        first, second = inputs.record_workers(self.settings)
        for patch in [
            {"app": "drive"}, {"app": "govern"}, {"app": "constructor"}, {"app": "admetos"}, {"app": second["app"]},
            {"origin": "https://localhost"}, {"origin": second["origin"]}, {"origin": "https://public.example.org"},
            {"origin": self.settings["origins"]["accounts"]}, {"origin": "https://mcp.admetos.invalid"},
            {"origin": "https://lab-a.admetos.invalid/mcp"}, {"origin": "https://lab-a.admetos.invalid:8443"},
            {"enabled": 1}, {"enabled": "false"}, {"databaseId": second["databaseId"]},
            {"databaseId": self.settings["databaseIds"]["mcp"]}, {"databaseId": "00000000-0000-0000-0000-000000000000"},
            {"databaseId": "12345678-1234-abcd-a1a1-1a1a1a1a1a1a"},
            {"main": "private-operator-value"}, {"routes": ["expose"]}, {"firstParty": True},
        ]:
            target = copy.deepcopy(self.settings)
            target["recordServices"]["workers"][0].update(patch)
            with self.subTest(field=next(iter(patch))), self.assertRaises(inputs.Invalid):
                inputs.validate(target, self.apps)
        for n in (0, 13):
            with self.assertRaises(inputs.Invalid):
                inputs.example(self.apps, ["app" + str(i) for i in range(n)])
        target = copy.deepcopy(self.settings)
        target["gateway"]["browserOrigins"] = [first["origin"]]
        with self.assertRaises(inputs.Invalid):
            inputs.validate(target, self.apps)
        for key in ("firstParty", "proposalId", "app"):
            target = copy.deepcopy(self.settings)
            pins = target["recordServices"]["review"]["pins"]["services"]
            pins[0][key] = True if key == "firstParty" else pins[1][key]
            with self.assertRaises(inputs.Invalid):
                inputs.validate(target, self.apps)

    def test_stale_or_substituted_review_never_writes_a_tree(self):
        path = self.root / "target.json"
        output = self.root / "declined"
        for key in ("member", "combined", "base", "origin"):
            t = copy.deepcopy(self.settings)
            spec = t["recordServices"]
            new_id = "sha256:" + "a" * 64
            if key == "combined":
                spec["review"]["proposalId"] = new_id
            elif key == "member":
                spec["review"]["pins"]["services"][0]["proposalId"] = new_id
            elif key == "origin":
                spec["workers"][0]["origin"] = "https://private-operator-value.admetos.invalid"
            else:
                t["origins"]["drive"] = "https://private-operator-value.admetos.invalid"
            path.write_bytes(inputs.pretty(t))
            result = self.run_cli(False, "--render", output, "--input", path, "--expect", self.plan["id"])
            self.assertIn("pins", result["error"])
            self.assertFalse(output.exists())

    def test_comparison_checks_the_profile_even_when_the_digest_matches(self):
        for i, (path, replacement) in enumerate([
            ("apps/lab-b/worker-component.json", inputs.pretty(records.component("lab-a"))),
            ("apps/lab-b/wrangler.toml", self.files["apps/drive/wrangler.toml"]),
            ("apps/drive/wrangler.toml", self.files["apps/lab-b/wrangler.toml"]),
        ]):
            receipt = copy.deepcopy(self.plan)
            del receipt["id"]
            receipt["outputs"][path] = inputs.digest(replacement)
            receipt["id"] = inputs.digest(inputs.canonical(receipt))
            root = self.root / str(i)
            review.publish_local(root, {**self.files, path: replacement, review.RECORD: inputs.pretty(receipt)})
            with self.assertRaisesRegex(inputs.Invalid, "record Worker"):
                compare.read_pinned(root, receipt["id"])

    def test_recheck_and_pinned_comparison_cover_generated_files_and_suspension(self):
        out = self.root / "tree"
        review.publish_local(out, self.files)
        before = compare.facts(*compare.read_pinned(out, self.plan["id"]))
        next_target = target_for(self.fixture, {0, 1})
        after, files, checks = review.candidate(inputs.pretty(next_target))
        self.assertNotEqual(after["id"], self.plan["id"])
        self.assertEqual(after["recordServices"], self.plan["recordServices"])
        self.assertEqual(checks["privateProducts"], 10)
        self.assertEqual(checks["reviewedTools"], 127)
        changed = compare.difference(before, compare.facts(after, files), "rollout")
        self.assertTrue(changed["ok"] and changed["manualReviewRequired"])
        self.assertEqual(changed["newlyEnabled"], 1)
        self.assertEqual(changed["changed"]["workerBindings"], 1)
        self.assertEqual(changed["changed"]["productAuthority"], 0)
        for file in records.OUTPUTS:
            path = out / "apps/lab-b" / file
            original = path.read_bytes()
            path.write_bytes(b"private-operator-value")
            with self.assertRaises(inputs.Invalid):
                compare.read_pinned(out, self.plan["id"])
            path.write_bytes(original)
        review.verify(out, self.files)


if __name__ == "__main__":
    unittest.main()
