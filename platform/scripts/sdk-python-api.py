"""Review a stable source-level API and release pin without importing optional packages."""

import argparse
import ast
import json
import tomllib
from pathlib import Path
from typing import Any

BASE = Path(__file__).resolve().parents[1]
PROJECT = BASE / "python"
PACKAGE = PROJECT / "src" / "admetos_agent"
DEST = BASE / "docs" / "sdk" / "v1" / "python-api.json"
Function = ast.AsyncFunctionDef | ast.FunctionDef


def source(name: str) -> list[ast.stmt]:
    return ast.parse((PACKAGE / (name + ".py")).read_text(encoding="utf-8")).body


def assignment(module: str, name: str) -> ast.expr:
    (result,) = (
        node.value
        for node in source(module)
        if isinstance(node, ast.Assign)
        and len(node.targets) == 1
        and isinstance(node.targets[0], ast.Name)
        and node.targets[0].id == name
    )
    return result


def signature(node: Function) -> str:
    # Public keyword spellings, order, defaults, async and descriptors count.
    prefix = "".join("@" + ast.unparse(d) + " " for d in node.decorator_list)
    if isinstance(node, ast.AsyncFunctionDef):
        prefix += "async "
    if not node.returns:
        raise ValueError("Missing return type on " + node.name)
    return f"{prefix}def {node.name}({ast.unparse(node.args)}) -> {ast.unparse(node.returns)}"


def describe(module: str, name: str) -> dict[str, Any] | str:
    (node,) = (n for n in source(module) if isinstance(n, Function | ast.ClassDef) and n.name == name)
    if not isinstance(node, ast.ClassDef):
        return signature(node)
    fields = []
    methods = {}
    for item in node.body:
        if isinstance(item, ast.AnnAssign) and not ast.unparse(item.target).startswith("_"):
            fields.append(ast.unparse(item))
        elif isinstance(item, Function) and (
            not item.name.startswith("_") or item.name in ("__init__", "__aenter__", "__aexit__")
        ):
            if item.name in methods:
                raise ValueError("Unrecorded overload on " + item.name)
            methods[item.name] = signature(item)
    return {
        "bases": [ast.unparse(b) for b in node.bases],
        "decorators": [ast.unparse(d) for d in node.decorator_list],
        "fields": fields,
        "methods": methods,
    }


def public(module: str) -> dict[str, Any]:
    names = ast.literal_eval(assignment(module, "__all__"))
    if len(names) != len(set(names)):
        raise ValueError("Duplicate export")
    origins = {
        item.asname or item.name: (node.module, item.name)
        for node in source(module)
        if isinstance(node, ast.ImportFrom) and node.level == 1 and node.module is not None
        for item in node.names
    }
    entries: dict[str, Any] = {}
    for name in names:
        target = origins.get(name, (module, name))
        if target == ("_schema", "PACKAGE_VERSION"):
            entries[name] = "str"
        else:
            entries[name] = describe(*target)
    return entries


def inventory() -> dict[str, Any]:
    project = tomllib.loads((PROJECT / "pyproject.toml").read_text())["project"]
    profile = json.loads((PACKAGE / "_profile.json").read_bytes())
    if project["version"] != profile["packageVersion"]:
        raise ValueError("Match the companion version to the SDK package")
    if not (PACKAGE / "py.typed").is_file() or project["dependencies"]:
        raise ValueError("Preserve the typed, dependency-free base wheel")
    return {
        "inventoryVersion": 1,
        "distribution": project["name"],
        "version": project["version"],
        "python": project["requires-python"],
        "extras": project["optional-dependencies"],
        "profileVersion": profile["profileVersion"],
        "protocolVersion": profile["version"],
        "bindings": {
            "MAX_BYTES": ast.unparse(assignment("_wire", "MAX_BYTES")),
            "ISSUER": profile["issuer"],
            "ORIGIN": profile["origin"],
            **{
                alias: ast.unparse(assignment(module, alias))
                for alias, module in (
                    ("T_co", "turn"),
                    ("Outcome", "_session"),
                    ("SubmissionKind", "turn"),
                    ("Code", "errors"),
                )
            },
        },
        "admetos_agent": public("__init__"),
        "admetos_agent.https": public("https"),
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--write", action="store_true")
    args = parser.parse_args()
    data = inventory()
    output = (json.dumps(data, sort_keys=True, indent=2) + "\n").encode()
    if args.write:
        DEST.write_bytes(output)
    elif DEST.read_bytes() != output:
        raise SystemExit("Review the Python API changes before updating python-api.json with --write")
    total = len(data["admetos_agent"]) + len(data["admetos_agent.https"])
    print(f"Verified {total} public Python names at {data['version']}.")


if __name__ == "__main__":
    main()
