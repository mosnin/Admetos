"""Offline assurance for the deployment target compiler. No account or API."""
from __future__ import annotations

import copy
import itertools
import json
import os
import subprocess
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch
from uuid import UUID

TOOLS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(TOOLS))

import preflight
from target import build, compare, inputs, review, workers

CLI = TOOLS / "target/compile.py"
PRIVATE = "private-test-value"


def local_stage():
    stage = inputs.example(inputs.products())
    stage.update({
        "tier": "staging", "accountId": "1" * 32, "namespace": "admetos-test-worker",
        "clientIds": {"mcp": "test_gateway_client", "web": "test_web_client"},
    })
    stage["databaseIds"] = {k: str(UUID(int=i)) for i, k in enumerate(stage["databaseIds"], 1)}
    stage["origins"] = {k: f"https://{k}.stage.admetos.org" for k in stage["origins"]}
    return stage


class TestTargets(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.apps = inputs.products()
        cls.fixture = inputs.example(cls.apps)
        cls.raw = inputs.pretty(cls.fixture)
        cls.review, cls.files, cls.checks = review.candidate(cls.raw)

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name).resolve()
        self.input = self.root / "settings.json"
        self.input.write_bytes(self.raw)
        self.output = self.root / "overlay"

    def command(self, ok, *args, script=CLI):
        result = subprocess.run([sys.executable, "-I", "-B", "-S", script, *args], cwd=self.root,
                                capture_output=True, check=False, timeout=120)
        self.assertEqual(result.returncode, 0 if ok else 1, result.stdout[:500])
        self.assertEqual(result.stderr, b"")
        self.assertNotIn(PRIVATE.encode(), result.stdout)
        output = json.loads(result.stdout)
        if not ok:
            self.assertFalse(output["ok"])
            self.assertFalse(output["approved"])
            self.assertFalse(output["deployed"])
        return output

    def test_registration_over_a_pipe_larger_than_the_kernel_buffer(self):
        # Vite may leave fd 0 nonblocking. The plan and release data must
        # be independent of pipe size, write scheduling and JSON whitespace.
        run = subprocess.run
        written = []

        def padded(command, **options):
            self.assertEqual(Path(command[-1]).name, "products.mjs")
            options["input"] = b" " * (2 * 1024 * 1024) + options["input"]
            written.append(len(options["input"]))
            return run(command, **options)

        with patch.object(review.subprocess, "run", padded):
            record, files, checks = review.candidate(self.raw)
        self.assertEqual(len(written), 1)
        self.assertEqual((record, files, checks), (self.review, self.files, self.checks))
        self.assertIn("integrations/mcp/target/payload.mjs", review.sources(self.apps))

    def test_reproduction_complete_release_from_an_independent_working_directory(self):
        self.assertEqual(self.command(True, "--template"), self.fixture)
        self.assertEqual(self.command(True, "--schema"), inputs.schema(self.apps))
        plan = self.command(True, "--input", self.input, "--plan")
        self.assertEqual(plan["id"], self.review["id"])
        self.assertEqual(plan["id"], inputs.digest(inputs.canonical({k: v for k, v in self.review.items() if k != "id"})))
        self.assertEqual(plan["activeProducts"], 8)
        self.assertEqual(plan["activeTools"], 125)
        self.assertEqual(plan["services"], 13)
        self.assertEqual(plan["databases"], 11)
        self.assertEqual(plan["providerInputs"], 38)
        self.assertEqual(plan["links"], {"eventPublishers": [], "billingClients": []})
        self.assertEqual(plan["externalBindings"], {
            "accounts": ["MAIL_FROM", "OPERATOR_USER_IDS"], "billing": ["OPERATOR_USER_IDS"], "edge": ["ROUTES"],
        })
        self.assertEqual(plan["tier"], "rehearsal")
        self.assertFalse(plan["verifiedLive"])
        self.assertNotIn("rehearsal_gateway", json.dumps(plan))
        args = ["--input", self.input, "--expect", plan["id"]]
        self.command(True, *args, "--render", self.output)
        self.assertEqual(set(self.files), {p.relative_to(self.output).as_posix() for p in self.output.rglob("*") if p.is_file()})
        for name, content in self.files.items():
            self.assertEqual((self.output / name).read_bytes(), content)
            self.assertEqual((self.output / name).stat().st_mode & 0o077, 0)
        verified = self.command(True, *args, "--check", self.output)
        self.assertTrue(verified["reproduced"])
        self.assertFalse(verified["approved"])
        self.assertFalse(verified["deployed"])
        self.assertEqual(preflight.inspect(self.output, False, []), self.checks)
        with self.assertRaises(FileExistsError):
            review.publish_local(self.output, self.files)
        review.verify(self.output, self.files)

    def test_materials_tree_uses_the_pinned_source_and_generated_configuration(self):
        root = self.root / "work"
        sources = review.sources(self.apps)
        stage = build.stage(root, sources, self.files)
        build.verify_copy(root, stage)
        for name in self.files:
            self.assertEqual((root / name).read_bytes(), self.files[name])
        self.assertFalse((root / "node_modules").exists())
        self.assertFalse(list((root / "apps/web/dist").iterdir()))
        self.assertFalse(any(p.is_symlink() or p.name.startswith(".") for p in root.rglob("*")))
        self.assertFalse((root / "apps/web/src/components/jiggicons").exists())
        self.assertEqual(len(list(root.glob("apps/*/wrangler.toml"))), 13)
        self.assertIn("e2e/workerd/components.mjs", stage)
        self.assertIn("apps/candor/scripts/licences.ts", stage)
        self.assertIn("packages/site-kit/ecosystem.json", stage)
        (root / "apps/mcp/definitions.json").write_text(PRIVATE)
        with self.assertRaises(inputs.Invalid):
            build.verify_copy(root, stage)
        with self.assertRaises(inputs.Invalid):
            build.stage(self.root / "two", {**sources, "package.json": "sha256:" + "0" * 64}, self.files)

    def test_target_build_rejects_unpinned_or_ambiguous_inputs_before_installation(self):
        script = TOOLS / "target/build.py"
        cache = self.root / "v10"
        cache.mkdir()
        out = self.root / "workers.cdx.json"
        out.write_text(PRIVATE)
        review.publish_local(self.output, self.files)
        args = ["--check", self.output, "--input", self.input, "--expect", self.review["id"], "--store", cache]
        for extra in [[], ["--sbom", out], ["--sbom", self.output / "new.json"], ["--store", cache],
                      ["--expect-sbom", PRIVATE], ["--sbom", out, "--sbom", out]]:
            self.command(False, *args, *extra, script=script)
        self.assertEqual(out.read_text(), PRIVATE)
        self.assertFalse((self.output / "new.json").exists())
        review.verify(self.output, self.files)

    def test_canonical_routes_and_executable_registration_fields(self):
        for app in self.apps:
            name = inputs.MANIFEST_NAMES.get(app, "admetos.app.json")
            row = json.loads(self.files[f"apps/{app}/{name}"])
            self.assertEqual(row["mcp"]["url"], self.fixture["origins"][app] + "/mcp")
            self.assertTrue(all(value.startswith(self.fixture["origins"][app] + "/") for value in row["auth"]["redirectUris"]))
            if app == "messaging":
                self.assertEqual(row["events"]["subscribes"][0]["endpoint"], self.fixture["origins"][app] + "/v1/events")
            if app == "drive":
                self.assertEqual(row["homepage"], self.fixture["origins"]["accounts"] + "/drive")
                self.assertEqual(row["objects"][0]["url"], self.fixture["origins"][app] + "/files/{id}")
        for item in self.review["releases"]:
            self.assertNotEqual(item["sourceRelease"], item["releaseId"])
            self.assertFalse(item["applied"])
            self.assertFalse(item["runtimeChecked"])
            self.assertFalse(item["approved"])
        self.assertEqual(len({row["registeredBinding"] for row in self.review["releases"]}), len(self.apps))

    def test_all_suspension_subsets_match_routes_and_keep_non_gateway_dependencies(self):
        source = preflight.definitions(inputs.SOURCE)
        origin = self.fixture["origins"]
        for bits in itertools.product((False, True), repeat=len(self.apps)):
            skip = [key for key, disabled in zip(self.apps, bits, strict=True) if disabled]
            target = {**self.fixture, "suspended": skip}
            inputs.validate(target, self.apps)
            registry, routes = workers.target_registry(source, target)
            configs = workers.worker_configs(target, self.apps, routes)
            current = preflight.configured_routes(routes, {r["app"]: r for r in registry["products"]})
            enabled = set(self.apps) - set(skip)
            self.assertEqual(set(current), enabled)
            for app in enabled:
                self.assertEqual(current[app]["url"], origin[app] + "/mcp")
            services = {entry["binding"]: entry["service"] for entry in configs["mcp"]["services"]}
            products = {k: v for k, v in services.items() if k.startswith("MCP_PRODUCT_")}
            self.assertEqual(products, {"MCP_PRODUCT_" + app.upper(): "admetos-rehearsal-" + app for app in enabled})
            self.assertEqual(services["MCP_ACCOUNTS"], "admetos-rehearsal-accounts")
            self.assertEqual(configs["collab"]["services"][0]["service"], "admetos-rehearsal-drive")
            self.assertEqual(len(configs), 13)

    def test_every_resource_is_named_in_the_new_namespace(self):
        stage = local_stage()
        stage["origins"]["mcp"] = stage["origins"]["accounts"] + "/mcp/workspaces"
        stage["gateway"].update({"metadataCache": "off", "batchDiscovery": "private-reads",
                                 "groupGrants": "private-reads",
                                 "publicRecheck": "read", "keyRecheck": "read"})
        stage["suspended"] = ["drive"]
        stage["gateway"]["browserOrigins"] = ["https://assistant.stage.admetos.org"]
        evidence, files, checked = review.candidate(inputs.pretty(stage))
        self.assertEqual(evidence["databases"], 11)
        self.assertEqual(checked["distinctDatabases"], 10)
        self.assertEqual(evidence["activeTools"], 104)
        self.assertEqual(evidence["browserOrigins"], 1)
        self.assertNotEqual(evidence["id"], self.review["id"])
        self.assertNotIn("stage.admetos.org", json.dumps(review.summary(evidence, checked, "plan")))
        for path, content in files.items():
            if not path.endswith(".toml"):
                continue
            cfg = tomllib.loads(content.decode())
            app = Path(path).parent.name
            self.assertEqual(cfg["name"], stage["namespace"] + "-" + app)
            self.assertEqual(cfg["account_id"], stage["accountId"])
            self.assertFalse(cfg["workers_dev"] or cfg["preview_urls"])
            self.assertNotIn("env", cfg)
            for key in workers.EXTERNAL.get(app, ()):
                self.assertNotIn(key, cfg["vars"])
            self.assertTrue(all(s["service"].startswith(stage["namespace"] + "-") for s in cfg.get("services", [])))
            if app in stage["databaseIds"]:
                db, = cfg["d1_databases"]
                self.assertEqual(db["database_name"], stage["namespace"] + "-" + app)
                self.assertEqual(db["database_id"], stage["databaseIds"][app])
            if app == "drive":
                self.assertEqual(cfg["r2_buckets"][0]["bucket_name"], cfg["name"])
            if app == "events":
                self.assertEqual(cfg["queues"]["consumers"][0]["dead_letter_queue"], cfg["name"] + "-dlq")
                self.assertEqual(cfg["queues"]["producers"][0]["queue"], cfg["name"])
            if app == "accounts":
                self.assertEqual(cfg["vars"]["MCP_ORIGIN"], stage["origins"]["mcp"])
            if app == "mcp":
                self.assertEqual(cfg["vars"]["MCP_METADATA_CACHE"], "off")
                self.assertEqual(cfg["vars"]["MCP_BATCH_DISCOVERY"], "private-reads")
                self.assertEqual(cfg["vars"]["MCP_GROUP_GRANTS"], "private-reads")
                self.assertNotIn("MCP_PRODUCT_DRIVE", workers.bindings(cfg))
                self.assertNotIn("MCP_CLIENT_SECRET", cfg["vars"])

    def test_all_optional_service_link_combinations(self):
        routes = [(key, name, app) for key, (name, apps) in inputs.LINKS.items() for app in apps]
        self.assertEqual(len(routes), 7)
        owners = {app for _, _, app in routes}
        templates = {app: preflight.load(inputs.SOURCE, app)["vars"] for app in owners}
        for bits in itertools.product([False, True], repeat=len(routes)):
            target = copy.deepcopy(self.fixture)
            for selected, (key, _, app) in zip(bits, routes):
                if selected:
                    target["links"][key].append(app)
            inputs.validate(target, self.apps)
            fields = {app: workers.variables(app, templates[app], target, "reviewed") for app in owners}
            for selected, (_, name, app) in zip(bits, routes):
                url = target["origins"][workers.ENDPOINTS[name]]
                self.assertEqual(fields[app].get(name), url if selected else None)
            self.assertEqual(fields["cards"]["AGENTCARD_LIVE"], "")

    def test_changes_break_exact_file_or_target_equality(self):
        review.publish_local(self.output, self.files)
        for key, contents in self.files.items():
            p = self.output / key
            p.write_bytes(b"!" + contents[1:])
            with self.assertRaises(inputs.Invalid):
                review.verify(self.output, self.files)
            p.unlink()
            with self.assertRaises(inputs.Invalid):
                review.verify(self.output, self.files)
            p.write_bytes(contents)
        extra = self.output / "apps/mcp/.dev.vars"
        extra.write_text(PRIVATE)
        with self.assertRaises(inputs.Invalid):
            review.verify(self.output, self.files)
        extra.unlink()
        self.input.write_bytes(self.raw + b"\n")
        self.command(False, "--input", self.input, "--expect", self.review["id"], "--render", self.root / "changed")
        self.assertFalse((self.root / "changed").exists())

    def test_rejects_links_aliases_and_partial_directories(self):
        self.assertEqual(self.input.stat().st_nlink, 1)
        review.publish_local(self.output, self.files)
        file = self.output / "apps/mcp/definitions.json"
        other = self.root / "other"
        file.rename(other)
        file.symlink_to(other)
        with self.assertRaises(inputs.Invalid):
            review.verify(self.output, self.files)
        file.unlink()
        os.link(other, file)
        with self.assertRaises(inputs.Invalid):
            review.verify(self.output, self.files)
        other.unlink()
        sub = self.output / "apps/web"
        sub.rename(other)
        sub.symlink_to(other, target_is_directory=True)
        with self.assertRaises(inputs.Invalid):
            review.verify(self.output, self.files)
        link = self.root / "alias"
        link.symlink_to(self.root, target_is_directory=True)
        with self.assertRaises(inputs.Invalid):
            review.publish_local(link / "out", self.files)
        self.command(False, "--input", link / self.input.name, "--plan")
        self.input.unlink()
        os.mkfifo(self.input)
        self.command(False, "--input", self.input, "--plan")
        cycle = self.root / PRIVATE
        cycle.symlink_to(cycle)
        self.command(False, "--input", cycle, "--plan")
        self.command(False, "--mode", "isolation", "--before", cycle, "--after", self.root,
                     "--before-id", self.review["id"], "--after-id", self.review["id"], script=TOOLS / "target/compare.py")

    def test_rejects_unknown_duplicate_large_or_malformed_inputs_without_echoing_values(self):
        for bad in (
            b"", b"\xff", b"{}", self.raw.replace(b'"gateway":', b'"gateway": {}, "gateway":'),
            self.raw.replace(b'"metadataCache":', b'"metadataCache": null, "metadataCache":'),
            b"[" * 1400 + b"]" * 1400, self.raw + b" " * inputs.FILE_LIMIT,
            inputs.pretty({**self.fixture, PRIVATE: PRIVATE}),
            inputs.pretty({**self.fixture, "clientIds": {"mcp": "amk_" + PRIVATE, "web": "rehearsal_web"}}),
            self.raw.replace(b"rehearsal_gateway", b"rehearsal_gateway\\n" + PRIVATE.encode()),
            self.raw.replace(b"mcp.admetos.invalid", b"mcp.admetos.invalid?" + PRIVATE.encode()),
        ):
            self.input.write_bytes(bad)
            self.command(False, "--plan", "--input", self.input)
        for args in (
            [PRIVATE], ["--input", PRIVATE], ["--plan", "--input", PRIVATE, "--input", self.input],
            ["--render", self.output, "--input", self.input], ["--plan", "--check", self.output],
            ["--plan", "--expect", PRIVATE], ["--check", self.output, "--input", self.input, "--expect", PRIVATE],
        ):
            self.command(False, *args)
        self.assertFalse(self.output.exists())

    def test_isolation_and_closed_fields(self):
        listed = local_stage()
        inputs.validate(listed, self.apps)
        reject = [
            ("origins", "mcp", "http://mcp.stage.admetos.org"),
            ("origins", "mcp", "https://mcp.stage.admetos.org/%2faccount"),
            ("origins", "mcp", "https://accounts.stage.admetos.org"),
            ("origins", "mcp", "https://accounts.stage.admetos.org/mcp"),
            ("origins", "mcp", "https://accounts.stage.admetos.org/mcp/apps"),
            ("origins", "mcp", "https://billing.stage.admetos.org/x"),
            ("origins", "mcp", "https://user@host.org"),
            ("origins", "mcp", "https://localhost.localhost"),
            ("origins", "mcp", "https://host.test"),
            ("origins", "mcp", "https://host.example.com"),
            ("origins", "mcp", "https://192.0.2.1"),
            ("origins", "mcp", "https://host.org:443"),
            ("origins", "mcp", "https://host.org:8443"),
            ("origins", "mcp", "https://host.org/a/.."),
            ("origins", "accounts", "https://accounts.admetos.org"),
            ("origins", "drive", "https://accounts.stage.admetos.org"),
            ("origins", "drive", "https://drive.admetos.invalid"),
            ("origins", "web", "https://site.invalid/\nextra"),
            ("gateway", "metadataCache", "forever"),
            ("gateway", "metadataCache", {"partition": "token", "products": ["drive", "drive"], "v": 1}),
            ("gateway", "metadataCache", {"partition": "person", "products": ["drive"], "v": 1}),
            ("gateway", "metadataCache", {"partition": "token", "products": ["drive"], "v": True}),
            ("gateway", "batchDiscovery", True),
            ("gateway", "groupGrants", "always"),
            ("gateway", "ticketTools", "all"),
            ("gateway", "directoryEncoding", "small"),
            ("gateway", "browserOrigins", ["*"]),
            ("gateway", "browserOrigins", ["https://accounts.admetos.org"]),
            ("links", "billingClients", ["messaging"]),
            ("links", "billingClients", "drive"),
            ("links", "eventPublishers", ["drive", "drive"]),
            ("links", "eventPublishers", ["NON_PRODUCT"]),
            ("links", "audit", []),
            ("gateway", "browserOrigins", ["https://a.site.org/path"]),
            ("gateway", "browserOrigins", ["https://a.site.org"] * 2),
            ("gateway", "browserOrigins", ["https://a.site.org"] * 129),
            ("gateway", "MCP_CLIENT_SECRET", PRIVATE),
            ("gateway", "services", []),
            ("databaseIds", "mcp", listed["databaseIds"]["drive"]),
            ("databaseIds", "billing", str(UUID(int=0))),
            ("databaseIds", "research", self.fixture["databaseIds"]["research"]),
            ("databaseIds", "unknown", str(UUID(int=130))),
            ("clientIds", "mcp", listed["clientIds"]["web"]),
            ("clientIds", "web", "REPLACE_WITH_CLIENT_ID"),
            ("clientIds", "mcp", "rehearsal_test"),
            ("clientIds", "mcp", "A.b-c_d?"),
        ]
        for field, key, bad in reject:
            value = copy.deepcopy(listed)
            value[field][key] = bad
            with self.subTest(field=field, key=key), self.assertRaises(ValueError):
                inputs.validate(value, self.apps)
        for field, bad in [
            ("namespace", "admetos"), ("namespace", "admetos-qa/../../secrets"),
            ("namespace", "a" * 40), ("tier", "preview"), ("accountId", inputs.EXAMPLE_ACCOUNT),
            ("suspended", ["drive", "drive"]), ("suspended", ["events"]), ("suspended", ["missing"]),
            ("suspended", True), ("origins", []), ("issuer", "https://test.invalid"),
            ("vars", {}), ("namespace", inputs.EXAMPLE_NAMESPACE),
        ]:
            with self.subTest(field=field), self.assertRaises(ValueError):
                inputs.validate({**listed, field: bad}, self.apps)
        for field in self.fixture:
            incomplete = self.fixture.copy()
            incomplete.pop(field)
            with self.assertRaises(ValueError):
                inputs.validate(incomplete, self.apps)

    def test_no_cross_service_alias_or_unreviewed_variable(self):
        with self.assertRaises(ValueError):
            workers.variables("mcp", {"POLICY_SECRET": PRIVATE}, self.fixture, "reviewed")
        with self.assertRaises(ValueError):
            workers.toml({"vars": {"bad\nkey": PRIVATE}})
        with self.assertRaises(ValueError):
            workers.toml({"vars": {"flag": None}})
        value = {"x": "quotes \"{}\" and a line break\n", "vars": {"x": "\\\\"}, "sections": [{"x": ["y"]}]}
        self.assertEqual(tomllib.loads(workers.toml(value).decode()), value)
        cfg = preflight.load(inputs.SOURCE, "mcp")
        cfg["services"].append({"binding": "MCP_PROOFS", "service": "other"})
        with self.assertRaises(ValueError):
            workers.bindings(cfg)

    def test_pinned_comparison_never_trusts_a_hash_supplied_by_an_overlay(self):
        review.publish_local(self.output, self.files)
        stage = local_stage()
        stage["suspended"] = ["cards", "drive"]
        other = self.root / "next"
        right, generated, _ = review.candidate(inputs.pretty(stage))
        review.publish_local(other, generated)
        cli = TOOLS / "target/compare.py"
        pair = ["--before", self.output, "--before-id", self.review["id"], "--after", other, "--after-id", right["id"]]
        isolated = self.command(True, *pair, "--mode", "isolation", "--require-separate-accounts", script=cli)
        self.assertTrue(isolated["manualReviewRequired"])
        self.assertEqual(set(isolated["overlap"].values()), {0})
        self.assertFalse(isolated["approved"])
        self.assertNotIn("stage.admetos.org", json.dumps(isolated))
        moved = self.command(False, *pair, "--mode", "rollout", script=cli)
        self.assertEqual(moved["removedOrPaused"], 2)
        self.assertIn("changed.account", moved["issues"])
        self.assertIn("moved.databases", moved["issues"])
        self.assertIn("moved.workers", moved["issues"])
        self.assertEqual(moved["changed"]["registrations"], 10)
        self.assertEqual(moved["changed"]["productAuthority"], 8)
        self.command(False, *pair[:-1], self.review["id"], "--mode", "isolation", script=cli)
        self.command(False, *pair, "--mode", "rollout", "--require-separate-accounts", script=cli)
        filename = "apps/accounts/wrangler.toml"
        altered = generated[filename] + b"\n# " + PRIVATE.encode() + b"\n"
        (other / filename).write_bytes(altered)
        self.command(False, *pair, "--mode", "isolation", script=cli)
        # Replacing the changed output's digest in the receipt must not
        # suffice. Even a locally self-consistent new receipt has a new id.
        right["outputs"][filename] = inputs.digest(altered)
        (other / review.RECORD).write_bytes(inputs.pretty(right))
        self.command(False, *pair, "--mode", "isolation", script=cli)
        right.pop("id")
        right["id"] = inputs.digest(inputs.canonical(right))
        (other / review.RECORD).write_bytes(inputs.pretty(right))
        self.command(False, *pair, "--mode", "isolation", script=cli)

    def test_detects_shared_resources_across_different_worker_names_and_apps(self):
        before = compare.facts(self.review, self.files)
        stage = local_stage()
        snapshot, files, _ = review.candidate(inputs.pretty(stage))
        right = compare.facts(snapshot, files)
        # Independently vary every resource bucket, including a cross-app
        # collision. Duplicated queue references count as one shared queue.
        for key in ["workers", "databases", "buckets", "queues", "clients"]:
            modified = copy.deepcopy(right)
            values = list(before.resources[key].values())
            for label in modified.resources[key]:
                modified.resources[key][label] = values[0]
            output = compare.difference(before, modified, "isolation")
            self.assertEqual(output["issues"], ["shared." + key])
            self.assertEqual(output["overlap"][key], 1)
        clone = compare.difference(before, before, "isolation")
        self.assertEqual(clone["overlap"], {
            "workers": 13, "databases": 11, "buckets": 1, "queues": 2,
            "clients": 2, "serviceHosts": 13, "crossBrowserTrust": 0,
        })
        right.browser.add(self.fixture["origins"]["web"])
        self.assertEqual(compare.difference(before, right, "isolation")["issues"], ["shared.crossBrowserTrust"])
        right.browser.clear()
        right.account = before.account
        self.assertTrue(compare.difference(before, right, "isolation")["ok"])
        self.assertEqual(compare.difference(before, right, "isolation", separate=True)["issues"], ["shared.account"])

    def test_metadata_scope_requires_review_and_cannot_enable_an_ineligible_product(self):
        record, files, _ = review.candidate(inputs.pretty(self.fixture))
        before = compare.facts(record, files)
        after = copy.deepcopy(self.fixture)
        scope = {"v": 1, "partition": "credential", "products": ["candor", "drive"]}
        after["gateway"]["metadataCache"] = scope
        record, files, _ = review.candidate(inputs.pretty(after))
        latest = compare.facts(record, files)
        self.assertEqual(latest.settings["MCP_METADATA_CACHE"], inputs.canonical(scope).decode())
        delta = compare.difference(before, latest, "rollout")
        self.assertTrue(delta["manualReviewRequired"])
        self.assertEqual(delta["changed"]["settings"], ["MCP_METADATA_CACHE"])
        for name, suspended in (("unknown", []), ("connections", []), ("drive", ["drive"])):
            scope["products"] = [name]
            after["suspended"] = suspended
            with self.assertRaises(inputs.Invalid):
                review.candidate(inputs.pretty(after))

    def test_inventory_binds_the_authority_and_all_active_service_edges(self):
        def service(app, **properties):
            return {"name": app, "bom-ref": "service:" + app, "properties": [
                {"name": "com.admetos.mcp:" + key, "value": value} for key, value in properties.items()]}

        pins = {"releaseId": inputs.digest(b"test peer"), "conformanceId": inputs.digest(b"test evidence")}
        owners = {"owner" + str(i): inputs.digest(str(i).encode()) for i in range(64)}
        record = {"policyService": {"entrypoint": "McpPolicy", **pins},
                  "ownerServices": {"artifacts": owners}, "suspended": ["owner63"]}
        services = [service(app, active=str(app != "owner63").lower(), artifactId=ident)
                    for app, ident in owners.items()] + [service("policy", active="true", **pins)]
        edges = [s["bom-ref"] for s in services if s["name"] != "owner63"]

        def check(rows, refs):
            build.validate_owners(record, {"services": rows, "dependencies": [
                {"ref": "worker:mcp", "dependsOn": ["package:fixture", *refs]}]})

        check(services, edges)
        for wrong in [edges[:-1], edges[1:], edges + ["service:policy"], edges + ["service:owner63"]]:
            with self.assertRaises(inputs.Invalid):
                check(services, wrong)
        for bad in [services[:-1], services[1:], [*services[:-1], service("policy", active="false", **pins)],
                    [service("owner0", active="false", artifactId=owners["owner0"]), *services[1:]]]:
            with self.assertRaises(inputs.Invalid):
                check(bad, edges)
        for name in pins:
            altered = service("policy", active="true", **{**pins, name: inputs.digest(b"revision")})
            with self.assertRaises(inputs.Invalid):
                check([*services[:-1], altered], edges)

    def test_private_govern_is_an_explicit_pinned_dependency(self):
        before = compare.facts(self.review, self.files)
        self.assertEqual(before.settings["MCP_POLICY_TRANSPORT"], "https")
        target = copy.deepcopy(self.fixture)
        choice = {"entrypoint": "McpPolicy", "releaseId": inputs.digest(b"policy fixture"),
                  "conformanceId": inputs.digest(b"sandbox report")}
        target["gateway"]["policyTransport"] = choice
        record, files, checks = review.candidate(inputs.pretty(target))
        self.assertEqual(record["policyService"], choice)
        self.assertFalse(record["approved"])
        self.assertEqual(record["services"], self.review["services"])
        self.assertTrue(checks["configurationComplete"])
        self.assertEqual(record["activeTools"], self.review["activeTools"])
        self.assertNotIn("apps/policy/wrangler.toml", files)
        cfg = tomllib.loads(files["apps/mcp/wrangler.toml"].decode())
        self.assertEqual(cfg["vars"]["MCP_POLICY_TRANSPORT"], "service")
        self.assertEqual(cfg["vars"]["POLICY_URL"], target["origins"]["policy"])
        self.assertEqual([s for s in cfg["services"] if s["binding"] == "MCP_POLICY"], [
            {"binding": "MCP_POLICY", "service": "admetos-rehearsal-policy", "entrypoint": "McpPolicy"}])
        after = compare.facts(record, files)
        self.assertEqual(after.resources["workers"]["policy"], (target["accountId"], "admetos-rehearsal-policy"))
        self.assertTrue(compare.difference(after, after, "rollout")["ok"])
        delta = compare.difference(before, after, "rollout")
        self.assertEqual(delta["changed"]["settings"], ["MCP_POLICY_TRANSPORT"])
        self.assertEqual(delta["changed"]["workerBindings"], 1)
        self.assertIn("changed.policyAuthority", delta["issues"])
        self.assertIn("moved.workers", compare.difference(after, before, "rollout")["issues"])
        review.stage_files(self.root / "private", files)
        pinned = compare.read_pinned(self.root / "private", record["id"])
        self.assertEqual(compare.facts(*pinned), after)
        for field in ("releaseId", "conformanceId"):
            rotated = {**choice, field: inputs.digest(b"different")}
            target["gateway"]["policyTransport"] = rotated
            next_record, outputs, _ = review.candidate(inputs.pretty(target))
            self.assertNotEqual(next_record["id"], record["id"])
            delta = compare.difference(after, compare.facts(next_record, outputs), "rollout")
            self.assertIn("changed.policyAuthority", delta["issues"])
            self.assertEqual(delta["changed"]["workerBindings"], 0)
        for wrong in ["service", None, [], {}, {**choice, "entrypoint": "default"}, {**choice, "releaseId": ""},
                      {**choice, "releaseId": "sha256:" + "1" * 64}, {**choice, "service": PRIVATE},
                      {**choice, "conformanceId": choice["releaseId"]}]:
            target["gateway"]["policyTransport"] = wrong
            with self.assertRaises(inputs.Invalid):
                inputs.validate(target, self.apps)
            with self.assertRaises(inputs.Invalid):
                compare.facts({**record, "policyService": wrong}, files)
        with self.assertRaises(inputs.Invalid):
            compare.facts(self.review, files)
        target["gateway"]["policyTransport"] = "https"
        inputs.validate(target, self.apps)
        self.assertIsNone(workers.policy_service(target))

    def test_compact_directory_requires_a_target_decision(self):
        earlier = copy.deepcopy(self.fixture)
        del earlier["gateway"]["directoryEncoding"]
        record, files, _ = review.candidate(inputs.pretty(earlier))
        before = compare.facts(record, files)
        self.assertEqual(before.settings["MCP_DIRECTORY_ENCODING"], "json")
        after = copy.deepcopy(self.fixture)
        after["gateway"]["directoryEncoding"] = "compact"
        record, files, _ = review.candidate(inputs.pretty(after))
        delta = compare.difference(before, compare.facts(record, files), "rollout")
        self.assertTrue(delta["manualReviewRequired"])
        self.assertEqual(delta["changed"]["settings"], ["MCP_DIRECTORY_ENCODING"])

    def test_ticket_menu_changes_are_explicit(self):
        earlier = copy.deepcopy(self.fixture)
        del earlier["gateway"]["ticketTools"]
        del earlier["gateway"]["groupGrants"]
        record, files, _ = review.candidate(inputs.pretty(earlier))
        before = compare.facts(record, files)
        self.assertEqual(before.settings["MCP_TICKET_TOOLS"], "standard")
        for mode in ("standard", "guarded"):
            current = copy.deepcopy(self.fixture)
            current["gateway"]["ticketTools"] = mode
            record, files, _ = review.candidate(inputs.pretty(current))
            after = compare.facts(record, files)
            self.assertEqual(after.settings["MCP_TICKET_TOOLS"], mode)
            delta = compare.difference(before, after, "rollout")
            if mode == "guarded":
                self.assertTrue(delta["manualReviewRequired"])
                self.assertEqual(delta["changed"]["settings"], ["MCP_TICKET_TOOLS"])
            else:
                self.assertEqual(delta["changed"]["settings"], [])

    def test_earlier_gateway_inputs_keep_separate_grants_and_review_opt_in(self):
        earlier = copy.deepcopy(self.fixture)
        del earlier["gateway"]["groupGrants"]
        record, files, _ = review.candidate(inputs.pretty(earlier))
        before = compare.facts(record, files)
        self.assertEqual(before.settings["MCP_GROUP_GRANTS"], "separate")
        enabled = copy.deepcopy(self.fixture)
        enabled["gateway"]["groupGrants"] = "private-reads"
        record, files, _ = review.candidate(inputs.pretty(enabled))
        delta = compare.difference(before, compare.facts(record, files), "rollout")
        self.assertTrue(delta["manualReviewRequired"])
        self.assertEqual(delta["changed"]["settings"], ["MCP_GROUP_GRANTS"])

    def test_rollout_lists_changes_even_when_no_state_move_is_required(self):
        fact = compare.facts(self.review, self.files)
        next_fact = copy.deepcopy(fact)
        next_fact.enabled.remove("drive")
        next_fact.settings["MCP_SEARCH_VIEW"] = "off"
        next_fact.browser.add(self.fixture["origins"]["web"])
        next_fact.links.add(("eventPublishers", "messaging"))
        delta = compare.difference(fact, next_fact, "rollout")
        self.assertTrue(delta["ok"])
        self.assertTrue(delta["manualReviewRequired"])
        self.assertEqual(delta["changed"]["settings"], ["MCP_SEARCH_VIEW"])
        self.assertEqual(delta["addedOrigins"], 1)
        self.assertEqual(delta["removedOrPaused"], 1)
        self.assertEqual(delta["addedLinks"], 1)
        self.assertEqual(compare.difference(next_fact, fact, "rollout")["removedLinks"], 1)
        self.assertEqual(compare.difference(next_fact, fact, "rollout")["newlyEnabled"], 1)
        for key in ["workers", "databases", "buckets", "queues", "services"]:
            modified = copy.deepcopy(fact)
            modified.resources[key].popitem()
            self.assertEqual(compare.difference(fact, modified, "rollout")["issues"], ["moved." + key])
        modified = copy.deepcopy(fact)
        modified.migrations["mcp"] = b"[]"
        self.assertEqual(compare.difference(fact, modified, "rollout")["issues"], ["changed.durableStorage"])


if __name__ == "__main__":
    unittest.main()
