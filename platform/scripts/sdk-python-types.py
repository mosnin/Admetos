"""Mypy negative controls for the generated Field Notes module.

Copy next to field_notes.py. An unexpected acceptance makes the corresponding
ignore unused, which strict mode reports as a failure.
"""

from typing import assert_type

from field_notes import Client

from admetos_agent import Submission


async def inspect_client(client: Client) -> None:
    note = await client.get({"urn": "urn:admetos:field-notes:note:demo"})
    if note.value is not None:
        assert_type(note.value["version"], int)
        if note.value["value"] is not None:
            assert_type(note.value["value"]["text"], str)
    values = {"text": "One note"}
    target = "urn:admetos:field-notes:note:demo"
    saved = await client.save({"urn": target, "value": {"text": "One note"}}, operation="save", expected_version=0)
    assert_type(saved, Submission)
    await client.save({"urn": target, "value": {"text": 7}}, operation="save", expected_version=0)  # type: ignore[typeddict-item]
    await client.save({"urn": target, "value": {"text": "Several"}, "version": 1}, operation="save", expected_version=0)  # type: ignore[typeddict-unknown-key]
    await client.save({"urn": target, "value": {"text": "One note"}})  # type: ignore[call-arg]
    await client.get({"urn": target, "prepare": "yes"})  # type: ignore[typeddict-item]
    await client.receipt({"urn": target})  # type: ignore[typeddict-item]
    await client.remove({"urn": target, "value": values})  # type: ignore[attr-defined]
