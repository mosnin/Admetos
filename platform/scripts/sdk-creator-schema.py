"""Check the project creator's local JSON protocol independently with jsonschema 4.26."""
from collections import Counter
from hashlib import sha256
import json
from pathlib import Path
import sys
from jsonschema import Draft202012Validator

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "architecture" if (ROOT / "architecture").is_dir() else ROOT / "docs/sdk/v1"
SPEC = json.loads((DOCS / "project.v1.schema.json").read_text())
Draft202012Validator.check_schema(SPEC)
VALIDATOR = Draft202012Validator(SPEC, format_checker=Draft202012Validator.FORMAT_CHECKER)


def require(ok, label):
    if not ok:
        raise ValueError(label)


def valid(frame):
    if not VALIDATOR.is_valid(frame):
        return False
    if frame["kind"] not in ("created", "planned"):
        return True
    files = frame["files"]
    names = [item["path"] for item in files]
    if sorted(set(names)) != names:
        return False
    inputs = ["admetos.project.v1", *([item["path"], item["sha256"]] for item in files)]
    raw = json.dumps(inputs, separators=(",", ":")).encode()
    return frame["digest"] == "sha256:" + sha256(raw).hexdigest()


def replay(frames):
    kinds = Counter(item["kind"] for item in frames)
    require(kinds["planned"] and kinds["created"] == 1 and kinds["error"], "missing result")
    for i, frame in enumerate(frames):
        require(valid(frame), f"invalid frame {i}")
    plan = next(item for item in frames if item["kind"] == "planned")
    first, *other = plan["files"]
    mutations = [
        dict(projectVersion=2), dict(unknown=True), dict(appId="A"), dict(mode="local"),
        dict(next=[["npm", "ci"]]), dict(files=[]), dict(files=[*other, first]),
        dict(files=[first, *other, first]), dict(files=[dict(first, path="../file"), *other]),
        dict(files=[dict(first, bytes=-1), *other]), dict(files=[dict(first, sha256="0"*64), *other]),
        dict(digest="sha256:"+"1"*64),
    ]
    for i, fields in enumerate(mutations):
        require(not valid({**plan, **fields}), f"accepted mutation {i}")
    print(json.dumps(dict(validated=len(frames), rejected=len(mutations), kinds=dict(sorted(kinds.items())))))


if __name__ == "__main__":
    replay(json.load(sys.stdin))
