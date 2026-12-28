import json
import unittest

from fixture import closed, release

from admetos_agent import AdmetosError, Application, digest
from admetos_agent._schema import field

SELECTION = ("get", "save", "receipt")
NOTE = "urn:admetos:demo:profile:1"


class Projection(unittest.TestCase):
    def test_reviewer_order_and_copy(self) -> None:
        data = release()
        app = Application(json.dumps(data), tools=SELECTION, expected_digest=digest(data))
        self.assertEqual(app.names, ("get", "receipt", "save"))
        self.assertEqual(app.id, "demo")
        value = app.describe("save")
        self.assertEqual(value["name"], "demo_save")
        value.clear()
        self.assertEqual(app.describe("save")["name"], "demo_save")
        data["tools"][0]["description"] = "Other"
        with self.assertRaisesRegex(AdmetosError, "conflict"):
            Application(json.dumps(data), tools=SELECTION, expected_digest=app.contract_digest)

    def test_previous_review_keeps_its_descriptor_and_checks_current_values(self) -> None:
        previous = r"^urn:admetos:([a-z][a-z0-9-]*[a-z0-9]):([a-z][a-z0-9_]{0,39}):([A-Za-z0-9._~-]{1,128})$"
        data = release()
        save = data["tools"][2]
        item = save["outputSchema"]["properties"]["subject"]
        self.assertNotEqual(item["pattern"], previous)
        item["pattern"] = previous
        save["inputSchema"]["properties"]["urn"] = item
        pinned = digest(data)
        app = Application(json.dumps(data), tools=SELECTION, expected_digest=pinned)
        self.assertEqual(app.contract_digest, pinned)
        self.assertEqual(app.describe("save")["outputSchema"], save["outputSchema"])
        validator = field(item)
        validator.validate("urn:admetos:" + "a" * 40 + ":note:abc")
        with self.assertRaises(AdmetosError):
            validator.validate("urn:admetos:" + "a" * 41 + ":note:abc")
        item["maxLength"] = 255
        with self.assertRaises(AdmetosError):
            Application(json.dumps(data), tools=["save"])
        with self.assertRaisesRegex(AdmetosError, "conflict"):
            Application(json.dumps(release()), tools=SELECTION, expected_digest=pinned)

    def test_scope(self) -> None:
        for names in [(), ("get", "get"), ("none",), ("get",) * 26]:
            with self.assertRaises(AdmetosError):
                Application(json.dumps(release()), tools=names)
        limited = Application(json.dumps(release()), tools=["get"])
        with self.assertRaisesRegex(AdmetosError, "forbidden"):
            limited.describe("save")
        selected = limited._tool("get")
        for subject in [
            "urn:admetos:another:profile:1",
            "urn:admetos:demo:other:1",
            NOTE + " ",
            "not a record",
        ]:
            with self.assertRaisesRegex(AdmetosError, "invalid_argument"):
                limited._snapshot(selected, {"urn": subject})

    def test_policy_coverage(self) -> None:
        for change in [
            {"irreversible": True},
            {"credential": True},
            {"futureField": False},
            {"areas": []},
            {"target": None},
            {"target": {"argument": "missing"}},
            {"effect": "external"},
            {"effect": "destructive"},
            {"name": "another"},
            {"target": {"argument": "key"}},
            {"target": {"argument": "version"}},
            {"environment": {"argument": "branch"}},
        ]:
            doc = release()
            doc["manifest"]["mcp"]["tools"][-1].update(change)
            with self.assertRaisesRegex(AdmetosError, "unsupported_contract"):
                Application(json.dumps(doc), tools=SELECTION)
        for change in [
            {"agents": False},
            {"scopes": ["openid"]},
            {"scopes": ["future:read"]},
            {"scopes": []},
            {"keyArgument": "version"},
            {"keyArgument": "unknown"},
            {"outputSchema": closed()},
            {"scopes": ["context:read", "context:read"]},
            {"acceptsIfMatch": 1},
        ]:
            doc = release()
            doc["tools"][-1].update(change)
            with self.assertRaisesRegex(AdmetosError, "unsupported_contract"):
                Application(json.dumps(doc), tools=SELECTION)
        for path in ("scopes", "agents"):
            doc = release()
            doc["manifest"]["auth"].pop(path)
            with self.assertRaises(AdmetosError):
                Application(json.dumps(doc), tools=["save"])

    def test_input_snapshot_no_coercion(self) -> None:
        app = Application(json.dumps(release()), tools=["save"])
        tool = app._tool("save")
        body = {"urn": NOTE, "key": "key", "text": "𐀀" * 16, "version": 0}
        data, name = app._snapshot(tool, body)
        body["version"] = 55
        self.assertEqual(data["version"], 0)
        self.assertEqual(name, NOTE)
        variants: list[dict[str, object]] = [
            {"text": "𐀀" * 17},
            {"text": ""},
            {"extra": "field"},
            {"version": True},
            {"version": "1"},
        ]
        for props in variants:
            with self.assertRaisesRegex(AdmetosError, "invalid_argument"):
                app._snapshot(tool, data | props)

    def test_closed_profile(self) -> None:
        for rule in [
            {"$ref": "https://example.invalid/shape"},
            {"type": "object"},
            {"type": "number"},
            {"type": "string", "pattern": "^.*$"},
            {"type": "string", "format": "uri"},
            {"type": "string", "default": "no"},
            {"type": "boolean", "const": None},
            {"type": "array", "items": True},
            {"type": "number", "exclusiveMaximum": 10},
            {"type": "integer", "minimum": True},
            {"type": "string", "enum": ["x", "x"]},
            {"allOf": []},
            {"type": "integer", "minimum": 4, "maximum": 3},
            {"type": "object", "additionalProperties": False, "properties": {}, "required": ["ghost"]},
            closed(__proto__={"type": "integer"}),
        ]:
            with self.assertRaisesRegex(AdmetosError, "invalid_argument"):
                field(rule)
        doc = release()
        doc["tools"][-1]["agents"] = False
        self.assertEqual(Application(json.dumps(doc), tools=["get"]).names, ("get",))

    def test_schema_values(self) -> None:
        doc = closed(
            tags={
                "type": "array",
                "items": {"type": "string", "enum": ["x", "y"]},
                "minItems": 1,
                "maxItems": 2,
            },
            count={"type": "integer", "exclusiveMinimum": 0, "exclusiveMaximum": 2},
            active={"type": "boolean", "const": True},
        )
        rule = field(doc)
        good = {"tags": ["x", "y"], "count": 1, "active": True}
        rule.validate(good)
        variants: list[dict[str, object]] = [
            {"tags": ["a"]},
            {"count": 0},
            {"count": 2},
            {"active": False},
            {"tags": []},
            {"tags": ["x"] * 3},
        ]
        for invalid in variants:
            with self.assertRaises(AdmetosError):
                rule.validate(good | invalid)

    def test_boundaries_and_unsupported(self) -> None:
        raw = json.dumps(release())
        for text in [raw[:-1] + ',"contractVersion":1}', raw + " " * (1 << 20), "null", "NaN", "{}", "x"]:
            with self.assertRaisesRegex(AdmetosError, "unsupported_contract"):
                Application(text, tools=["save"])
