"""Select and independently check the peak 12-bit writer from the existing population."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import runpy
import struct
import subprocess
import sys

HERE = Path(__file__).resolve().parent
HOME = runpy.run_path(str(HERE/"geometry-vectors.py"))["home"]
BASE = HERE.parent/"docs/sdk/v1/evidence"
if not BASE.is_dir():
    BASE = HERE.parent/"architecture/evidence"
ORIGINAL = json.loads((BASE/"geometry-crosscheck.json").read_text())["matches"]["billionHomes"]


def require(ok, why):
    if not ok:
        raise ValueError(why)


def first_pass(executable, source):
    if source:
        data = source.read_bytes()
    else:
        data = subprocess.run([executable], stdout=subprocess.PIPE, check=True).stdout
    require(len(data) == 2 * 4 * 2**24, "expected both original histograms")
    counts = memoryview(data)[:4 * 2**24]
    require(sys.byteorder == "little" and sha256(counts).hexdigest() == ORIGINAL, "population changed")
    values = counts.cast("I")
    groups = [sum(values[i:i+4096]) for i in range(0, len(values), 4096)]
    require(sum(groups) == 10**9 and max(groups) == 245818, "unexpected peak group")
    index = groups.index(max(groups))
    return index, list(values[4096 * index:4096 * (index+1)])


def second_pass(executable, group, expected):
    selected = bytearray(2**24)
    selected[group*4096:(group+1)*4096] = bytes([1])*4096
    raw = subprocess.run([executable, "--detail"], input=selected, stdout=subprocess.PIPE, check=True).stdout
    require(len(raw) == sum(expected)*8, "wrong number of peak records")
    previous, tally = -1, [0]*4096
    for home, profile in struct.iter_unpack("<II", raw):
        require(previous < profile < 10**9 and home >> 12 == group, "wrong peak record")
        require(HOME("org_example1", "urn:admetos:demo:profile:"+str(profile)) == home, "coordinate changed")
        tally[home & 4095] += 1
        previous = profile
    require(tally == expected, "individual home totals changed")
    return raw


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("executable", type=Path, help="compiled geometry-crosscheck.cpp")
    parser.add_argument("destination", type=Path, help="new file for little-endian home and profile pairs")
    parser.add_argument("--census", type=Path, help="reuse a complete original histogram after checking its digest")
    args = parser.parse_args()
    binary = str(args.executable.resolve())
    key, counts = first_pass(binary, args.census)
    result = second_pass(binary, key, counts)
    with args.destination.open("xb") as out:
        out.write(result)
    print(json.dumps(dict(prefix=f"{key:012b}", profiles=sum(counts), left=sum(counts[:2048]),
                          right=sum(counts[2048:]), sha256=sha256(result).hexdigest()), sort_keys=True))
