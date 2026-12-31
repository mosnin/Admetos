"""Collapse the independent little-endian census to 8,192 children for a portable recount."""
from array import array
from hashlib import sha256
import json
from pathlib import Path
import sys


def run(file):
    if sys.byteorder != "little" or array("I").itemsize != 4:
        raise SystemExit("Expected little-endian unsigned 32-bit words")
    evidence = Path(__file__).resolve().parents[1] / "docs/sdk/v1/evidence"
    hashes = json.loads((evidence / "geometry-crosscheck.json").read_text())["matches"]
    with open(file, "rb") as stream:
        def counts(name):
            values = array("I")
            values.fromfile(stream, 2**24)
            if name == "billionGroups" and sha256(values).hexdigest() != hashes["billionHomes"]:
                raise ValueError("Different population")
            grouped = [sum(values[i:i+2048]) for i in range(0, len(values), 2048)]
            parents = array("I", (a+b for a,b in zip(grouped[::2], grouped[1::2])))
            if sha256(parents).hexdigest() != hashes[name]:
                raise ValueError("Different group counts")
            return grouped
        population, popular = counts("billionGroups"), counts("millionGroups")
        if stream.read(1):
            raise ValueError("Trailing data")
    # Pack 64 ordered cells on each line to keep the numeric fixture reviewable.
    for index, (key, values) in enumerate((("population", population), ("popular", popular))):
        print(("{" if not index else "],") + '"' + key + '":[')
        for i in range(0, len(values), 64):
            print(",".join(map(str, values[i:i+64])) + ("," if i+64 < len(values) else ""))
    print("]}")


if __name__ == "__main__":
    run(sys.argv[1])
