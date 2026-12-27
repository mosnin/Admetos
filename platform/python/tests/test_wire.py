import json
import tempfile
import unittest
from pathlib import Path
from typing import Any
from unittest.mock import patch

from service import Service, message
from test_records import AGENT, NOTE

from admetos_agent import AgentTurn, Journal, Response
from admetos_agent._schema import META


class Replies(unittest.IsolatedAsyncioTestCase):
    def setUp(self) -> None:
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.db = Journal.create(Path(tmp.name) / "claims.db", AGENT)
        self.service = Service()

    def start(self) -> AgentTurn:
        return AgentTurn(
            self.service.app,
            self.service.gateway(),
            self.db,
            permit=lambda r: r.target == NOTE,
            max_calls=3,
            duration_ms=5000,
        )

    async def test_status_and_correlation(self) -> None:
        result = {"content": [], "structuredContent": {"text": "ok", "version": 1}}

        def fault(name: str) -> Any:
            async def answer(msg: dict[str, Any]) -> Response:
                if name.isdigit():
                    return Response(int(name), "text/plain", b"ignored")
                if name == "missing_label":
                    return message(msg, result)
                if name == "uncertain":
                    return message(msg, result | {"_meta": {META["uncertain"]: True}})
                if name == "error":
                    return message(msg, {"isError": True, "content": []})
                if name == "label":
                    return message(msg, result | {"_meta": {META["output"]: {"since": "now"}}})
                if name == "blocked":
                    body = json.dumps(
                        {
                            "id": msg["id"],
                            "jsonrpc": "2.0",
                            "error": {"code": -32030, "message": "private policy message"},
                        }
                    ).encode()
                    return Response(200, "application/json", body)
                if name == "bad_shape":
                    return message(msg, result | {"structuredContent": {"text": "ok", "version": "1"}})
                if name == "mismatched":
                    return message({"id": msg["id"] + 1}, result)
                reply = message(msg, result)
                changes = {
                    "both": reply.body[:-1] + b',"error":{}}',
                    "duplicate": reply.body[:-1] + b',"jsonrpc":"2.0"}',
                    "large": (1 << 20) * b"a" + b"x",
                    "bad_utf": b"\xff",
                    "absent": b"",
                }
                return Response(
                    200, "text/html" if name == "html" else "application/json", changes.get(name, reply.body)
                )

            return answer

        for kind, witnesses in [
            ("refused", ["400", "409", "429", "blocked"]),
            ("tool_error", ["error"]),
            (
                "indeterminate",
                [
                    "503",
                    "408",
                    "307",
                    "202",
                    "label",
                    "uncertain",
                    "mismatched",
                    "bad_shape",
                    "both",
                    "duplicate",
                    "large",
                    "bad_utf",
                    "html",
                    "absent",
                ],
            ),
            ("result", ["missing_label"]),
        ]:
            for case in witnesses:
                before = len(self.service.log)
                with patch.object(self.service, "execute", fault(case)):
                    async with self.start() as turn:
                        reply = await turn.read("get", {"urn": NOTE})
                        self.assertEqual(reply.kind, kind, case)
                        self.assertEqual(turn.closed, kind != "result")
                        if kind == "result":
                            self.assertTrue(reply.untrusted and reply.untrusted.tool == "get")
                        else:
                            self.assertIsNone(reply.value)
                            self.assertNotIn("private", repr(reply))
                self.assertEqual(len(self.service.log), before + 1, case)
        self.assertEqual(len(self.service.log), 20)
