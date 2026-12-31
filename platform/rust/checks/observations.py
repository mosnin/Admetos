"""Compare the handbook cases against both a finite model and compiled reads."""
from collections import Counter
from itertools import product
import json
from pathlib import Path
import sys

PIN = Path(__file__).resolve().parents[1] / "inventory/reads-1.27.jsonl"
CONDITIONS = ("current", "unenrolled", "withdrawn", "key_required", "withdraw_during",
              "finish_failed", "late")


def expected():
    for limit, load, condition, present, actor, transport in product(
            (None, 1), ("empty", "same", "neighbor"), CONDITIONS, (True, False),
            ("person", "agent"), ("rust", "mcp")):
        # Admission precedes live checks. Completion and release of the
        # answer are separate events when the host deadline fires last.
        opened = not (limit and load == "same")
        loaded = opened and condition not in ("unenrolled", "withdrawn", "key_required")
        finished = loaded and condition not in ("withdraw_during", "finish_failed")
        if condition == "late":
            # Closing time is authoritative even if the record was full.
            decision = "uncertain"
        elif not opened:
            decision = "capacity"
        elif not loaded or condition == "withdraw_during":
            decision = "refused"
        elif condition == "finish_failed":
            decision = "uncertain"
        else:
            decision = "returned" if present else "absent"
        yield dict(limit=limit, load=load, condition=condition, present=present, actor=actor,
                   transport=transport, decision=decision, opened=int(opened), loaded=int(loaded),
                   finished=int(finished), discarded=int(opened and not finished))


def verify(observed):
    counts = Counter()
    for index, (record, raw) in enumerate(zip(expected(), observed.splitlines(), strict=True), 1):
        wanted = json.dumps(record, separators=(",", ":"), sort_keys=True).encode("ascii")
        if raw != wanted:
            raise ValueError(f"Different outcome or stage count at row {index}")
        counts[record["decision"]] += 1
    if observed != PIN.read_bytes():
        raise ValueError("Rebuild and review the handbook observations")
    print(sum(counts.values()), "synthetic status decisions", dict(counts))


if __name__ == "__main__":
    verify(sys.stdin.buffer.read(256 * 1024))
