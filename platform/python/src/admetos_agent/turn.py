"""One trusted, serial agent host. No authority is conveyed by a proposal."""

import asyncio
import inspect
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import UTC, datetime
from types import TracebackType
from typing import Any, Generic, Literal, Self, TypeVar

from ._session import Answer, Outcome, Session
from ._wire import MAX_INTEGER, canonical, decode, integer, invalid, mapping
from .contract import Application, _Tool
from .errors import AdmetosError
from .gateway import Gateway
from .journal import Attempt, Journal
from .records import _OP, Agent, Evidence, Expected, Source, compare, expect, latest, pattern

T_co = TypeVar("T_co", covariant=True)


@dataclass(frozen=True, slots=True, repr=False)
class Review:
    """Private snapshot for host policy. The input property returns a fresh copy."""

    agent: Agent
    app: str
    contract_digest: str
    tool: str
    effect: Literal["read", "write"]
    scopes: tuple[str, ...]
    target: str | None
    input_json: str
    policy_json: str
    untrusted: Source | None
    operation: str | None
    expected: Expected | None

    @property
    def input(self) -> dict[str, Any]:
        return mapping(decode(self.input_json))


@dataclass(frozen=True, slots=True, repr=False)
class Read(Generic[T_co]):
    kind: Outcome
    value: T_co | None
    untrusted: Source | None


SubmissionKind = Literal[
    "observe",
    "conflict",
    "discrepancy",
    "result",
    "pending_approval",
    "refused",
    "tool_error",
    "indeterminate",
]


@dataclass(frozen=True, slots=True, repr=False)
class Submission:
    """Only result carries matched evidence. No other kind invites another send."""

    kind: SubmissionKind
    attempt: Attempt | None
    evidence: Evidence | None = None


@dataclass(frozen=True, slots=True, repr=False)
class Observation:
    """A private, terminal receipt read. A missing result remains unresolved."""

    kind: Outcome
    evidence: Evidence | None
    untrusted: Source | None


