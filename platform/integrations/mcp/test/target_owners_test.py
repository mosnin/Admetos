"""Independent service review, redaction, compiler and comparison tests."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
from tempfile import TemporaryDirectory
import tomllib
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from target_owners import PUBLISHERS, TOOLS, fixture, launch, write_snapshot
from target_records import fixture as record_fixture, pins_for
from target import build, compare, inputs, owner_contract as contract, owners, review

CLI = TOOLS / "target/compile.py"


class IndependentServices(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        directory = TemporaryDirectory()
        cls.addClassCleanup(directory.cleanup)
        cls.snapshot = Path(directory.name).resolve() / "owners"
        cls.settings = fixture(cls.snapshot)
        inputs.owner_workers(cls.settings)[0]["enabled"] = True
        cls.source = inputs.pretty(cls.settings)
        cls.plan, cls.files, cls.checks = review.candidate(cls.source, cls.snapshot)

    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name).resolve()

    def command(self, passed, *args, program=CLI):
        result = subprocess.run([sys.executable, "-B", program, *args], cwd=self.root, timeout=120, capture_output=True)
        self.assertEqual(result.returncode, 0 if passed else 1, result.stdout[:240])
        self.assertFalse(result.stderr)
        for value in (b"private-owner-value", b"notebooks", b"projects", b"artifactId", b"worker.mjs", b"issuer.invalid"):
            self.assertNotIn(value, result.stdout)
        return json.loads(result.stdout)

    def test_handoff_contains_only_the_one_selected_suspended_service(self):
        target = launch()
        source = self.root / "settings.json"
        source.write_bytes(inputs.pretty(target))
        for app, publisher in PUBLISHERS.items():
            dest = self.root / app
            flags = ["--input", source, "--request-owner", dest, "--app", app,
                     "--publisher", "first-party" if publisher else "independent"]
            result = self.command(True, *flags)
            self.assertEqual(list(dest.iterdir()), [dest / "request.json"])
            data = (dest / "request.json").read_bytes()
            self.assertEqual(json.loads(data), {
                "format": "admetos.mcp-owner-request/v1", "app": app, "name": target["namespace"] + "-mcp-" + app,
                "accountId": target["accountId"], "issuer": target["origins"]["accounts"], "firstParty": publisher,
                "tier": target["tier"], "url": next(r["url"] for r in inputs.owner_workers(target) if r["app"] == app),
            })
            self.assertEqual(result, {
                "format": "admetos.mcp-owner-handoff/v1", "ok": True, "tier": "rehearsal", "firstParty": publisher,
                "requestId": inputs.digest(data), "approved": False, "deployed": False, "verifiedLive": False,
            })
            self.assertFalse(dest.stat().st_mode & 0o077)
            self.assertFalse((dest / "request.json").stat().st_mode & 0o077)
            self.command(False, *flags)
            self.assertEqual((dest / "request.json").read_bytes(), data)

        dest = self.root / "new"
        flags = ["--input", source, "--request-owner", dest, "--app", "notebooks", "--publisher", "first-party"]
        for bad in (flags[:-2], flags[:-1]+["unknown"], flags + ["--owner-input", self.snapshot],
                    flags + ["--app", "projects"], flags[:-3]+["missing", *flags[-2:]],
                    ["--input",source,"--plan","--app","notebooks"], ["--template","--publisher","independent"]):
            self.command(False, *bad)
            self.assertFalse(dest.exists())
        inputs.owner_workers(target)[0]["enabled"] = True
        source.write_bytes(inputs.pretty(target))
        self.command(False, *flags)
        source.write_bytes(self.source)
        self.command(False, *flags)
        self.assertFalse(dest.exists())

    def test_owner_cli_materials_match_the_independent_controller_byte_for_byte(self):
        target = launch()
        incoming = self.root / "incoming"
        incoming.mkdir(mode=0o700)
        expected = {}
        packages = {}
        for i, (app, first_party) in enumerate(PUBLISHERS.items()):
            work = self.root / app
            request = review.request_owner(inputs.pretty(target), work, app,
                                           "first-party" if first_party else "independent")
            materials, controls = work / "build", work / "controls"
            materials.mkdir()
            controls.mkdir()
            owner = self.snapshot / app
            for file in contract.LIMITS.keys() - {"service.json"}:
                (materials / file).write_bytes((owner / file).read_bytes())
            build_id = inputs.digest((owner / "worker.mjs").read_bytes())
            definition = json.loads((owner / "service.json").read_bytes())
            evidence = definition.pop("evidence")
            storage = inputs.SYNTHETIC + f"{i+888:012d}"
            local = {"d1": storage}
            definition.update(format="admetos.mcp-owner-build/v1", workerId=build_id, storage={
                "authority": local, "redemptions": local if i else {"commitment": definition["storage"]["redemptions"]},
            })
            (materials / "build.json").write_bytes(inputs.pretty(definition))

            def call(*args):
                result = subprocess.run(
                    ["node", inputs.SOURCE / "packages/conformance/workspace.mjs", "--package-mcp-worker",
                     work / "request.json", "--expect", request["requestId"], "--materials", materials, *args],
                    cwd=work, capture_output=True, timeout=60,
                    env={"PATH": os.environ["PATH"], "HOME": str(work), "TMPDIR": str(work), "DO_NOT_TRACK": "1"},
                )
                self.assertEqual(result.returncode, 0, result.stderr[:200])
                self.assertFalse(result.stderr)
                self.assertNotIn(storage.encode(), result.stdout)
                self.assertNotIn(b"private-owner-value", result.stdout)
                return json.loads(result.stdout)

            measured = call()
            self.assertEqual(measured["workerId"], build_id)
            self.assertNotIn("artifactId", measured)
            for key in contract.CONTROLS:
                record = {"format": "admetos.mcp-owner-control/v1", "control": key, "decision": "pass",
                          "recordId": evidence[key], "subjectId": measured["subjectId"]}
                (controls / (key + ".json")).write_bytes(inputs.pretty(record))
            package = call("--controls", controls, "--out", incoming / app)
            self.assertEqual(package["subjectId"], measured["subjectId"])
            self.assertFalse(package["signaturesChecked"] or package["approved"] or package["deployed"])
            self.assertTrue(package["written"])
            checked = call("--controls", controls, "--check", incoming / app, "--artifact", package["artifactId"])
            self.assertTrue(checked["reproduced"])
            self.assertFalse(checked["written"])
            self.assertEqual(set(p.name for p in (incoming / app).iterdir()), set(contract.LIMITS))
            service = json.loads((incoming / app / "service.json").read_bytes())
            self.assertEqual(service["storage"]["authority"], contract.d1(storage))
            for key in contract.CONTROLS:
                self.assertEqual(service["evidence"][key], inputs.digest((controls / (key + ".json")).read_bytes()))
            expected[app] = package["artifactId"]
            packages[app] = package
        source = self.root / "review"
        review.prepare_owners(inputs.pretty(target), source, incoming)
        for row in inputs.owner_workers(target):
            app = row["app"]
            data = json.loads((source / "artifacts" / (app + ".json")).read_bytes())
            self.assertEqual(data["artifactId"], expected[app])
            row["artifactId"] = expected[app]
            row["enabled"] = True
        pins = self.root / "pins"
        pins.mkdir()
        selected = pins_for(target, "owner", pins, source, PUBLISHERS)
        record, files, _ = review.candidate(inputs.pretty(selected), incoming)
        self.assertEqual(record["ownerServices"]["artifacts"], expected)
        for release in record["releases"]:
            if release["app"] in packages:
                self.assertEqual(release["releaseId"], packages[release["app"]]["releaseId"])
        self.assertFalse(any(b"private-owner-value" in data for data in files.values()))

    def test_no_deployment_module_or_authority_is_synthesized(self):
        plan, files = self.plan, self.files
        self.assertEqual((plan["services"], plan["databases"], plan["activeProducts"], plan["activeTools"]),
                         (15, 11, 9, 127))
        self.assertEqual(self.checks["distinctDatabases"], 11)
        self.assertFalse(plan["approved"] or plan["deployed"] or plan["verifiedLive"])
        self.assertEqual(plan["suspended"], ["projects"])
        subject = build.subject(plan, "sha256:" + "a" * 64)
        self.assertEqual([r["app"] for r in subject["products"]], sorted([*inputs.products(), "notebooks"]))
        gateway = tomllib.loads(files["apps/mcp/wrangler.toml"].decode())
        self.assertIn({"binding": "MCP_PRODUCT_NOTEBOOKS", "service": "admetos-rehearsal-mcp-notebooks"},
                      gateway["services"])
        self.assertNotIn("projects", json.dumps(gateway))
        products = {r["app"]: r for r in json.loads(files["apps/mcp/definitions.json"])["products"]}
        for row in inputs.owner_workers(self.settings):
            app = row["app"]
            self.assertEqual(products[app]["url"], row["url"])
            self.assertTrue(all(t["readTicket"] == "fixed-single-use" for t in products[app]["tools"]))
            folder = "apps/" + app + "/"
            self.assertEqual(sorted(k for k in files if k.startswith(folder)),
                             [folder + "admetos.app.json", folder + contract.FILE])
            receipt = json.loads(files[folder + contract.FILE])
            self.assertEqual(row["artifactId"], receipt["artifactId"])
            self.assertEqual(receipt["files"]["worker.mjs"]["id"],
                             inputs.digest((self.snapshot / app / "worker.mjs").read_bytes()))
        self.assertNotIn(b"private-owner-value", b"".join(files.values()))
        workspace = self.root / "workspace"
        workspace.mkdir()
        copied = build.stage(workspace, review.sources(inputs.products()), files)
        for app in PUBLISHERS:
            before = "apps/" + app + "/"
            self.assertEqual([key for key in copied if key.startswith(before)], [before + contract.FILE])

    def test_public_command_reconstructs_the_private_materials(self):
        input_path = self.root / "target.json"
        out = self.root / "prepared"
        prepared = launch()
        input_path.write_bytes(inputs.pretty(prepared))
        args = ["--input", input_path, "--owner-input", self.snapshot]
        result = self.command(True, *args, "--prepare-owners", out)
        self.assertEqual((result["ownerWorkers"], result["files"]), (2, 7))
        self.assertFalse(result["approved"] or result["deployed"] or result["verifiedLive"])
        for row in inputs.owner_workers(self.settings):
            app = row["app"]
            self.assertEqual(json.loads((out / "artifacts" / (app + ".json")).read_bytes())["artifactId"],
                             row["artifactId"])
            self.assertEqual(sorted(p.name for p in (out / "reviews" / app).iterdir()),
                             ["admetos.app.json", "tools-list.json"])
        self.command(False, *args, "--prepare-owners", out)
        self.command(False, *args, "--plan")
        input_path.write_bytes(self.source)
        self.command(False, "--input", input_path, "--plan")
        self.command(False, *args, "--prepare-owners", self.root / "forbidden")
        self.command(False, *args, "--owner-input", self.snapshot, "--plan")
        self.command(False, *args, "--plan", "--expect", self.plan["id"])
        render = self.root / "overlay"
        self.command(False, *args, "--render", render)
        self.assertFalse(render.exists())
        args += ["--expect", self.plan["id"]]
        self.command(True, *args, "--render", render)
        report = self.command(True, *args, "--check", render)
        self.assertTrue(report["reproduced"])
        self.assertEqual((report["ownerWorkers"], report["suspendedOwners"], report["suspended"]), (2, 1, []))
        proof = render / "apps/projects/owner-binding.json"
        proof.write_bytes(proof.read_bytes() + b"\n")
        self.command(False, *args, "--check", render)

    def test_preflight_requires_exact_operator_pins_and_private_bindings(self):
        render = self.root / "tree"
        review.publish_local(render, self.files)
        pins = self.plan["ownerServices"]["artifacts"]
        cli = TOOLS / "preflight.py"
        base = ["--root", render, "--suspend", "projects"]
        full = [*base, "--owner-pin", "notebooks=" + pins["notebooks"], "--owner-pin", "projects=" + pins["projects"]]
        self.command(True, *full, program=cli)
        for case in [base, full[:-2], full + full[-2:], full[:-1] + ["projects=" + pins["notebooks"]]]:
            self.command(False, *case, program=cli)
        for name, patch in [
            ("apps/projects/wrangler.toml", b'name = "conflict"'),
            ("apps/web/wrangler.toml", b'\n[[services]]\nbinding="UNEXPECTED"\nservice="admetos-rehearsal-mcp-projects"'),
            ("apps/mcp/wrangler.toml", b'\n[[services]]\nbinding="MCP_PRODUCT_PROJECTS"\nservice="admetos-rehearsal-mcp-projects"'),
        ]:
            path = render / name
            original = path.read_bytes() if path.is_file() else b""
            path.write_bytes(original + patch)
            self.command(False, *full, program=cli)
            if original:
                path.write_bytes(original)
            else:
                path.unlink()

    def test_file_boundary_is_closed_even_before_review(self):
        root = self.root / "inputs"
        target = write_snapshot(root)
        inputs.validate(target, inputs.products(), preparing_owners=True)
        source = root / "projects"
        bad = source / "private-owner-value"
        bad.write_bytes(b"ignored?")
        with self.assertRaises(inputs.Invalid):
            owners.capture(target, root)
        bad.unlink()
        ma = source / "admetos.app.json"
        saved = ma.read_bytes()
        ma.write_bytes(b'{"id":"projects",' + saved[1:])
        with self.assertRaises(ValueError):
            owners.capture(target, root)
        ma.write_bytes(saved)
        other = self.root / "linked"
        os.link(ma, other)
        with self.assertRaises(inputs.Invalid):
            owners.capture(target, root)
        other.unlink()
        other.symlink_to(root, target_is_directory=True)
        with self.assertRaises(inputs.Invalid):
            owners.capture(target, other)
        other.unlink()
        directory = source / "worker.mjs"
        directory.rename(other)
        directory.symlink_to(other)
        with self.assertRaises(inputs.Invalid):
            owners.capture(target, root)
        directory.unlink()
        os.mkfifo(directory)
        with self.assertRaises(inputs.Invalid):
            owners.capture(target, root)
        directory.unlink()
        directory.touch()
        with directory.open("wb") as handle:
            handle.truncate(contract.LIMITS["worker.mjs"] + 1)
        with self.assertRaises(inputs.Invalid):
            owners.capture(target, root)
        other.replace(directory)
        self.assertEqual(len(owners.capture(target, root)), 2)
        for key in contract.LIMITS:
            path = source / key
            value = path.read_bytes()
            path.write_bytes(value + b"\n")
            with self.assertRaises(inputs.Invalid):
                owners.capture(self.settings, root)
            path.write_bytes(value)
        self.assertEqual(len(owners.capture(self.settings, root)), 2)

    def test_private_identity_storage_and_inventory_are_independent_requirements(self):
        root = self.root / "inputs"
        target = write_snapshot(root)
        path = root / "projects/service.json"
        original = json.loads(path.read_bytes())
        before = json.loads((root / "notebooks/service.json").read_bytes())
        for patch in [
            {"app": "notebooks"}, {"issuer": "https://private-owner-value.invalid"},
            {"accountId": "1" * 32}, {"name": "admetos-rehearsal-accounts"}, {"url": "https://projects.admetos.invalid/mcp"},
            {"workersDev": True}, {"previewUrls": True}, {"workersDev": 0}, {"routes": ["*"]}, {"routes": {}},
            {"versionId": before["versionId"]}, {"versionId": "0" * 36}, {"versionId": "ee35d972-b69a-4969-843a-4fa00088f71b"},
            {"storage": before["storage"]}, {"storage": {**original["storage"],
                "redemptions": contract.d1(target["databaseIds"]["mcp"])}},
            {"evidence": before["evidence"]}, {"evidence": {}}, {"evidence": {**original["evidence"],
                "access": original["evidence"]["redemption"]}}, {"evidence": {**original["evidence"],
                "recovery": "sha256:" + "0" * 64}},
            {"other": "must be rejected"}, {"entrypoint": "McpIssuer"}, {"env": {"staging": {}}},
        ]:
            path.write_bytes(inputs.pretty({**original, **patch}))
            with self.subTest(fields=patch.keys()), self.assertRaises(inputs.Invalid):
                owners.capture(target, root)
        path.write_bytes(inputs.pretty(original))
        path = root / "projects/inventory.cdx.json"
        bom = json.loads(path.read_bytes())
        row = bom["components"][0]
        for part in [
            [], [row, row], [{**row, "name": "index.js"}], [{**row, "type": "library"}], [{**row, "bom-ref": "worker:notebooks"}],
            [{**row, "hashes": row["hashes"] * 2}], [{**row, "hashes": [{"alg": "SHA-256", "content": "b" * 64}]}],
        ]:
            path.write_bytes(inputs.pretty({**bom, "components": part}))
            with self.assertRaises(inputs.Invalid):
                owners.capture(target, root)

    def test_incompatible_targets_fail_before_product_startup(self):
        for delta in [
            {"app": "projects"}, {"app": "policy"}, {"app": "mcp"}, {"app": "constructor"},
            {"app": "../secret"}, {"app": "accounts"}, {"url": "https://projects.admetos.invalid/other"},
            {"url": "https://notebooks.admetos.invalid"}, {"url": "https://notebooks.admetos.invalid/mcp%2F"},
            {"url": "https://notebooks.admetos.invalid/../mcp"}, {"url": "https://drive.admetos.invalid/mcp"},
            {"url": "https://policy.admetos.invalid/tools"}, {"artifactId": None}, {"enabled": 1},
            {"service": "admetos-rehearsal-mcp"}, {"firstParty": True}, {"origin": "https://svc.admetos.invalid"},
        ]:
            t = copy.deepcopy(self.settings)
            inputs.owner_workers(t)[0].update(delta)
            with self.subTest(fields=delta.keys()), self.assertRaises(inputs.Invalid):
                inputs.validate(t, inputs.products())
        for records, owners_ in [(["notebooks"], ["notebooks"]), (["mcp-notebooks"], ["notebooks"]),
                                (["xx" + str(i) for i in range(11)], ["yy" + str(i) for i in range(54)])]:
            with self.assertRaises(inputs.Invalid):
                inputs.example(inputs.products(), records=records, owners=owners_)
        t = inputs.example(inputs.products(), owners=["govern"])
        self.assertNotEqual(t["origins"]["policy"], inputs.owner_workers(t)[0]["url"].removesuffix("/mcp"))

    def test_expanded_owner_sets_require_versioned_pins_and_one_complete_review(self):
        count = 64 if os.environ.get("MCP_SERVICE_MATRIX") == "1" else 14
        source = self.root / "owners"
        target = write_snapshot(source, count=count)
        group = target["ownerServices"]
        self.assertEqual(group["format"], inputs.LARGE_OWNERS)
        staged = self.root / "prepared"
        review.prepare_owners(inputs.pretty(target), staged, source)
        publishers = {}
        for row in inputs.owner_workers(target):
            path = staged / "artifacts" / (row["app"] + ".json")
            row["artifactId"] = json.loads(path.read_bytes())["artifactId"]
            row["enabled"] = True
            publishers[row["app"]] = False
        pins_for(target, "owner", self.root, staged, publishers)
        self.assertEqual(group["review"]["pins"]["format"], inputs.LARGE_SERVICE_PINS)
        plan, files, checks = review.candidate(inputs.pretty(target), source)
        self.assertEqual((plan["services"], plan["activeProducts"], plan["activeTools"]),
                         (13 + count, 8 + count, 125 + count))
        self.assertEqual(checks["distinctDatabases"], 11)
        self.assertFalse(plan["approved"] or plan["verifiedLive"] or plan["deployed"])
        tree = self.root / "expanded"
        review.publish_local(tree, files)
        review.verify(tree, files)
        observed = compare.facts(*compare.read_pinned(tree, plan["id"]))
        self.assertEqual(set(observed.enabled), set(publishers) | set(inputs.products()))
        self.assertTrue(all("worker.mjs" not in f for f in files))
        for index in (0, 11, 12, count - 1):
            changed = copy.deepcopy(target)
            inputs.owner_workers(changed)[index]["artifactId"] = inputs.digest(b"different-owner")
            with self.assertRaises(inputs.Invalid):
                review.candidate(inputs.pretty(changed), source)
        for item, previous in [(group, inputs.OWNERS), (group["review"]["pins"], inputs.SERVICE_PINS)]:
            version = item["format"]
            item["format"] = previous
            with self.assertRaises(inputs.Invalid):
                inputs.validate(target, inputs.products())
            item["format"] = version
        group["review"]["proposalId"] = self.settings["ownerServices"]["review"]["proposalId"]
        with self.assertRaises(inputs.Invalid):
            review.candidate(inputs.pretty(target), source)

    def test_version_boundary_preserves_managed_service_and_user_limits(self):
        apps = inputs.products()
        for records in (0, 1, 11, 12):
            for count in (1, 2, 12, 13, 24, 64 - records, 65 - records):
                sizes = ["lab-" + str(i) for i in range(records)] or None
                ids = ["archive" + str(i) for i in range(count)]
                if count + records > 64:
                    with self.assertRaises(inputs.Invalid):
                        inputs.example(apps, records=sizes, owners=ids)
                    continue
                t = inputs.example(apps, records=sizes, owners=ids)
                large = count + records > 12
                self.assertEqual(t["ownerServices"]["format"], inputs.LARGE_OWNERS if large else inputs.OWNERS)
                t["ownerServices"]["format"] = inputs.OWNERS if large else inputs.LARGE_OWNERS
                with self.assertRaises(inputs.Invalid):
                    inputs.validate(t, apps, preparing=True)

    def test_authority_or_artifact_drift_never_publishes_any_file(self):
        target = self.root / "target.json"
        out = self.root / "out"
        for field in ("firstParty", "proposalId", "baseDigest", "artifactId"):
            t = copy.deepcopy(self.settings)
            pins = t["ownerServices"]["review"]["pins"]
            bad = inputs.digest(b"private-owner-value")
            if field == "firstParty":
                pins["services"][0][field] = False
            elif field == "proposalId":
                t["ownerServices"]["review"][field] = bad
            elif field == "baseDigest":
                pins[field] = bad
            else:
                inputs.owner_workers(t)[1][field] = bad
            target.write_bytes(inputs.pretty(t))
            self.command(False, "--input", target, "--owner-input", self.snapshot,
                         "--expect", self.plan["id"], "--render", out)
            self.assertFalse(out.exists())

    def test_comparison_tracks_storage_artifact_and_enablement_separately(self):
        tree = self.root / "overlay"
        review.publish_local(tree, self.files)
        current = compare.facts(*compare.read_pinned(tree, self.plan["id"]))
        target = copy.deepcopy(self.settings)
        inputs.owner_workers(target)[1]["enabled"] = True
        next_plan, next_files, _ = review.candidate(inputs.pretty(target), self.snapshot)
        other = compare.facts(next_plan, next_files)
        diff = compare.difference(current, other, "rollout")
        self.assertEqual((diff["newlyEnabled"], diff["changed"]["ownerArtifacts"], diff["changed"]["workerBindings"]),
                         (1, 0, 1))
        self.assertTrue(diff["ok"])
        self.assertFalse(diff["approved"] or diff["deployed"] or diff["verifiedLive"])
        self.assertEqual(compare.difference(current, other, "isolation")["overlap"]["databases"], 15)
        moved = copy.deepcopy(other)
        moved.owner_artifacts["notebooks"] = inputs.digest(b"new-build")
        moved.resources["databases"][("notebooks", "redemptions")] = inputs.digest(b"new-store")
        diff = compare.difference(current, moved, "rollout")
        self.assertEqual(diff["issues"], ["moved.databases"])
        self.assertEqual(diff["changed"]["ownerArtifacts"], 1)
        changed = copy.deepcopy(self.plan)
        del changed["id"]
        changed["ownerServices"]["artifacts"]["projects"] = inputs.digest(b"new-service")
        changed["id"] = inputs.digest(inputs.canonical(changed))
        changed_files = {**self.files, review.RECORD: inputs.pretty(changed)}
        review.publish_local(self.root / "bad", changed_files)
        with self.assertRaises(ValueError):
            compare.facts(*compare.read_pinned(self.root / "bad", changed["id"]))

    def test_both_profiles_share_one_route_calculation_with_distinct_reviews(self):
        target = record_fixture(1)
        target["ownerServices"] = launch()["ownerServices"]
        prepared = self.root / "prepared"
        review.prepare_owners(inputs.pretty(target), prepared, self.snapshot)
        base = json.loads((prepared / "current.json").read_bytes())
        self.assertEqual(len(base["products"]), 9)
        self.assertIn("lab-a", [item["app"] for item in base["products"]])
        for row in inputs.owner_workers(target):
            row["artifactId"] = self.plan["ownerServices"]["artifacts"][row["app"]]
            row["enabled"] = row["app"] == "projects"
        pins_for(target, "owner", self.root, prepared, PUBLISHERS)
        target["suspended"] = ["drive"]
        plan, files, checks = review.candidate(inputs.pretty(target), self.snapshot)
        self.assertEqual(plan["suspended"], ["drive", "lab-a", "notebooks"])
        self.assertEqual(plan["services"], 16)
        self.assertEqual(plan["activeProducts"], 8)
        self.assertEqual(plan["activeTools"], 105)
        self.assertEqual(plan["databases"], 12)
        self.assertEqual(checks["distinctDatabases"], 10)
        redacted = review.summary(plan, checks, "plan")
        self.assertEqual(redacted["suspended"], ["drive"])
        self.assertEqual((redacted["suspendedRecords"], redacted["suspendedOwners"]), (1, 1))
        self.assertEqual(len(build.subject(plan, "sha256:" + "b" * 64)["products"]), 8)
        tree = self.root / "tree"
        review.publish_local(tree, files)
        before = compare.facts(*compare.read_pinned(tree, plan["id"]))
        self.assertIn("projects", before.enabled)
        self.assertTrue({"notebooks", "drive", "lab-a"}.isdisjoint(before.enabled))


if __name__ == "__main__":
    unittest.main()
