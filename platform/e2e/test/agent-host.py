"""Only for the in-process demo. No listener, external calls or live token source."""

import asyncio
import json
import sys
from unittest.mock import patch

import httpx

from admetos_agent import Agent, AgentTurn, Application, Journal, Review
from admetos_agent.https import gateway

URN = "urn:admetos:fieldnotes:note:bridge"
VALUES = ("One crossing", "After review")
FIRST, SECOND = "python-1", "python-2"


def check(ok, area):
    if not ok:
        raise RuntimeError(area)


def receive():
    data = sys.stdin.buffer.readline(1 << 20)
    check(data.endswith(b"\n"), "framing")
    return json.loads(data)


def send(data):
    print(json.dumps(data), flush=True)


async def main():
    setup = receive()
    mode = setup["mode"]
    agent = Agent(setup["orgId"], "acme", setup["agentId"])
    app = Application(setup["contract"], tools=["get", "save", "receipt"], expected_digest=setup["digest"])
    log = (Journal.create if mode == "first" else Journal)(setup["path"], agent)
    counts = {"token": 0, "keys": 0, "request": 0}

    async def token():
        counts["token"] += 1
        return setup["token"]

    async def keys():
        counts["keys"] += 1
        return setup["keys"]

    # Intercept below the installed HTTPS adapter. Verify the local test
    # credential in memory and send only the RPC and version across the pipe.
    async def bridge(req):
        check(str(req.url) == setup["url"] and req.method == "POST", "destination")
        check(req.headers["authorization"] == "Bearer " + setup["token"], "private request")
        check(req.headers["accept-encoding"] == "identity" and "cookie" not in req.headers, "transport")
        body = (await req.aread()).decode()
        counts["request"] += 1
        # Both key reads must finish for this credential before its POST.
        check(counts["keys"] == 2 * counts["request"], "active signer")
        send({"body": body, "protocol": req.headers.get("mcp-protocol-version")})
        answer = await asyncio.to_thread(receive)
        if answer.get("drop"):
            raise httpx.ReadError("lost after commit", request=req)
        return httpx.Response(
            answer["status"], headers=answer["headers"], stream=httpx.ByteStream(answer["body"].encode())
        )

    original = httpx.AsyncClient

    def client(**kwargs):
        check(kwargs["trust_env"] is False and kwargs["follow_redirects"] is False, "transport options")
        return original(transport=httpx.MockTransport(bridge), **kwargs)

    def permit(review: Review):
        if review.agent != agent or review.target != URN or review.app != "fieldnotes":
            return False
        if review.tool == "get":
            return review.input == {"urn": URN}
        if review.tool == "receipt":
            return review.input == {"urn": URN, "requestId": FIRST if mode == "recover" else SECOND}
        index = 0 if mode == "first" else 1
        operation = FIRST if not index else SECOND
        return (
            review.operation == operation
            and review.expected
            and review.expected.version == index + 1
            and review.tool == "save"
            and review.input
            == {"version": index, "urn": URN, "requestId": operation, "value": {"text": VALUES[index]}}
            and (index == 0 or review.untrusted is not None and review.untrusted.tool == "get")
        )

    gw = gateway(token=token, keys=keys, issuer=setup["issuer"], origin=setup["origin"])

    def start():
        return AgentTurn(app, gw, log, permit=permit, max_calls=2, duration_ms=20000)

    with patch.object(httpx, "AsyncClient", client):
        if mode == "first":
            async with start() as turn:
                answer = await turn.submit(
                    "save", {"urn": URN, "value": {"text": VALUES[0]}}, operation=FIRST, expected_version=0
                )
                check(answer.kind == "indeterminate" and turn.closed, "lost result")
        elif mode == "recover":
            async with start() as turn:
                result = await turn.reconcile("receipt", subject=URN, operation=FIRST)
                check(result.evidence and result.evidence.kind == "match", "first receipt")
            async with start() as turn:
                note = await turn.read("get", {"urn": URN})
                check(note.value == {"value": {"text": VALUES[0]}, "version": 1}, "read")
                check(note.untrusted and note.untrusted.tool == "get", "label")
                held = await turn.submit(
                    "save", {"urn": URN, "value": {"text": VALUES[1]}}, operation=SECOND, expected_version=1
                )
                check(held.kind == "pending_approval" and held.attempt and held.attempt.hold, "hold")
        else:
            check(mode == "confirm", "unknown stage")
            prior = log.lookup(URN, SECOND)
            check(prior and prior.continued and prior.hold, "missing continuation")
            async with start() as turn:
                final = await turn.reconcile("receipt", subject=URN, operation=SECOND)
                check(
                    final.evidence
                    and final.evidence.kind == "match"
                    and final.evidence.receipt
                    and final.evidence.receipt.expected.version == 2,
                    "second receipt",
                )
    check(counts["keys"] == 2 * counts["token"] and counts["token"] == counts["request"], "renewal")
    send({"done": mode, "posts": counts["request"]})


if __name__ == "__main__":
    asyncio.run(main())
