"""Run the generated app with an official Python MCP client, without network I/O.

Use Python 3.12 and one of the two pinned mcp packages. The client sees HTTPX
requests and responses. A subprocess runs the actual SDK app with synthetic
Accounts credentials. No bridge service is started. Run only on a trusted kit.
"""
import argparse
import asyncio
from collections import Counter
from contextlib import asynccontextmanager
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path

from mcp import ClientSession
from mcp.client.streamable_http import streamable_http_client

MCP = version("mcp")
if MCP == "1.30.0":
    import httpx
elif MCP == "2.4.1":
    import httpx2 as httpx
else:
    raise RuntimeError("Use mcp==1.30.0 or mcp==2.4.1")

HERE = Path(__file__).resolve().parent
PROTOCOLS = ("2025-11-25", "2025-06-18", "2025-03-26")


def check(value, reason):
    if not value:
        raise AssertionError(reason)


def digest(value):
    # Restricted fixture. Keys are ASCII and numbers are small integers.
    body = json.dumps(value, sort_keys=True, ensure_ascii=False, separators=(",", ":"), allow_nan=False)
    return "sha256:" + sha256(body.encode("utf-8")).hexdigest()


def wire(item):
    return item.model_dump(mode="json", by_alias=True, exclude_none=True)


def refusal(result, code):
    check(result.get("isError") is True and "structuredContent" not in result, "mixed execution error")
    check(result["_meta"]["com.admetos/tool-error"] == {"error": {"code": code}}, "refusal detail")
    check(result["content"][0]["text"] == code, "refusal message")


def success(item):
    result = wire(item)
    check(not result.get("isError") and "structuredContent" in result, "expected structured success")
    content = result["content"]
    check(len(content) == 1 and content[0]["type"] == "text" and
          json.loads(content[0]["text"]) == result["structuredContent"], "structured and text outputs diverged")
    return result["structuredContent"]


class App:
    def __init__(self, child, hello):
        self.child, self.hello = child, hello
        self.mutex = asyncio.Lock()
        self.methods, self.calls, self.protocols = Counter(), Counter(), Counter()
        self.drop = self.lost = False
        self.last_status = None

    async def send(self, **fields):
        async with self.mutex:
            self.child.stdin.write(json.dumps(fields).encode("utf-8") + b"\n")
            await self.child.stdin.drain()
            raw = await self.child.stdout.readline()
            check(raw, "generated application exited early")
            return json.loads(raw)

    async def request(self, request):
        check(str(request.url) == self.hello["url"], "unexpected HTTP target")
        data = (await request.aread()).decode("utf-8")
        msg = json.loads(data) if data else {}
        method = msg.get("method", request.method)
        self.methods[method] += 1
        tool = msg["params"]["name"] if method == "tools/call" else None
        if tool:
            self.calls[tool] += 1
        reply = await self.send(op="http", url=str(request.url), method=request.method,
                                headers=dict(request.headers), body=data or None)
        self.last_status = reply["status"]
        if method == "notifications/initialized":
            check(reply["status"] == 202 and not reply["body"], "notification response")
        if tool == "save" and self.drop:
            # The client receives neither the status nor the body of this committed call.
            check(reply["status"] == 200 and not json.loads(reply["body"])["result"].get("isError"),
                  "first mutation did not commit")
            self.drop, self.lost = False, True
            raise httpx.ReadError("synthetic lost response", request=request)
        return httpx.Response(reply["status"], headers=reply["headers"], content=reply["body"].encode("utf-8"))

    @asynccontextmanager
    async def client(self, identity):
        headers = {"Authorization": "Bearer " + self.hello["identities"][identity]}
        async with httpx.AsyncClient(transport=httpx.MockTransport(self.request), headers=headers,
                                     follow_redirects=False, trust_env=False) as http:
            async with streamable_http_client(self.hello["url"], http_client=http) as streams:
                async with ClientSession(streams[0], streams[1]) as session:
                    data = wire(await session.initialize())
                    negotiated = data["protocolVersion"]
                    check(negotiated in PROTOCOLS and data["serverInfo"]["name"] == self.hello["app"],
                          "server identity and protocol")
                    self.protocols[negotiated] += 1
                    result = wire(await session.list_tools())
                    expected = ["get", "receipt"] + ([] if identity == "reader" else ["save"])
                    tools = result["tools"]
                    check([t["name"] for t in tools] == expected and not result.get("nextCursor"), "discovery scope")
                    for t in tools:
                        check(t["inputSchema"]["type"] == t["outputSchema"]["type"] == "object", "tool shape")
                        check(t["annotations"]["readOnlyHint"] == (t["name"] != "save"), "effect")
                        check(t["_meta"]["com.admetos/tool-error"] == 1, "success schema profile")
                    yield session


