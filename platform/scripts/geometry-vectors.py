"""Independent, dependency-free implementation of the v1 placement test vectors.

Run from platform/ with python3 scripts/geometry-vectors.py --check.
"""
import argparse
import json
from pathlib import Path

FIXTURE = Path(__file__).resolve().parents[1] / "packages/sdk/test/fixtures/geometry-v1.json"
# The offline developer kit carries a local copy of the portable vectors.
if Path(__file__).with_name("geometry-v1.json").is_file():
    FIXTURE = Path(__file__).with_name("geometry-v1.json")
MASK = 2**32 - 1


def home(org, urn):
    wire = json.dumps([org, urn], separators=(",", ":"), ensure_ascii=False).encode("utf-16-le")
    a, b = 0x811C9DC5, 0x01000193
    for i in range(0, len(wire), 2):
        n = wire[i] + 256 * wire[i + 1]
        a = ((a ^ n) * 0x01000193) & MASK
        b = ((b ^ n) * 0x5BD1E995) & MASK
    x = a ^ ((b << 13) & MASK) ^ (b >> 19)
    x = ((x ^ (x >> 16)) * 0x85EBCA6B) & MASK
    x = ((x ^ (x >> 13)) * 0xC2B2AE35) & MASK
    return (x ^ (x >> 16)) >> 8


def collision():
    seen = {}
    for i in range(100_000):
        key = ("org_example1", f"urn:admetos:demo:profile:{i}")
        slot = home(*key)
        if slot in seen:
            return seen[slot], key
        seen[slot] = key
    raise AssertionError("expected a collision in the reference population")


def vectors():
    for org, subject in [
        ("org_example1", "urn:admetos:demo:profile:0"),
        ("org_example1", "urn:admetos:demo:profile:999999999"),
        ("org_example2", "urn:admetos:demo:profile:0"),
        ("org_example1", "urn:admetos:work:profile:0"),
        ('a"b\\c', "urn:admetos:ab:task:_.~-"),
        ("café𐐷", "urn:admetos:xx:note:21"),
        *collision(),
    ]:
        slot = home(org, subject)
        yield dict(orgId=org, subject=subject, home=slot, name=f"v1/{slot:06x}", cell=f"{slot:024b}"[:12])


if __name__ == "__main__":
    cli = argparse.ArgumentParser()
    cli.add_argument("--check", action="store_true")
    args = cli.parse_args()
    output = json.dumps(list(vectors()), ensure_ascii=False, indent=2) + "\n"
    if args.check:
        if FIXTURE.read_text() != output:
            raise SystemExit("v1 coordinates changed")
    else:
        FIXTURE.parent.mkdir(parents=True, exist_ok=True)
        FIXTURE.write_text(output)
