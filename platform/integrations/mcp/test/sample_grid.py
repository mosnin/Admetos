"""Independent local reference for the fixed-sample planner. No log input."""

import hashlib
import itertools
import json
import math
import random
import subprocess
from decimal import Decimal, localcontext
from fractions import Fraction
from pathlib import Path

M = 1_000_000
HERE = Path(__file__).resolve().parent
EXPECTED = "074c74b7c8b40ac073373a8c7099c5e5322f85aa06b4f2225c65d83c75407065"
PROGRAM = """
import { minimumTrials } from "../health/sample.mjs";
import { readFileSync } from "node:fs";
const cases = JSON.parse(readFileSync(0, "utf8"));
console.log(JSON.stringify(cases.map(args => minimumTrials(...args))));
"""


def grid():
    ceilings = [
        1,
        2,
        3,
        4,
        5,
        10,
        17,
        50,
        100,
        255,
        500,
        999,
        1000,
        1750,
        2000,
        5000,
        10000,
        25000,
        50000,
        100000,
        125000,
        200000,
        333333,
        500000,
        750000,
        900000,
        950000,
        999000,
        999999,
    ]
    counts = [0, 1, 2, 5, 16, 64]
    risks = [1, 100, 1000, 10000, 25000, 50000, 100000]
    yield from itertools.product(ceilings, counts, risks, [1, 2, 4, 5])
    rng = random.Random(4820)
    for _ in range(1000):
        yield rng.randrange(1, M), rng.randrange(65), rng.randrange(1, 100001), rng.randrange(1, 6)


def measure():
    inputs = list(grid())
    run = subprocess.run(
        ["node", "--input-type=module", "-e", PROGRAM],
        cwd=HERE,
        check=True,
        input=json.dumps(inputs),
        capture_output=True,
        text=True,
    )
    return list(zip(inputs, json.loads(run.stdout), strict=True))


def digest(pairs):
    raw = json.dumps(pairs, sort_keys=True, separators=(",", ":")).encode()
    return hashlib.sha256(raw).hexdigest()


def boundaries(pairs):
    for (p, k, risk, m), result in pairs:
        n = result["minimumTrials"]
        if n is None and result.get("issue") == "record_limit":
            yield p, k, risk, m, M, False
        elif isinstance(n, int) and k < n <= M:
            yield p, k, risk, m, n, True
            yield p, k, risk, m, n - 1, False
        else:
            raise ValueError("Unresolved plan")


def verify(pairs):
    exact = decimal = ties = 0
    with localcontext() as context:
        context.prec, context.Emin, context.Emax = 90, -10_000_000, 10_000_000
        for p, k, risk, m, n, accepted in boundaries(pairs):
            if n <= 1000:
                # Direct count of successful sequences, using integer weights.
                good = sum(math.comb(n, i) * (M - p) ** i * p ** (n - i) for i in range(n - k, n + 1))
                probability = Fraction(good, M**n)
                limit = Fraction(risk, M * m)
                exact += 1
                ties += int(probability == limit)
            else:
                # A separate high-precision numerical check. Refuse to make
                # a comparison at a distance below the declared tolerance.
                rate = Decimal(p) / M
                probability = sum(math.comb(n, i) * rate**i * (1 - rate) ** (n - i) for i in range(k + 1))
                limit = Decimal(risk) / (M * m)
                if abs(probability - limit) <= Decimal("1e-60"):
                    raise ValueError("Boundary requires independent exact comparison")
                decimal += 1
            if (probability <= limit) != accepted:
                raise ValueError(f"Incorrect boundary for {(p, k, risk, m, n)}")
    signature = digest(pairs)
    if signature != EXPECTED:
        raise ValueError("Review the planner, grid, interpreter and reference record")
    return {"cases": len(pairs), "rational": exact, "decimal": decimal, "ties": ties, "sha256": signature}


if __name__ == "__main__":
    print(json.dumps(verify(measure()), sort_keys=True))
