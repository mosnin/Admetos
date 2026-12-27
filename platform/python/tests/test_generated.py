import importlib.util
import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import patch

from fixture import release
from service import Service
from test_records import AGENT, NOTE

from admetos_agent import AdmetosError, AgentTurn, Application, Journal
from admetos_agent.__main__ import main
from admetos_agent._generate import generate


class Generation(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.path = self.root / "binding.py"
        self.contract = self.root / "contract.json"
        self.contract.write_text(json.dumps(release()))
        self.cli = [
            "admetos_agent",
            str(self.contract),
            "--tool",
            "get",
            "--tool",
            "save",
            "--tool",
            "receipt",
            "--output",
            str(self.path),
        ]

    def run_cli(self, *extra: str) -> int:
        with (
            patch.object(sys, "argv", self.cli + list(extra)),
            redirect_stderr(io.StringIO()),
            redirect_stdout(io.StringIO()),
        ):
            return main()

    def test_change_check(self) -> None:
        self.assertEqual(self.run_cli(), 0)
        original = self.path.read_bytes()
        self.assertEqual(self.run_cli("--check"), 0)
        changed = release()
        changed["manifest"]["description"] = "private internal notes"
        self.contract.write_text(json.dumps(changed))
        self.assertEqual(self.run_cli("--check"), 1)
        self.assertEqual(self.run_cli(), 1)
        self.assertEqual(self.path.read_bytes(), original)
        self.assertEqual(self.run_cli("--replace"), 0)
        self.assertNotIn("private internal notes", self.path.read_text())
        self.assertNotEqual(self.path.read_bytes(), original)
        self.assertEqual(self.run_cli("--check"), 0)

    def test_equivalent_release_has_the_same_bindings(self) -> None:
        selected = ["get", "receipt", "save"]
        first = Application(json.dumps(release()), tools=selected)
        other = Application(json.dumps(release(), sort_keys=True), tools=selected[::-1])
        self.assertEqual(first.contract_digest, other.contract_digest)
        self.assertEqual(generate(first), generate(other))

    def test_name_ambiguity(self) -> None:
        data = release()
        for i, name in enumerate(["a-b", "a_b", "save"]):
            data["tools"][i]["name"] = data["manifest"]["mcp"]["tools"][i]["name"] = name
        app = Application(json.dumps(data), tools=["a-b", "a_b"])
        with self.assertRaises(AdmetosError):
            generate(app)

    def test_string_literals(self) -> None:
        data = release()
        label = 'line\\n"\\U0001f600\n☁'
        shape = data["tools"][0]["outputSchema"]
        shape["properties"][label] = {"type": "string", "enum": [label, "x"]}
        shape["properties"]["maybe"] = {"type": "array", "items": {"type": "integer"}}
        data["tools"][0]["name"] = data["manifest"]["mcp"]["tools"][0]["name"] = "class"
        output = generate(Application(json.dumps(data), tools=["class"]))
        self.assertIn("def call_class(", output)
        self.assertIn(ascii(label), output)
        self.assertIn("NotRequired[list[int]]", output)

    async def test_run(self) -> None:
        self.assertEqual(self.run_cli(), 0)
        spec = importlib.util.spec_from_file_location("demo_binding", self.path)
        assert spec and spec.loader
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        self.assertEqual(module.SaveInput.__required_keys__, {"urn", "text"})
        app = module.load(self.contract)
        log = Journal.create(self.root / "client", AGENT)
        service = Service()
        async with AgentTurn(
            app, service.gateway(), log, permit=lambda r: r.target == NOTE, max_calls=2, duration_ms=5000
        ) as turn:
            client = module.Client(turn)
            response = await client.get({"urn": NOTE})
            self.assertEqual(response.value["version"], 1)
            answer = await client.save({"urn": NOTE, "text": "test"}, operation="first", expected_version=1)
            self.assertEqual(answer.kind, "result")
        changed = release()
        changed["tools"][0]["description"] = "after"
        self.contract.write_text(json.dumps(changed))
        with self.assertRaisesRegex(AdmetosError, "conflict"):
            module.load(self.contract)
        wrong = Application(json.dumps(changed), tools=["get", "save", "receipt"])
        other = AgentTurn(
            wrong, service.gateway(), log, permit=lambda _: False, max_calls=1, duration_ms=5000
        )
        with self.assertRaisesRegex(AdmetosError, "conflict"):
            module.Client(other)
        self.assertEqual(service.posts, 7)
