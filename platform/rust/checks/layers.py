"""Compile real SDK modules with only the declared dependency closure.

Use a clean, trusted Cargo and rustc with a populated frozen cache. Run at
the workspace root on the host target, without wrappers or overrides.
"""
import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import tomllib

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "sdk/src"
PLAN = ROOT / "inventory/layers-1.27.json"
IDENTIFIER = re.compile(r"[a-z][a-z_0-9]*")


def check(condition, message):
    if not condition:
        raise ValueError(message)


def units(plan):
    check(plan.keys() == {"schema", "architecture", "groups", "isolated"}
          and plan["schema"] == 1 and plan["architecture"] == "1.27", "Unknown layer plan")
    declarations = (SOURCE / "lib.rs").read_text().splitlines()
    modules = {m[1] for line in declarations if (m := re.fullmatch(r"pub mod (\w+);", line))}
    specific = {line for line in declarations if line and not line.startswith(("//", "#!["))}
    check(modules and specific == {"pub mod " + name + ";" for name in modules} |
          {"pub use admetos_geometry as geometry;"}, "Review the crate root")
    manifest = tomllib.loads((ROOT / "sdk/Cargo.toml").read_text())
    direct = {k.replace("-", "_") for k in manifest["dependencies"]}
    covered, libraries, closures = set(), set(), {}
    for part in ("groups", "isolated"):
        for node in plan[part]:
            check(node.keys() == {"id", "modules", "requires", "crates", "role", "exercise"},
                  "Review the fields of each layer")
            name = node["id"]
            check(IDENTIFIER.fullmatch(name) and name not in closures, "Duplicate or invalid layer")
            for key in ("modules", "requires", "crates"):
                a = node[key]
                check(isinstance(a, list) and len(set(a)) == len(a), "Duplicate layer entry")
            mods, crates = set(node["modules"]), set(node["crates"])
            check(mods and crates <= direct, "Unknown dependency")
            if part == "groups":
                check(mods <= modules and not mods & covered, "Unrecognized or repeated module")
                covered.update(mods)
                libraries.update(crates)
            else:
                for entry in mods:
                    parent, _, child = entry.partition("/")
                    check(parent in modules and IDENTIFIER.fullmatch(child), "Invalid isolated module")
                    check((SOURCE / (entry + ".rs")).is_file(), "Missing isolated module")
            proof = Path(node["exercise"])
            check(proof.parts[0] == "sdk" and ".." not in proof.parts and
                  (ROOT / proof).is_file() and node["role"].strip(), "Missing example or test")
            for dep in node["requires"]:
                check(dep in closures, "Undeclared, circular or out-of-order prerequisite for " + name)
                subset, external = closures[dep]
                mods.update(subset)
                crates.update(external)
            closures[name] = (mods, crates)
    check(covered == modules and libraries == direct, "Missing module or direct dependency")
    check(closures.get("ledger") == ({"admission/ledger", "admission/policy"}, {"admetos_geometry"}),
          "Ledger must stand alone with geometry")
    check(closures.get("owner", (set(),))[0] == {"wire", "scope", "auth", "installation", "access", "status/owner"},
          "Only current authority and wire primitives may accompany the owner")
    return closures


def table(plan):
    lines = ["<!-- layers:begin -->",
             "| Boundary | Modules | Requires | Responsibility and test |",
             "|---|---|---|---|"]
    for part in ("groups", "isolated"):
        for entry in plan[part]:
            links = []
            for name in entry["modules"]:
                src = name + ("/mod.rs" if (SOURCE / name / "mod.rs").exists() else ".rs")
                links.append("[`" + name.replace("/", "::") + "`](../../../rust/sdk/src/" + src + ")")
            needs = ", ".join(entry["requires"]) or "None"
            role = "[" + entry["role"] + "](../../../rust/" + entry["exercise"] + ")"
            lines.append("| " + " | ".join((entry["id"], ", ".join(links), needs, role)) + " |")
    return "\n".join(lines + ["<!-- layers:end -->"])


def binaries():
    # Use Cargo's actual outputs. The crate directories differ between
    # supported compilers. Never pick a library by globbing a target tree.
    out = subprocess.check_output(["cargo", "build", "--frozen", "-p", "admetos-sdk",
                                   "--lib", "--message-format", "json-render-diagnostics"], cwd=ROOT)
    compiled, folders = {}, set()
    for message in map(json.loads, out.splitlines()):
        if message.get("reason") != "compiler-artifact":
            continue
        name = message["target"]["name"]
        for raw in message["filenames"]:
            path = Path(raw)
            if path.suffix in (".rlib", ".so", ".dylib", ".dll"):
                folders.add(path.parent)
            if path.suffix == ".rlib":
                compiled.setdefault(name, set()).add(path)
    return compiled, folders


