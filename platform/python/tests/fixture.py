"""Synthetic, private test projection of an already reviewed release."""

import copy
from typing import Any

from admetos_agent._schema import PROFILE


def closed(**fields: object) -> dict[str, Any]:
    return {"type": "object", "additionalProperties": False, "properties": fields, "required": list(fields)}


def release() -> dict[str, Any]:
    urn = {"type": "string"}
    version = {"type": "integer", "minimum": 0}
    saved = copy.deepcopy(PROFILE["receipt"])
    note = {"type": "string", "minLength": 1, "maxLength": 32}
    get = {
        "name": "get",
        "description": "Read",
        "agents": True,
        "acceptsIfMatch": False,
        "scopes": ["context:read"],
        "inputSchema": closed(urn=urn),
        "outputSchema": closed(text=note, version=version),
    }
    save = {
        **get,
        "name": "save",
        "description": "Save",
        "acceptsIfMatch": True,
        "scopes": ["context:write"],
        "keyArgument": "key",
        "inputSchema": closed(urn=urn, version=version, text=note, key={"type": "string"}),
        "outputSchema": saved,
    }
    receipt = {
        **get,
        "name": "receipt",
        "description": "Check a save",
        "inputSchema": closed(urn=urn, key={"type": "string"}),
        "outputSchema": closed(receipt={"anyOf": [saved, {"type": "null"}]}),
    }
    tools = [get, receipt, save]
    policies = [
        {"name": item["name"], "effect": "read" if item != save else "write", "target": {"argument": "urn"}}
        for item in tools
    ]
    return {
        "contractVersion": 1,
        "manifest": {
            "id": "demo",
            "manifestVersion": 1,
            "auth": {
                "scopes": ["context:read", "context:write"],
                "agents": {"scopes": ["context:read", "context:write"]},
            },
            "objects": [{"kind": "profile"}],
            "mcp": {"tools": policies},
        },
        "tools": tools,
    }