async def exercise(a):
    h = a.hello
    subject = "urn:admetos:" + h["app"] + ":note:python"
    get = {"urn": subject}
    key = {**get, "requestId": "python-first"}
    save = {**key, "version": 0, "value": {"text": "Shared by an agent · 東京 📝"}}
    returned = False
    try:
        async with a.client("agent") as client:
            first = await client.call_tool("get", get)
            check(success(first) == {"version": 0, "value": None}, "empty note")
            tag = wire(first)["_meta"]["com.admetos/etag"]
            meta = {"com.admetos/if-match": tag, "com.admetos/idempotency-key": key["requestId"]}
            expected = dict(protocol="admetos.record.request.v1", orgId=h["org"], subject=subject, tool="save",
                            principal={"kind": "agent", "id": h["agent"]}, argumentsHash=digest(save),
                            idempotencyKey=key["requestId"], version=1, ifMatch=tag)
            request_hash = digest(expected)
            a.drop = True
            await client.call_tool("save", save, meta=meta)
            returned = True
    except Exception:
        if not a.lost:
            raise
    check(a.lost and not returned, "lost reply unexpectedly returned")
    check(a.calls["save"] == 1, "automatic retry or missing request")
    async with a.client("agent") as client:
        found = success(await client.call_tool("receipt", key))["receipt"]
        check(found["receiptVersion"] == 1 and found["requestHash"] == request_hash, "request binding")
        for field in ("orgId", "subject", "principal", "tool", "version", "argumentsHash"):
            check(found[field] == expected[field], "receipt field " + field)
        replay = success(await client.call_tool("save", save, meta=meta))
        check(replay == found, "operation replay")
        different = wire(await client.call_tool("save", {**save, "value": {"text": "changed"}}, meta=meta))
        refusal(different, "conflict")
        stale = wire(await client.call_tool("save", {**save, "requestId": "python-next", "version": 1},
                                            meta={"com.admetos/if-match": tag}))
        refusal(stale, "precondition_failed")
    async with a.client("person") as person:
        result = await person.call_tool("get", get)
        check(success(result) == {"version": 1, "value": save["value"]}, "person read")
        check(wire(result)["_meta"]["com.admetos/etag"] != tag, "unchanged version tag")
        check(success(await person.call_tool("receipt", key)) == {"receipt": None}, "private receipt disclosed")
    async with a.client("reader") as reader:
        check(success(await reader.call_tool("get", get))["version"] == 1, "reader")
    await a.send(op="withdraw")
    a.last_status = None
    denied = False
    try:
        async with a.client("agent"):
            pass
    except Exception:
        denied = a.last_status == 403
    check(denied, "revoked agent still admitted")
    first, second = await a.send(op="drain"), await a.send(op="drain")
    events = first["events"]
    check(first["report"]["sent"] == 1 and second["report"]["claimed"] == 0, "drain accounting")
    check(first["requests"] == second["requests"] and
          [r["operation"] for r in first["requests"]] == ["token", "publish"], "publish requests")
    check(len(events) == 1 and events == second["events"], "event count")
    check(events[0] == dict(id=found["eventId"], type="com.admetos." + h["app"] + ".note.changed",
                            orgid=h["org"], subject=subject, data={"version": 1, "agentId": h["agent"]}),
          "event binding")
    check(a.calls == dict(get=3, receipt=2, save=4), "dispatch accounting")
    check(a.methods["notifications/initialized"] == a.methods["tools/list"] == sum(a.protocols.values()) == 4,
          "MCP handshake count")
    check(a.methods["initialize"] == 5 and a.methods["tools/call"] == 9, "request totals")
    return dict(mcp=MCP, transport=httpx.__name__, httpVersion=version(httpx.__name__),
                protocols=dict(a.protocols), calls=dict(a.calls), methods=dict(a.methods), lost=1,
                requestHash=request_hash, events=len(events), version=found["version"], withdrawal=403,
                controls=["replay", "conflict", "precondition_failed", "personal_receipt", "read_only", "withdrawal"])


async def run(kit):
    child = await asyncio.create_subprocess_exec("node", str(HERE / "sdk-connector.mjs"), str(kit.resolve()),
        stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE, limit=2 * 1024 * 1024)
    try:
        async with asyncio.timeout(40):
            hello = json.loads(await child.stdout.readline())
            return await exercise(App(child, hello))
    finally:
        child.stdin.close()
        try:
            await asyncio.wait_for(child.wait(), 3)
        except TimeoutError:
            child.kill()
            await child.wait()
        check(child.returncode == 0, "test app did not stop cleanly")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("consumer", type=Path, help="installed and built kit field-notes directory")
    parser.add_argument("--check", type=Path, help="directory containing the retained connector evidence")
    args = parser.parse_args()
    report = asyncio.run(run(args.consumer))
    if args.check:
        path = args.check / f"mcp-python-{MCP}.json"
        check(json.loads(path.read_text(encoding="utf-8")) == report, "connector evidence differs")
        print(f"Verified mcp {MCP}, one lost response, one commit, one event and six controls")
    else:
        print(json.dumps(report, indent=2, sort_keys=True))