def compile_view(directory, name, view, libraries, version, added=None):
    mods, crates = view
    compiled, folders = libraries
    work = directory / name
    work.mkdir()
    declarations = ["#![forbid(unsafe_code)]"]
    if "admetos_geometry" in crates:
        declarations.append("pub use admetos_geometry as geometry;")
    nested = {}
    for key in sorted(mods):
        parent, _, leaf = key.partition("/")
        if leaf:
            nested.setdefault(parent, []).append(leaf)
            files = [SOURCE / (key + ".rs")]
        else:
            declarations.append("pub mod " + key + ";")
            root = SOURCE / (key + ".rs")
            files = ([root] if root.exists() else []) + sorted((SOURCE / key).rglob("*.rs"))
            if key == "status":
                files.append(SOURCE / "status/reserved-apps.v1.json")
        for source in files:
            target = work / source.relative_to(SOURCE)
            target.parent.mkdir(exist_ok=True, parents=True)
            text = source.read_text()
            if added and source.relative_to(SOURCE).as_posix() == added[0]:
                text += "\n" + added[1] + "\n"
            target.write_text(text)
    for parent, leaves in nested.items():
        check(parent not in mods, "Isolated module accidentally sees its full parent")
        declarations.append("pub mod " + parent + " {")
        declarations.extend("pub mod " + leaf + ";" for leaf in leaves)
        if parent == "admission":
            declarations.append("pub use policy::*;")
        declarations.append("}")
    (work / "lib.rs").write_text("\n".join(declarations) + "\n")
    flags = ["rustc", "--crate-name", "review_" + name, "--edition", "2024",
             "--emit=metadata", "--crate-type=lib", "--error-format=json", "-Adead_code"]
    for crate in sorted(crates):
        paths = compiled.get(crate, set())
        check(len(paths) == 1, "Need a single Cargo output for " + crate)
        flags += ["--extern", crate + "=" + str(next(iter(paths)))]
    for folder in sorted(folders):
        flags += ["-L", "dependency=" + str(folder)]
    result = subprocess.run([*flags, "lib.rs"], env={**os.environ, "CARGO_PKG_VERSION": version},
                            cwd=work, capture_output=True, text=True)
    if result.returncode:
        errors = [json.loads(line) for line in result.stderr.splitlines() if line.startswith("{")]
        if added and name.endswith("_blocked") and any(
                (e.get("code") or {}).get("code") == "E0432" and
                added[2] in e["message"] for e in errors):
            print("Refused", name)
            return
        raise ValueError(name + " failed\n" + "".join(e.get("rendered", "") for e in errors)[:3000]
                         + (result.stderr[:1000] if not errors else ""))
    check(not name.endswith("_blocked"), "Isolation did not stop " + name)
    print("Compiled", name, "with", len(mods), "module roots")


def run(closures, negative):
    manifest = tomllib.loads((ROOT / "Cargo.toml").read_text())["workspace"]["package"]
    check(manifest["edition"] == "2024", "Review edition")
    libraries = binaries()
    with tempfile.TemporaryDirectory(prefix="admetos-layers-") as temp:
        def build(name, closure, added=None):
            compile_view(Path(temp), name, closure, libraries, manifest["version"], added)
        for name, closure in closures.items():
            build(name, closure)
        if negative:
            # These imports are valid in the real crate. Only isolation
            # should cause them to fail. Never modify the checkout.
            for label, extra in (
                ("owner", ("status/owner.rs", "pub use crate::mcp::Profile as BoundaryProbe;", "crate::mcp")),
                ("ledger", ("admission/ledger.rs", "pub use crate::auth::Principal as BoundaryProbe;", "crate::auth")),
            ):
                build(label + "_control", closures["application"], extra)
                build(label + "_blocked", closures[label], extra)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--table", action="store_true", help="Print the table without compiling")
    parser.add_argument("--guide", type=Path, help="Check the embedded table without compiling")
    parser.add_argument("--self-test", action="store_true", help="Also test two prohibited imports")
    args = parser.parse_args()
    plan = json.loads(PLAN.read_bytes())
    closures = units(plan)
    if args.table:
        print(table(plan))
    if args.guide:
        text = args.guide.read_text()
        check(text.count("<!-- layers:begin -->") == text.count("<!-- layers:end -->") == 1 and
              table(plan) in text, "Architecture guide differs from the reviewed plan")
    if args.self_test or not (args.table or args.guide):
        run(closures, args.self_test)


if __name__ == "__main__":
    main()
