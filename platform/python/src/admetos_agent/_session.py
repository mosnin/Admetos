"""Stateless MCP 2025-11-25. No fallback, discovery URLs or mutable session headers."""

from collections.abc import Callable
from dataclasses import dataclass
from typing import Any, Literal

from ._schema import META, PACKAGE_VERSION, PENDING
from ._wire import MAX_BYTES, canonical, decode, digest, integer, invalid, mapping, shape
from .contract import Application, _Tool
from .errors import AdmetosError
from .gateway import VERSION, Gateway, Request, Response
from .journal import Hold
from .records import Agent, Source

Outcome = Literal["result", "pending_approval", "refused", "indeterminate", "tool_error"]


@dataclass(frozen=True, slots=True, repr=False)
class Answer:
    kind: Outcome
    value: dict[str, Any] | None = None
    untrusted: Source | None = None
    hold: Hold | None = None


def _label(meta: dict[str, Any]) -> Source | None:
    return Source.parse(meta[META["output"]]) if META["output"] in meta else None


def _rpc_error(raw: object) -> Answer:
    error = mapping(raw)
    code = integer(error.get("code"), -(2**31), 2**31 - 1)
    detail = mapping(error.get("data", {}))
    label = _label(mapping(detail.get("_meta", {})))
    if label is None and code in {-32030, -32031, -32600, -32601, -32602}:
        return Answer("refused")
    return Answer("tool_error", untrusted=label)


def _answer(raw: object, params: dict[str, Any], tool: _Tool | None) -> Answer:
    result = mapping(raw)
    content = result.get("content")
    if type(content) is not list or any(type(mapping(block).get("type")) is not str for block in content):
        invalid()
    meta = mapping(result.get("_meta", {}))
    label = _label(meta)
    error = result.get("isError", False)
    has_error_detail = META["error"] in meta
    if type(error) is not bool or (has_error_detail and (not error or "structuredContent" in result)):
        invalid()
    if META["uncertain"] in meta:
        return Answer("indeterminate", untrusted=label)
    if META["pending"] in meta:
        if not error or meta[META["pending"]] is not True:
            invalid()
        pending = mapping(meta[META["error"]] if has_error_detail else result.get("structuredContent"))
        PENDING.validate(pending)
        signature = digest(params["arguments"])
        if (
            pending["tool"] != params["name"]
            or pending["argumentsHash"] != signature
            or any(o["argumentsHash"] != signature for o in pending["obligations"])
        ):
            invalid()
        approval = pending.get("approval")
        hold = Hold(approval["id"], approval["expiresAt"]) if approval else None
        return Answer("pending_approval", untrusted=label, hold=hold)
    if error:
        return Answer("tool_error", untrusted=label)
    value = mapping(result.get("structuredContent"))
    if tool:
        tool.outputs.validate(value)
    return Answer("result", value, label)


class Session:
    def __init__(self, gateway: Gateway, agent: Agent, live: Callable[[], None]) -> None:
        self.gateway = gateway
        self.agent = agent
        self.url = f"{gateway.origin}/{agent.slug}/all"
        self._live = live
        self._id = 0

    async def _request(self, method: str, params: dict[str, Any] | None, tool: _Tool | None = None) -> Answer:
        self._live()
        envelope: dict[str, object] = {"jsonrpc": "2.0", "method": method}
        if params is not None:
            self._id += 1
            envelope.update(id=self._id, params=params)
        body = canonical(envelope).encode("utf-8")
        token = await self.gateway._credential(self.agent, tool.scopes if tool else ())
        request = Request(self.url, token, body, None if method == "initialize" else VERSION)
        self._live()
        # From this point a failed return can hide a commit.
        try:
            reply = await self.gateway.post(request)
            self._live()
            if type(reply) is not Response or type(reply.body) is not bytes or len(reply.body) > MAX_BYTES:
                invalid()
            status = integer(reply.status, 100, 599)
            if 400 <= status < 500 and status != 408:
                return Answer("refused")
            if params is None:
                if status != 202 or reply.body:
                    invalid()
                return Answer("result")
            if status != 200 or reply.media_type.partition(";")[0].strip().lower() != "application/json":
                invalid()
            message = shape(decode(reply.body), "jsonrpc id", "result error")
            if (
                message["jsonrpc"] != "2.0"
                or integer(message["id"], 1) != self._id
                or (("result" in message) == ("error" in message))
            ):
                invalid()
            if "error" in message:
                return _rpc_error(message["error"])
            if method == "initialize":
                hello = mapping(message["result"])
                if hello.get("protocolVersion") != VERSION:
                    invalid()
                mapping(mapping(hello.get("capabilities")).get("tools"))
                return Answer("result")
            return _answer(message["result"], params, tool)
        except Exception:  # noqa: BLE001 - a post may have committed before any callback error
            # Suppress raw HTTP, credential and untrusted tool diagnostics. The
            # caller's private claim remains even on a service refusal.
            return Answer("indeterminate")

    async def start(self, app: Application) -> None:
        hello = await self._request(
            "initialize",
            {
                "protocolVersion": VERSION,
                "capabilities": {},
                "clientInfo": {"name": "admetos-agent", "version": PACKAGE_VERSION},
            },
        )
        if (
            hello.kind != "result"
            or (await self._request("notifications/initialized", None)).kind != "result"
        ):
            raise AdmetosError("unavailable")
        for tool in app._tools:
            descriptor = await self._request(
                "tools/call",
                {
                    "name": "admetos_describe",
                    "arguments": {"name": tool.remote},
                },
            )
            if (
                descriptor.kind != "result"
                or descriptor.untrusted
                or canonical(descriptor.value) != tool.descriptor
            ):
                raise AdmetosError("conflict")

    async def send(
        self, tool: _Tool, data: dict[str, Any], source: Source | None, operation: str | None
    ) -> Answer:
        params: dict[str, Any] = {"name": tool.remote, "arguments": data}
        meta: dict[str, object] = {}
        if source:
            meta[META["input"]] = source.wire()
        if operation is not None:
            meta[META["key"]] = operation
        if meta:
            params["_meta"] = meta
        return await self._request("tools/call", params, tool)
