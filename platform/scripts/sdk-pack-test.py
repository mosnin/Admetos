"""Local consistency controls for sdk-pack.py. No registry or install required."""
import io
from pathlib import Path
import runpy
import subprocess
import tarfile
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[1]
verify = runpy.run_path(str(ROOT / "scripts/sdk-pack.py"))["verify"]


class Packaging(unittest.TestCase):
    def test_workspace_order(self):
        # Exercise every possible resolution order. Conditional export order
        # changes Node resolution and must stay untouched.
        subprocess.run(["node", "--input-type=commonjs", "-e", """
          const {hooks} = require("./scripts/sdk-dependency-order.cjs");
          const assert = require("node:assert/strict");
          function* orders(rest) {
            if (!rest.length) yield [];
            for (const head of rest)
              for (const tail of orders(rest.filter(t => t !== head))) yield [head, ...tail];
          }
          const deps = {jose: "^6", zod: "^4", "@admetos/contracts": "1.0.0", "@admetos/sdk": "1.0.0"};
          const exportsMap = {".": {types: "./a.d.ts", default: "./a.js"}};
          let checked = 0;
          for (const keys of orders(Object.keys(deps))) {
            const dependencies = Object.freeze(Object.fromEntries(keys.map(k => [k, deps[k]])));
            const candidate = hooks.beforePacking(Object.freeze({exports: exportsMap, dependencies}));
            assert.equal(JSON.stringify(candidate), JSON.stringify({exports: exportsMap, dependencies: deps}));
            checked++;
          }
          assert.equal(checked, 24);
        """], cwd=ROOT, check=True)

    def test_release_members(self):
        normal = ("package/dist/test.js", b"export {};", 0o644, tarfile.REGTYPE)
        entry = ("package/dist/main.js", b"export {};", 0o755, tarfile.REGTYPE)
        expected = {name[8:]: (body, mode) for name, body, mode, _ in (normal, entry)}
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "local.tgz"

            def publish(*members):
                with tarfile.open(path, "w:gz") as archive:
                    for name, body, mode, kind in members:
                        info = tarfile.TarInfo(name)
                        info.mode, info.type, info.size = mode, kind, len(body)
                        archive.addfile(info, io.BytesIO(body))
                return verify(path, expected)

            self.assertEqual(len(publish(normal, entry)), 64)
            name, body, mode, kind = normal
            for case in [
                [normal], [entry, normal, normal],
                [normal, entry, ("package/temp.txt", body, mode, kind)],
                [entry, ("dist/test.js", body, mode, kind)],
                [entry, (name, body[:-1], mode, kind)],
                [entry, (name, body[:-1] + b"\n", mode, kind)],
                [entry, (name, body, 0o755, kind)],
                [entry, (name, b"", mode, tarfile.SYMTYPE)],
                [entry, (name, b"", mode, tarfile.LNKTYPE)],
            ]:
                with self.subTest(case=case), self.assertRaises(ValueError):
                    publish(*case)
            link = Path(folder) / "link.tgz"
            link.symlink_to(path)
            with self.assertRaises(ValueError):
                verify(link, expected)


if __name__ == "__main__":
    unittest.main()
