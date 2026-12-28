"""Check that the optional runtime lock is the reviewed subset used in CI.

The installer still resolves dependencies and verifies every wheel hash.
"""
from pathlib import Path
import re
import tomllib

root = Path(__file__).resolve().parents[1] / "python"
def require(test, message):
    if not test:
        raise SystemExit(message)

def lock(file, *, hashes):
    result = {}
    for line in (root / file).read_text(encoding="utf-8").replace("\\\n", " ").splitlines():
        if not line.strip() or line.startswith("#"):
            continue
        match = re.fullmatch(
            r"([A-Za-z0-9-]+)(\[crypto\])?==([0-9.]+)(?: ; [a-z_.'<>!= 0-9A-Z]+)?((?: +--hash=sha256:[0-9a-f]{64})*)", line
        )
        require(match, f"Expected an exact pin in {file}")
        name, extra, version, values = match.groups()
        name = name.lower()
        pins = frozenset(values.split())
        require(bool(pins) == hashes and name not in result, f"Invalid lock for {name}")
        result[name] = (version, extra or "", pins)
    return result

manifest = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))
direct = lock("requirements-gateway.in", hashes=False)
expected = {f"{name}{item[1]}>={item[0]}" for name, item in direct.items()}
actual = {req.split(",")[0].lower() for req in manifest["project"]["optional-dependencies"]["gateway"]}
require(expected == actual, "Gateway input and supported minimum versions differ")
ci = lock("requirements-ci.txt", hashes=True)
runtime = lock("requirements-gateway.txt", hashes=True)
require(set(direct) <= runtime.keys() and "cryptography" in runtime, "Missing gateway dependency")
for name, (version, extra, pins) in runtime.items():
    require(name in ci and ci[name][0] == version and ci[name][2] == pins, f"Gateway pin diverged from CI for {name}")
    if name in direct:
        require(direct[name][:2] == (version, extra), f"Gateway extra or version changed for {name}")
print(f"Verified {len(runtime)} pinned gateway requirements against the tested hashes.")
