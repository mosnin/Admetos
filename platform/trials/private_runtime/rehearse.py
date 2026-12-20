"""Reproducible local installation and direct receiver baseline. No network clients."""
import hashlib
import json
import math
from pathlib import Path
from tempfile import TemporaryDirectory
from time import perf_counter, sleep

from receiver import install, reconcile, audit, rotate, connect
from review import review


def check(condition, msg):
    if not condition:
        raise RuntimeError(msg)


def starter():
    source = b"Review v1\fready"
    revision = hashlib.sha256(source).hexdigest()
    proof = review(source, revision, "text", {"page": 2, "quote": "ready"})
    check(proof is not None, "missing local proof")
    return proof


def restore_trial(proof):
    with TemporaryDirectory() as name:
        root = Path(name)
        source, replica, other = [root / x for x in ("original", "observer", "other")]
        install(source, "first", proof.revision)
        install(other, "second", proof.revision)
        reconcile(source, "first", ["existing"], proof, 1, "initial")
        rotate(source, "first", proof.revision, False)
        # Export only records, never grants. Restore into a fresh, disabled receiver.
        install(replica, "first", proof.revision)
        rotate(replica, "first", proof.revision, False)
        with connect(source) as old, connect(replica, True) as new:
            new.executemany("INSERT INTO effect VALUES(?,?,?,?,?,?)", old.execute("SELECT * FROM effect"))
            new.executemany("INSERT INTO charge VALUES(?,?,?)", old.execute("SELECT * FROM charge"))
        check(audit(replica, "first", ["existing"], proof.revision, proof.page), "lost receipt")
        for path, org in ((replica,"first"), (other,"first")):
            check(reconcile(path, org, ["new"], proof, 1, "stale") == {"new":"held"}, "grant leaked")
        source.unlink()
        replica.unlink()
        check(reconcile(other, "second", ["new"], proof, 1, "other") == {"new":"committed"},
              "unrelated workspace unavailable")
        check(audit(other, "second", ["new"], proof.revision, proof.page), "other receipt missing")
    check(not root.exists(), "disposable installation remained")


def load_trial(proof, factor, duration=1.0):
    # Equal offered mix per multiplier, with deterministic arrival times.
    rate = 100 * factor
    jobs = int(rate * duration)
    times = {"busy": [], "quiet": []}
    expected = {org: [] for org in times}
    with TemporaryDirectory() as name:
        db = {org: Path(name)/org for org in times}
        for org in times:
            install(db[org], org, proof.revision)
        start = perf_counter()
        peak = 0
        for i in range(jobs):
            due = start + i/rate
            if due > perf_counter():
                sleep(max(0, due-perf_counter()))
            peak = max(peak, min(jobs, int((perf_counter()-start)*rate)+1)-i)
            org = "quiet" if i % 10 == 0 else "busy"
            op = f"op/{i}"
            expected[org].append(op)
            reconcile(db[org], org, [op], proof, 1, "baseline")
            times[org].append(1000*(perf_counter()-due))
        elapsed = perf_counter()-start
        for org in times:
            check(audit(db[org], org, expected[org], proof.revision, proof.page), "receipt mismatch")
        return {"factor": factor, "offered_per_second":rate, "verified":jobs,
                "peak_outstanding":peak, "drain_ms":round(1000*max(0, elapsed-duration),2),
                "latency_ms":{org:{f"p{p}":round(sorted(values)[math.ceil(p*len(values)/100)-1],3)
                               for p in (95,99)} for org,values in times.items()}}


if __name__ == "__main__":
    proof = starter()
    restore_trial(proof)
    print(json.dumps({"restore":"pass", "direct":[load_trial(proof, f) for f in (1,3,10)]}, indent=2))
