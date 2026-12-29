"""Only used by local targets.mjs. All values and app names are fixtures."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from target_owners import PUBLISHERS, fixture, launch, review_files
from target import inputs, owner_contract


def fixed(target):
    target["links"]["billingClients"] = ["connections", "drive"]
    target["links"]["eventPublishers"] = ["billing", "cards", "connections", "drive", "messaging"]
    target["origins"]["mcp"] += "/tools/mcp"
    target["gateway"]["groupGrants"] = "private-reads"
    return target


def expected(root, values):
    settings = fixed(launch())
    settings["ownerServices"]["review"] = values["ownerServices"]["review"]
    for row in inputs.owner_workers(settings):
        proof = root / "full/apps" / row["app"] / owner_contract.FILE
        artifact = json.loads(inputs.read_local(proof, 32768))
        row["artifactId"] = artifact["artifactId"]
        row["enabled"] = True
    inputs.validate(values, inputs.products())
    return settings


def main():
    if sys.argv[1:] == ["--registrations"]:
        return {row["app"]: review_files(row["app"], row["url"])[0] for row in inputs.owner_workers(launch())}
    inputs.require(len(sys.argv) == 2, "synthetic runtime")
    base = Path(sys.argv[1])
    inputs.require(base.resolve(strict=True) == base and base.name.startswith("admetos-target-check-"), "fixture directory")
    scripts = {app: inputs.read_local(base / "owner-code" / app / "index.js", owner_contract.LIMITS["worker.mjs"])
               for app in PUBLISHERS}
    return fixed(fixture(base / "owner-input", scripts))


if __name__ == "__main__":
    print(json.dumps(main()))
