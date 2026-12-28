"""Exercise an installed starter over standard MCP stdio. Use only a trusted kit."""
import argparse
import asyncio
from contextlib import asynccontextmanager
from hashlib import sha256
from importlib.metadata import version
import json
from pathlib import Path

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

CLIENT = version("mcp")
KEY = "com.admetos/tool-error"
REVISION = "2026-07-28"
SERVER = "io.modelcontextprotocol/serverInfo"
if CLIENT == "2.4.1":
    from mcp import Client
elif CLIENT != "1.30.0":
    raise RuntimeError("Use either pinned MCP environment from the developer kit")


def check(condition, why):
    if not condition:
        raise AssertionError(why)


def wire(value):
    return value.model_dump(mode="json", by_alias=True, exclude_none=True)


def digest(value):
    # The fixture has only ASCII keys, JSON strings, nulls and small integers.
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return "sha256:" + sha256(text.encode()).hexdigest()


@asynccontextmanager
async def connect(entry, edit, mode, modern):
    args = [str(entry), "--stdio"] + (["--modern"] if modern else []) + (["--edit"] if edit else [])
    command = StdioServerParameters(command="node", args=args)
    if CLIENT == "1.30.0":
        async with stdio_client(command) as streams:
            async with ClientSession(*streams) as client:
                handshake = wire(await client.initialize())
                yield client, handshake["serverInfo"], handshake["protocolVersion"], handshake["instructions"]
    else:
        config = {} if mode == "default" else {"mode": mode}
        async with Client(command, **config) as client:
            yield client, wire(client.server_info) if client.server_info else None, client.protocol_version, client.instructions


async def exercise(root, modern):
    app = json.loads((root / "dist/admetos-app.json").read_text(encoding="utf-8"))["id"]
    subject = f"urn:admetos:{app}:note:welcome"
    location = dict(urn=subject)
    key = dict(urn=subject, requestId="local-1")
    save = dict(**key, version=0, value=dict(text="Αθήνα · 東京 · 📝\nsecond line"))
    fields = dict(orgId="org_test0001", subject=subject, tool="save", principal=dict(kind="agent", id="agt_test0001"),
                  argumentsHash=digest(save), version=1)
    request_hash = digest(dict(protocol="admetos.record.request.v1", **fields,
                               idempotencyKey=key["requestId"], ifMatch=None))
    results = []
    modes = ["default"] if CLIENT == "1.30.0" else ["default", "legacy"] + ([REVISION] if modern else [])
    for mode in modes:
        sessions = []
        for stage in ["default", "edit", "restart"]:
            writable = stage == "edit"
            async with connect(root / "dev.mjs", writable, mode, modern) as (client, server, protocol, instructions):
                per_request = modern and CLIENT == "2.4.1" and mode != "legacy"
                check(protocol == (REVISION if per_request else "2025-11-25"), "version")
                identity = dict(name=app, version=json.loads((root / "node_modules/@admetos/sdk/package.json").read_bytes())["version"])
                if mode == REVISION:
                    # This mode skips discovery altogether. List tools in the first request.
                    check(server is None and instructions is None, "expected a direct request")
                else:
                    check(server == identity and subject in instructions, "discovery")
                page = wire(await client.list_tools())
                if per_request:
                    check(page["resultType"] == "complete" and page["ttlMs"] == 0 and
                          page["cacheScope"] == "private" and page["_meta"][SERVER] == identity, "catalog freshness")
                items = page["tools"]
                tools = sorted(t["name"] for t in items)
                check(tools == ["get", "receipt"] + (["save"] if writable else []), "catalog")
                check(all(t["_meta"][KEY] == 1 and t["outputSchema"]["type"] == "object" for t in items), "schemas")
                calls = 0

                async def call(name, args, failure=None):
                    nonlocal calls
                    calls += 1
                    response = wire(await client.call_tool(name, args))
                    if per_request:
                        check(response["resultType"] == "complete" and response["_meta"][SERVER] == identity, "identity")
                    content = response["content"]
                    check(len(content) == 1 and content[0]["type"] == "text", "content type")
                    if failure:
                        check(response.get("isError") and "structuredContent" not in response, "mixed error")
                        check(content[0]["text"] == failure and
                              response["_meta"][KEY] == {"error": {"code": failure}}, "refusal")
                    else:
                        check(not response.get("isError"), "unexpected error")
                        check(json.loads(content[0]["text"]) == response["structuredContent"], "text mismatch")
                        return response["structuredContent"]

                check(await call("get", location) == dict(version=0, value=None), "shared note across sessions")
                check(await call("receipt", key) == dict(receipt=None), "shared receipt across sessions")
                if writable:
                    first = await call("save", save)
                    for k, v in dict(**fields, receiptVersion=1, requestHash=request_hash).items():
                        check(first[k] == v, "receipt field " + k)
                    check(first == await call("save", save), "replay")
                    await call("save", {**save, "value": {"text": "new"}}, "conflict")
                    await call("save", {**save, "requestId": "local-2"}, "precondition_failed")
                    check(await call("receipt", key) == dict(receipt=first), "changed receipt")
                    check(await call("get", location) == dict(version=1, value=save["value"]), "unexpected record")
                sessions.append(dict(stage=stage, protocol=protocol, tools=tools, calls=calls))
        results.append(dict(version=CLIENT, mode=mode, sessions=sessions))
    return dict(experiment=2 if modern else 1, app=app, language="python", results=results, fields=fields, requestHash=request_hash)


async def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("app", type=Path)
    parser.add_argument("--check", type=Path)
    parser.add_argument("--modern", action="store_true")
    args = parser.parse_args()
    async with asyncio.timeout(90):
        report = await exercise(args.app.resolve(), args.modern)
    if args.check:
        suffix = "-modern" if args.modern else ""
        prior = args.check / f"stdio-python-{CLIENT}{suffix}.json"
        check(report == json.loads(prior.read_text(encoding="utf-8")), "changed stdio result")
        count = len(report["results"])
        print(f"Verified mcp {CLIENT}, {3*count} sessions and {12*count} tool calls.")
    else:
        print(json.dumps(report, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    asyncio.run(main())
