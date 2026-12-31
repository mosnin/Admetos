"""Internal, synthetic target rehearsal only. No operator overlay inputs."""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from target import build, inputs, review


def main() -> None:
    root = Path(sys.argv[1])
    store = Path(sys.argv[2])
    inputs.require(root.resolve(strict=True) == root and root.name.startswith("admetos-target-check-"), "fixture directory")
    inputs.require(store.resolve(strict=True) == store and store.name == "v10" and store.is_dir(), "v10 store")
    fixture = inputs.example(inputs.products())
    fixture["gateway"]["groupGrants"] = "private-reads"
    fixture["origins"]["mcp"] += "/tools/mcp"
    fixture["links"]["billingClients"] = ["connections", "drive"]
    fixture["links"]["eventPublishers"] = ["billing", "cards", "connections", "drive", "messaging"]
    # Prove the input has only the fixed local values. Retain the original
    # exact ordering and whitespace for the target review.
    source = inputs.read_local(root / "full.json", inputs.FILE_LIMIT)
    values = json.loads(source)
    if "policyTransport" in values.get("gateway", {}):
        fixture["gateway"]["policyTransport"] = {
            "entrypoint": "McpPolicy",
            "releaseId": inputs.digest((inputs.SOURCE / "e2e/workerd/private-policy.ts").read_bytes()),
            "conformanceId": inputs.digest(b"local rehearsal only"),
        }
    if "recordServices" in values:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from target_records import rehearsal
        fixture = rehearsal()
        # Only the verified proposal fingerprints may vary with changes
        # to built-in definitions. Check all constructor inputs locally.
        for row in fixture["recordServices"]["workers"]:
            row["enabled"] = True
        fixture["recordServices"]["review"] = values["recordServices"]["review"]
        inputs.validate(values, inputs.products())
    snapshot = None
    if "ownerServices" in values:
        sys.path.insert(0, str(Path(__file__).resolve().parent))
        from owner_runtime import expected
        fixture = expected(root, values)
        snapshot = root / "owner-input"
    inputs.require(values == fixture, "synthetic rehearsal values")
    record, files, _ = review.candidate(source, snapshot)
    inputs.require(record["id"] == sys.argv[3] and record["tier"] == "rehearsal", "synthetic review")
    review.verify(root / "full", files)
    data = build.measure(record, files, store, root)
    review.verify(root / "full", files)
    with (root / "inventory.json").open("xb") as handle:
        handle.write(data)
    sys.stdout.buffer.write(inputs.pretty(build.subject(record, inputs.digest(data))))


if __name__ == "__main__":
    main()
