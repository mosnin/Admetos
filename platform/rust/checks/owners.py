"""Compare recovered native ownership with the actual generated SQLite examples.

Only for the two pinned Field Notes inputs. Run entirely inside new namespaces.
Inject read-only checks into an in-memory copy. Nothing is written to the kit.
"""
from pathlib import Path
import hashlib
import json
import shutil
import subprocess as sp
import sys

PINS = {
    "owners": "329e3d1cd71c6c5f880b17cc55cf558ac80c4560821b466c0f5ae9cd6567616a",
    "ranges": "e4b7e175e3ac24b1a8011045fb1c379af6693841f301af2ef5ec947abf329641",
}

INSPECT = """
import { spawnSync as nativeReader } from "node:child_process";
function inspectStopped(cwd, root, files, points, active, steps, locate) {
  const result = nativeReader("/inspector", [], {
    cwd, encoding: "utf8", input: JSON.stringify({root, files, points}),
    timeout: 90_000, maxBuffer: 64*1024, stdio: ["pipe", "pipe", "pipe"]
  });
  assert.equal(result.status,0,result.stderr);
  assert.equal(result.stderr,"");
  const observed = JSON.parse(result.stdout);
  assert.deepEqual(observed.active,active.map(w=>w.ownerId).sort());
  assert.deepEqual(observed.selected, points.map(point=>locate(point).ownerId));
  assert.equal(observed.steps,steps);
  assert.equal(observed.accepted,points.length);
  assert.equal(observed.held,(files.length-1)*points.length);
  console.log("NATIVE " + JSON.stringify({ steps, owners:files.length, writers:active.length,
    points:points.length, accepted:observed.accepted, held:observed.held,
    homes:new Set(points.map(point=>point.home)).size }));
}
"""

CALLS = {
    "owners": [
        ('  const maintenance = connect(original);',
         '  const samples = work.map(({args})=>address(orgId,args.urn));\n'
         '  inspectStopped(dir,root,[root],samples,[root],0,()=>root);'),
        ('  const files = new Map(index.leaves.map',
         '  inspectStopped(dir,root,[root,...index.leaves],samples,index.leaves,1,p=>index.locate(p));'),
    ],
    "ranges": [
        ('  const maintenance = connect(original);',
         '  inspectStopped(folder,root,[root],[a,b],[root],0,()=>root);'),
        ('  const services = new Map(), stores = [];',
         '  inspectStopped(folder,root,[root,...index.leaves],[a,b],index.leaves,1,p=>index.locate(p));'),
        ('  const final = openWriter(connect(resolve(target)),target);',
         '  inspectStopped(folder,root,[root,...index.leaves,target],[a,b],[target],2,p=>current.locate(p));'),
    ],
}


def run(project, binary):
    node = Path(shutil.which("node")).resolve(strict=True)
    for mode, expected in PINS.items():
        source = (project / (mode + ".mjs")).read_bytes()
        if hashlib.sha256(source).hexdigest() != expected:
            raise ValueError("Use the reviewed generated Field Notes project")
        script = INSPECT + source.decode("utf-8")
        for anchor, body in CALLS[mode]:
            if script.count(anchor) != 1:
                raise ValueError("Unexpected check site")
            script = script.replace(anchor, body + "\n" + anchor)
        result = sp.run([
            "bwrap", "--unshare-all", "--new-session", "--die-with-parent", "--clearenv", "--cap-drop", "ALL",
            "--ro-bind", "/usr", "/usr", "--symlink", "usr/lib", "/lib", "--symlink", "usr/lib64", "/lib64",
            "--symlink", "usr/bin", "/bin", "--proc", "/proc", "--dev", "/dev",
            "--tmpfs", "/tmp", "--tmpfs", "/home", "--dir", "/etc",
            "--ro-bind", "/etc/ld.so.cache", "/etc/ld.so.cache",
            "--ro-bind", node, "/node", "--ro-bind", binary, "/inspector",
            "--ro-bind", project/"node_modules", "/project/node_modules", "--ro-bind", project/"dist", "/project/dist",
            "--setenv", "PATH", "/:/usr/bin:/bin", "--setenv", "HOME", "/home", "--setenv", "TMPDIR", "/tmp",
            "--setenv", "CI", "1", "--setenv", "LC_ALL", "C.UTF-8", "--setenv", "DO_NOT_TRACK", "1",
            "--chdir", "/project", "/node", "--input-type=module", "-",
        ], input=script, text=True, stdout=sp.PIPE, timeout=480, check=True)
        reports = [json.loads(s[7:]) for s in result.stdout.splitlines() if s.startswith("NATIVE ")]
        if len(reports) != len(CALLS[mode]):
            raise ValueError("Incomplete run")
        if mode == "ranges" and any(r["homes"] != 1 for r in reports):
            raise ValueError("Expected a coordinate collision")
        print(json.dumps({"suite": mode, "points": reports}, separators=(",", ":")), flush=True)


if __name__ == "__main__":
    if len(sys.argv) != 3:
        raise SystemExit("Usage: python3 -IBS checks/owners.py <field-notes> <inspect-owners>")
    run(*(Path(arg).resolve(strict=True) for arg in sys.argv[1:]))
