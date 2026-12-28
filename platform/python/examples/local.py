"""A disposable gateway double for notes.py. No sockets, user data or real credentials.

The simulator stores just one record and drops its reply. It supplies fixture
claims and a minimal MCP response. Never install these ports in a live host.
"""

import json
import time

from admetos_agent import Agent, Application, Gateway, Request, Response, VerifiedToken, expect

FIXTURE = "no-network-test-only"


class Demo:
    def __init__(self, app: Application):
        self.app = app
        self.agent = Agent("org_demo", "alpine", "agt_00000001")
        self.gateway = Gateway(
            self._token,
            self._test_identity,
            self._post,
            issuer="https://local.invalid",
            origin="https://gateway.invalid",
        )
        self.commits = 0
        self._receipt: dict[str, object] | None = None
        self._key: str | None = None

    async def _token(self) -> str:
        return FIXTURE

    async def _test_identity(self, value: str) -> VerifiedToken:
        if value != FIXTURE:
            raise ValueError
        now = int(time.time())
        a = self.agent
        return VerifiedToken(
            "at+jwt",
            {
                "iss": self.gateway.issuer,
                "aud": "urn:admetos:mcp",
                "sub": "agent:" + a.agent_id,
                "iat": now,
                "exp": now + 60,
                "app": "govern",
                "scope": "context:read context:write",
                "jti": "local-fixture",
                "client_id": "local",
                "org": {"id": a.org_id, "slug": a.slug, "role": "agent", "name": "Alpine"},
                "agent": {"id": a.agent_id, "name": "Notes assistant"},
            },
        )

    async def _post(self, request: Request) -> Response:
        if request.token != FIXTURE or request.url != "https://gateway.invalid/alpine/all":
            raise ValueError
        msg = json.loads(request.body)
        if msg["method"] == "notifications/initialized":
            return Response(202, "", b"")
        params = msg["params"]
        result: dict[str, object]
        if msg["method"] == "initialize":
            result = {"protocolVersion": "2025-11-25", "capabilities": {"tools": {}}}
        else:
            args = params["arguments"]
            prefix = self.app.id + "_"
            tool = params["name"]
            output: dict[str, object]
            if tool == "admetos_describe":
                output = self.app.describe(args["name"].removeprefix(prefix))
            elif tool == prefix + "get" and self._receipt is None:
                output = {"version": 0, "value": None}
            elif tool == prefix + "save" and self._receipt is None and args["version"] == 0:
                key = params["_meta"]["com.admetos/idempotency-key"]
                if key != args["requestId"]:
                    raise ValueError
                record = expect(self.agent, args["urn"], "save", args, operation=key, expected_version=0)
                self._receipt = record.wire() | {
                    "id": "local-001",
                    "receiptVersion": 1,
                    "committedAt": "2026-12-27T00:00:00Z",
                }
                self._key = key
                self.commits += 1
                raise OSError("Demo lost reply")
            elif tool == prefix + "receipt":
                matches = (
                    self._receipt is not None
                    and self._key == args["requestId"]
                    and self._receipt["subject"] == args["urn"]
                )
                output = {"receipt": self._receipt if matches else None}
            else:
                raise ValueError
            result = {"content": [], "structuredContent": output}
        data = json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}).encode()
        return Response(200, "application/json", data)