class AgentTurn:
    """Use once with async with. One selected application and one verified agent.

    The host supplies its own access restrictions and a persistent journal. A
    successful read can precede another action. Submission or reconciliation
    ends this turn regardless of outcome.
    """

    def __init__(
        self,
        app: Application,
        gateway: Gateway,
        journal: Journal,
        *,
        permit: Callable[[Review], bool],
        max_calls: int,
        duration_ms: int,
        untrusted: Source | None = None,
    ) -> None:
        if (
            type(app) is not Application
            or type(gateway) is not Gateway
            or type(journal) is not Journal
            or not callable(permit)
            or inspect.iscoroutinefunction(permit)
            or inspect.iscoroutinefunction(type(permit).__call__)
            or (untrusted is not None and type(untrusted) is not Source)
        ):
            invalid()
        self._app = app
        self._journal = journal
        self._permit = permit
        self._source = untrusted
        self._remaining = integer(max_calls, 1, 100)
        self._duration = integer(duration_ms, 1, 120000) / 1000
        self._state = "new"
        self._until = 0.0
        self._session = Session(gateway, journal.agent, self._live)

    @property
    def app(self) -> Application:
        return self._app

    @property
    def untrusted(self) -> Source | None:
        return self._source

    @property
    def closed(self) -> bool:
        return self._state == "closed" or (
            self._state != "new" and asyncio.get_running_loop().time() >= self._until
        )

    @property
    def remaining(self) -> int:
        return 0 if self.closed else self._remaining

    def close(self) -> None:
        self._state = "closed"

    def _live(self) -> None:
        if self._state in {"new", "closed"}:
            raise AdmetosError("closed")
        if asyncio.get_running_loop().time() >= self._until:
            self.close()
            raise AdmetosError("deadline_exceeded")

    async def __aenter__(self) -> Self:
        if self._state != "new":
            raise AdmetosError("closed")
        self._state = "busy"
        self._until = asyncio.get_running_loop().time() + self._duration
        try:
            async with asyncio.timeout_at(self._until):
                await self._session.start(self._app)
                self._live()
                self._state = "ready"
                return self
        except TimeoutError:
            raise AdmetosError("deadline_exceeded") from None
        finally:
            if self._state != "ready":
                self.close()

    async def __aexit__(
        self, exc_type: type[BaseException] | None, exc: BaseException | None, tb: TracebackType | None
    ) -> None:
        self.close()

    @asynccontextmanager
    async def _call(self, *, last: bool = False) -> AsyncIterator[None]:
        self._live()
        if self._state != "ready":
            raise AdmetosError("conflict")
        self._state = "busy"
        self._remaining -= 1
        completed = False
        try:
            async with asyncio.timeout_at(self._until):
                yield
                completed = True
        except TimeoutError:
            raise AdmetosError("deadline_exceeded") from None
        finally:
            if completed and not last and self._remaining and self._state == "busy":
                self._state = "ready"
            else:
                self.close()

    def _review(
        self,
        tool: _Tool,
        data: dict[str, Any],
        subject: str | None,
        *,
        operation: str | None = None,
        expected: Expected | None = None,
    ) -> None:
        self._live()
        item = Review(
            self._journal.agent,
            self.app.id,
            self.app.contract_digest,
            tool.name,
            tool.effect,
            tool.scopes,
            subject,
            canonical(data),
            tool.policy,
            self.untrusted,
            operation,
            expected,
        )
        try:
            decision: object = self._permit(item)
        except Exception:  # noqa: BLE001 - the host may raise a private diagnostic
            decision = False
        if decision is not True:
            if inspect.iscoroutine(decision):
                decision.close()
            raise AdmetosError("forbidden")
        self._live()

    async def _read(
        self, tool: _Tool, arguments: object, *, prior: Attempt | None = None, operation: str | None = None
    ) -> Answer:
        if tool.effect != "read":
            raise AdmetosError("forbidden")
        data, subject = self.app._snapshot(tool, arguments)
        if prior:
            self._source = latest(self._source, prior.untrusted)
        self._review(tool, data, subject, operation=operation, expected=prior.expected if prior else None)
        reply = await self._session.send(tool, data, self._source, None)
        self._live()
        source = reply.untrusted
        if reply.kind == "result" and source is None:
            now = datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
            source = Source(self.app.id, tool.name, now)
        self._source = latest(self._source, source)
        if reply.kind != "result":
            self.close()
        return reply

    async def read(self, name: str, arguments: object) -> Read[dict[str, Any]]:
        async with self._call():
            answer = await self._read(self.app._tool(name), arguments)
            return Read(answer.kind, answer.value, self._source)

    async def submit(
        self,
        name: str,
        arguments: object,
        *,
        operation: str,
        expected_version: int,
    ) -> Submission:
        """Supply the key and expected version outside the proposed arguments."""
        async with self._call(last=True):
            tool = self.app._tool(name)
            if tool.effect != "write":
                raise AdmetosError("forbidden")
            args = mapping(decode(canonical(arguments)))
            if (tool.key and tool.key in args) or "version" in args:
                invalid()
            if tool.key:
                args[tool.key] = pattern(operation, _OP)
            if "version" in tool.inputs.required:
                args["version"] = integer(expected_version, 0, MAX_INTEGER - 1)
            data, subject = self.app._snapshot(tool, args)
            if subject is None:
                invalid()
            expected = expect(
                self._journal.agent,
                subject,
                name,
                data,
                operation=operation,
                expected_version=expected_version,
            )
            self._review(tool, data, subject, expected=expected, operation=operation)
            claim = await asyncio.to_thread(self._journal.claim, expected, operation, self._source)
            self._live()
            first = claim.attempt
            if first:
                self._source = latest(self._source, first.untrusted)
            if claim.kind != "claimed":
                return Submission(claim.kind, first)
            if not first:
                raise AdmetosError("storage")
            reply = await self._session.send(tool, data, self._source, operation)
            self._live()
            self._source = latest(self._source, reply.untrusted)
            try:
                attempt = await asyncio.to_thread(
                    self._journal._finish, first, operation, reply.untrusted, reply.hold
                )
            except AdmetosError:
                return Submission("indeterminate", first)
            if reply.kind != "result":
                return Submission(reply.kind, attempt)
            evidence = compare(expected, reply.value)
            return Submission("result" if evidence.kind == "match" else "discrepancy", attempt, evidence)

    async def reconcile(
        self,
        name: str,
        *,
        subject: str,
        operation: str,
        key_argument: str = "requestId",
        receipt_field: str = "receipt",
    ) -> Observation:
        """Read only. Both the original local claim and a present read grant are necessary."""
        async with self._call(last=True):
            tool = self.app._tool(name)
            if (
                tool.effect != "read"
                or tool.target is None
                or type(key_argument) is not str
                or key_argument == tool.target
                or key_argument not in tool.inputs.required
                or type(receipt_field) is not str
                or receipt_field not in tool.outputs.required
            ):
                invalid()
            prior = await asyncio.to_thread(self._journal.lookup, subject, operation)
            if not prior:
                raise AdmetosError("conflict")
            args = {tool.target: subject, key_argument: operation}
            reply = await self._read(tool, args, prior=prior, operation=operation)
            evidence = (
                compare(prior.expected, reply.value[receipt_field]) if reply.value is not None else None
            )
            return Observation(reply.kind, evidence, self._source)
