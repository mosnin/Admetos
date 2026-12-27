"""Exercise the release verifier against copies of a locally built Python package."""

import argparse
import runpy
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
verify = runpy.run_path(str(ROOT / "python" / "check.py"))["verify_wheel"]


class WheelCheck(unittest.TestCase):
    source: Path

    @classmethod
    def setUpClass(cls):
        verify(cls.source)
        with ZipFile(cls.source) as wheel:
            cls.files = {name: wheel.read(name) for name in wheel.namelist()}

    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name) / self.source.name

    def reject(self, suffix, change, error, *, stamp=False):
        (target,) = [name for name in self.files if name.endswith("/" + suffix)]
        with ZipFile(self.path, "w") as archive:
            for name, content in self.files.items():
                if name == target:
                    changed = change(content)
                    if changed is None:
                        continue
                    if not stamp:
                        self.assertNotEqual(changed, content)
                    content = changed
                year = 2017 if stamp and name == target else 2016
                archive.writestr(ZipInfo(name, (year, 1, 1, 0, 0, 0)), content)
        with self.assertRaisesRegex(ValueError, error):
            verify(self.path)

    def test_source(self):
        self.reject("identity.py", lambda data: data + b"\n", "differs from source")
        self.reject("py.typed", lambda _: None, "wheel entries")
        self.reject("LICENSE", lambda _: b"", "differs from source")
        self.reject("catalog.py", lambda data: data, "timestamp", stamp=True)

    def test_compatibility(self):
        self.reject("WHEEL", lambda s: s.replace(b"py3-none-any", b"py2-none-any"), "platform")
        self.reject("METADATA", lambda s: s.replace(b"Name: ", b"Name: other-"), "metadata")
        self.reject("METADATA", lambda s: s.replace(b"Requires-Dist:", b"Other:"), "dependency")
        self.reject("METADATA", lambda s: s.replace(b"Project-URL:", b"Other:"), "reference")
        self.reject("METADATA", lambda s: s + b"\n", "description")

    def test_record(self):
        self.reject("RECORD", lambda s: s.replace(b"sha256=", b"sha512=", 1), "does not match")
        self.reject("RECORD", lambda s: s.replace(b"RECORD,,", b"RECORD,,0"), "self entry")
        self.reject("RECORD", lambda s: s.partition(b"\n")[2], "Incomplete")
        self.reject("RECORD", lambda s: s + s, "duplicate RECORD")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("wheel", type=Path)
    WheelCheck.source = parser.parse_args().wheel
    unittest.main(argv=[__file__])
