"""Private gateway double. Callbacks below only accept locally produced fixture tokens."""

import json
import time
from typing import Any

from fixture import release
from test_records import AGENT, HOLD, SOURCE, receipt

from admetos_agent import Application, Gateway, Request, Response, VerifiedToken, digest, expect
from admetos_agent._schema import META, PROFILE
from admetos_agent.gateway import ISSUER, ORIGIN, VERSION


def claims() -> dict[str, Any]:
    now = int(time.time())
    return {
        "iss": ISSUER,
        "aud": PROFILE["audience"],
        "app": "govern",
        "scope": "context:read context:write",
        "sub": "agent:" + AGENT.agent_id,
        "client_id": "test",
        "jti": "fixture1",
        "iat": now,
        "exp": now + 280,
        "org": {"id": AGENT.org_id, "name": "Hill", "role": "agent", "slug": AGENT.slug},
        "agent": {"id": AGENT.agent_id, "name": "Pine"},
    }


def message(msg: dict[str, Any], result: dict[str, Any]) -> Response:
    return Response(
        200,
        "application/json; charset=utf-8",
        json.dumps({"jsonrpc": "2.0", "id": msg["id"], "result": result}).encode(),
    )


def pending(params: dict[str, Any]) -> dict[str, Any]:
    reference = digest(params["arguments"])
    reason = "policy.requires_approval"
    data = {
        "status": "pending_approval",
        "tool": params["name"],
        "traceId": "b" * 32,
        "argumentsHash": reference,
        "receipt": {"id": "one", "at": SOURCE.since},
        "reasons": [{"code": reason}],
        "obligations": [
            {
                "type": "approval",
                "reason": reason,
                "count": 1,
                "approvers": ["person"],
                "distinctRoles": False,
                "excludeRequester": True,
                "argumentsHash": reference,
            }
        ],
        "approval": {
            "id": HOLD.id,
            "url": "https://example.invalid/do-not-follow",
            "expiresAt": HOLD.expires_at,
        },
    }
    return {"content": [], "isError": True, "_meta": {META["pending"]: True, META["error"]: data}}


class Service:
    def __init__(self) -> None:
        self.app = Application(json.dumps(release()), tools=["get", "receipt", "save"])
        self.tokens = 0
        self.verifications = 0
        self.posts = 0
        self.log: list[dict[str, Any]] = []
        self.docs: list[str] = []
        self.saves: dict[str, dict[str, object]] = {}

    async def token(self) -> str:
        self.tokens += 1
        return f"fixture-{self.tokens}"

    async def verify(self, token: str) -> VerifiedToken:
        self.verifications += 1
        if token != f"fixture-{self.verifications}":
            raise ValueError
        return VerifiedToken("at+jwt", claims())

    async def post(self, req: Request) -> Response:
        self.posts += 1
        msg = json.loads(req.body)
        if msg["jsonrpc"] != "2.0" or req.url != f"{ORIGIN}/pine/all" or req.token != f"fixture-{self.posts}":
            raise ValueError
        if msg["method"] == "initialize":
            if req.protocol or msg["params"]["protocolVersion"] != VERSION:
                raise ValueError
            return message(msg, {"protocolVersion": VERSION, "capabilities": {"tools": {}}})
        if req.protocol != VERSION:
            raise ValueError
        if msg["method"] == "notifications/initialized":
            if "id" in msg or "params" in msg:
                raise ValueError
            return Response(202, "", b"")
        if msg["method"] != "tools/call":
            raise ValueError
        params = msg["params"]
        if params["name"] == "admetos_describe":
            name = params["arguments"]["name"]
            self.docs.append(name)
            tool = self.app.describe(name.removeprefix("demo_"))
            return message(msg, {"content": [], "structuredContent": tool})
        self.log.append(params)
        return await self.execute(msg)

    async def execute(self, msg: dict[str, Any]) -> Response:
        params = msg["params"]
        name = params["name"]
        args = params["arguments"]
        if name == "demo_get":
            return message(
                msg,
                {
                    "content": [],
                    "structuredContent": {"text": "read me", "version": 1},
                    "_meta": {META["output"]: SOURCE.wire()},
                },
            )
        key = args["key"]
        if name == "demo_save":
            if params["_meta"][META["key"]] != key:
                raise ValueError
            wanted = expect(AGENT, args["urn"], "save", args, operation=key, expected_version=args["version"])
            self.saves[key] = receipt(wanted)
            return message(msg, {"content": [], "structuredContent": self.saves[key]})
        if name == "demo_receipt":
            return message(msg, {"content": [], "structuredContent": {"receipt": self.saves.get(key)}})
        raise ValueError

    def gateway(self) -> Gateway:
        return Gateway(self.token, self.verify, self.post)
