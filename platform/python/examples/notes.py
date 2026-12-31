"""Use one approved agent and recover a save. Run this from the developer kit."""

import asyncio
from pathlib import Path
from tempfile import TemporaryDirectory

from field_notes import Client, load
from local import Demo

from admetos_agent import AgentTurn, Journal, Review

APP = load(Path(__file__).with_name("contract.v1.json"))
NOTE = f"urn:admetos:{APP.id}:note:launch"
KEY = "first-note"
TEXT = "Approve the draft before publication."


async def run(store: Path) -> None:
    demo = Demo(APP)

    def review(call: Review) -> bool:
        if call.agent != demo.agent or call.app != APP.id or call.target != NOTE:
            return False
        if call.tool == "get":
            return call.input == {"urn": NOTE}
        if call.tool == "receipt":
            return call.input == {"urn": NOTE, "requestId": KEY}
        return (
            call.tool == "save"
            and call.untrusted is not None
            and call.untrusted.tool == "get"
            and call.expected is not None
            and call.expected.version == 1
            and call.operation == KEY
            and call.input == {"urn": NOTE, "requestId": KEY, "version": 0, "value": {"text": TEXT}}
        )

    log = Journal.create(store, demo.agent)
    async with AgentTurn(APP, demo.gateway, log, permit=review, max_calls=2, duration_ms=5000) as turn:
        notes = Client(turn)
        read = await notes.get({"urn": NOTE})
        if read.kind != "result" or read.value is None or read.value["version"] != 0:
            raise RuntimeError("The note is unavailable or has already changed.")
        print("Read the empty note. Host reviewed version zero.")
        saved = await notes.save({"urn": NOTE, "value": {"text": TEXT}}, operation=KEY, expected_version=0)
        if saved.kind != "indeterminate":
            raise RuntimeError("Expected the demo to interrupt one save.")
        print("Save reply lost. No automatic retry.")

    # Reopen the private log for the same agent. The recovery call is a
    # separate authorized read. An absent receipt would leave the edit open.
    reopened = Journal(store, demo.agent)
    async with AgentTurn(APP, demo.gateway, reopened, permit=review, max_calls=1, duration_ms=5000) as turn:
        status = await turn.reconcile("receipt", subject=NOTE, operation=KEY)
        if status.evidence is None or status.evidence.receipt is None:
            raise RuntimeError("No matching receipt. Keep this change open for review.")
        version = status.evidence.receipt.expected.version
        print(f"Matched version {version} after reopening the log. Service commits = {demo.commits}.")


if __name__ == "__main__":
    # Only this disposable demo deletes the private log on exit.
    with TemporaryDirectory() as folder:
        asyncio.run(run(Path(folder) / "caller.db"))
