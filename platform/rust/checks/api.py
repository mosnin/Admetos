"""Check the Rust preview item inventory and the language boundary table.

Render fresh, matching documentation before running. Rustdoc's HTML is a
review signal, not a complete semantic compatibility proof. The checked
snapshot includes item declarations, inherent public signatures and listed
explicit trait implementations. It omits automatic and blanket implementations.
"""
import argparse
from collections import Counter
import html
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

ROOT = Path(__file__).resolve().parents[1]
PIN = ROOT / "inventory/api-1.27.json"
GUIDE = ROOT.parent / "docs/sdk/rust/interfaces-1.26.md"
HEADINGS = {
    "Application package": "@admetos/sdk",
    "Contracts": "@admetos/contracts",
    "Conformance": "@admetos/conformance",
    "Python": "",
}
CLASSES = {"Native", "Peer", "Existing", "Host"}


def check(ok, message):
    if not ok:
        raise ValueError(message)


def text(value):
    value = re.sub(r"<summary(?: [^>]*)?>.*?</summary>", "", value, flags=re.S)
    clean = html.unescape(re.sub(r"<[^>]+>", "", value))
    clean = re.sub(r"(?m)^\s*// (?:Required|Provided) methods?\s*$", " ", clean)
    clean = " ".join(clean.replace("]pub ", "] pub ").split()).removesuffix(" ⓘ")
    # Rustdoc changed the punctuation around constant values and stopped
    # repeating some integer suffixes. Keep the type AND the value.
    clean = re.sub(r" = _(?:; // (\d[\d_]*u\w+)| /\* (\d[\d_]*u\w+) \*/;)$",
                   lambda m: " = " + (m[1] or m[2]) + ";", clean)
    return re.sub(r"^((?:pub )?const \w+: (u(?:8|16|32|64|128|size)) = \d[\d_]*)\2(;?)$",
                  r"\1\3", clean)


def declarations(file):
    page = file.read_text(encoding="utf-8")
    check(len(page) < 4 * 1024 * 1024, "Unexpected documentation size")
    blocks = re.findall(r'<pre class="rust item-decl">(.*?)</pre>', page, re.S)
    # Rustdoc may also show a type alias expanded as its target. Keep the
    # alias declaration itself and check the target at its declaring path.
    check(len(blocks) == 1 or (
        len(blocks) == 2 and file.name.startswith("type.") and text(blocks[0]).startswith("pub type ")),
        "Unexpected declaration page " + file.name)
    decl = text(blocks[0])
    check(decl.removeprefix("#[non_exhaustive] ").startswith("pub "), "Missing public declaration in " + file.name)
    body = re.split(r'<h2 id="(?:synthetic|blanket)-implementations"', page, maxsplit=1)[0]
    inherent = sorted(v for s in re.findall(r'<h4 class="code-header">(.*?)</h4>', body, re.S)
                      if (v := text(s)).startswith("pub "))
    implementations = sorted(v for s in re.findall(r'<h3 class="code-header">(.*?)</h3>', body, re.S)
                             if (v := text(s)).startswith("impl") and " for " in v)
    return dict(signature=decl, associated=inherent, implementations=implementations)


def crate(directory):
    all_items = (directory / "all.html").read_text(encoding="utf-8")
    items = {}
    groups = re.findall(r'<ul class="all-items">(.*?)</ul>', all_items, re.S)
    check(groups, "Expected rustdoc item lists")
    for block in groups:
        entries = re.findall(r'<li><a href="([a-zA-Z0-9_./]+\.html)">([^<>]+)</a></li>', block)
        check(entries and len(entries) == block.count("<li"), "Review the current rustdoc item format")
        for path, name in entries:
            check(not path.startswith("/") and ".." not in path, "Invalid local documentation link")
            directory_name, _, filename = path.rpartition("/")
            kind, item, _ = filename.split(".")
            expected = ((directory_name + "/") if directory_name else "") + item
            check(name == expected.replace("/", "::") and name not in items, "Unexpected item identifier")
            items[name] = dict(kind=kind, **declarations(directory / path))
    modules = {"": directory}
    for name in items:
        parts = name.split("::")[:-1]
        for i in range(1, len(parts) + 1):
            modules["::".join(parts[:i])] = directory.joinpath(*parts[:i])
    exports = {}
    for name, module in modules.items():
        page = (module / "index.html").read_text(encoding="utf-8")
        links = sorted(text(row) for row in re.findall(r'<dt id="reexport\.[^"]+"><code>(.*?)</code>', page, re.S))
        if links:
            exports[name or "crate"] = links
    return dict(items=items, reexports=exports)


def built_docs(directory):
    # Resolve shared CARGO_TARGET_DIR and workspace-local Cargo configuration
    # the same way as checks/run.sh. No compilation or registry updates.
    metadata = subprocess.check_output(
        ["cargo", "metadata", "--frozen", "--no-deps", "--format-version", "1",
         "--manifest-path", str(directory / "Cargo.toml")], cwd=ROOT, timeout=60)
    return Path(json.loads(metadata)["target_directory"]) / "doc"


def inspect(docs, starter):
    results = {name: crate(folder / name) for name, folder in [
        ("admetos_geometry", docs), ("admetos_sdk", docs), ("admetos_job_desk", starter)]}
    check("pub use admetos_geometry as geometry;" in results["admetos_sdk"]["reexports"].get("crate", []),
          "Review the shared geometry export")
    for key, record in results.items():
        entries = record["items"]
        methods = sum(len(x["associated"]) for x in entries.values())
        check(methods > 0 and all(entries), "Missing item details")
        print(key, len(entries), "items and", methods, "public associated declarations")
    return dict(inventoryVersion=1, release="0.1.0-preview.2", crates=results)


def extension(current):
    """Compare to the original reviewed snapshot, even after updating the current pin."""
    raw = (ROOT / "inventory/api-1.26.json").read_bytes()
    check(sha256(raw).hexdigest() == "e55b12a174bd1c9dd191ab670f570344103937b691f4ba02a93dcf1155fb40f8",
          "Review the previous API baseline")
    original = json.loads(raw)["crates"]
    check(original.keys() == current.keys(), "Review the set of libraries")
    kept = 0
    for package, baseline in original.items():
        now = current[package]
        check(baseline["reexports"] == now["reexports"], "Review reexports for " + package)
        for path, old in baseline["items"].items():
            name = package + "::" + path
            check(path in now["items"], "Missing item " + name)
            new = now["items"][path]
            expected = old["signature"]
            if name == "admetos_sdk::admission::Hold":
                # The original enum was non-exhaustive. Preserve its existing order.
                expected = expected.replace("Unavailable, }", "Unavailable, Record, }")
            check(old["kind"] == new["kind"] and expected == new["signature"],
                  "Review the signature of " + name)
            for category in ("associated", "implementations"):
                check(Counter(old[category]) <= Counter(new[category]), "Removed declaration from " + name)
            kept += 1
    print("Previous declarations retained in", kept, "items.")


def boundaries(platform):
    directory = platform / "docs/sdk/v1"
    api = json.loads((directory / "api.json").read_bytes())
    py = json.loads((directory / "python-api.json").read_bytes())
    check(api["inventoryVersion"] == py["inventoryVersion"] == 1, "Language inventory version changed")
    check(api["packages"].keys() == set(HEADINGS.values()) - {""}, "Unreviewed language package")
    paths = {p for v in api["packages"].values() for p in v["exports"]}
    paths.update(k for k in py if k == py["distribution"].replace("-", "_") or k.startswith("admetos_agent."))
    rows = {}
    prefix = None
    for line in GUIDE.read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            prefix = HEADINGS.get(line[3:])
        if not line.startswith("| `"):
            continue
        _, entry, state, owner, scope, _ = [k.strip() for k in line.split("|")]
        check(entry.endswith("`") and prefix is not None and state in CLASSES and owner and scope,
              "Malformed language boundary")
        name = entry[1:-1]
        path = (prefix + ("/" + name if name != "." else "")) if prefix else name
        check(path not in rows, "Repeated language entry")
        rows[path] = state
    check(paths == rows.keys(), "Review language entry points " + repr(sorted(paths ^ rows.keys())))
    counts = Counter(rows.values())
    print("Verified", len(paths), "language entry points", dict(sorted(counts.items())))
    return rows


if __name__ == "__main__":
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--docs", type=Path, help="Cargo documentation directory for a fresh workspace build")
    cli.add_argument("--built", action="store_true", help="Use the documentation targets from Cargo metadata")
    cli.add_argument("--starter", type=Path, help="Starter docs when using a separate Cargo target")
    cli.add_argument("--candidate", type=Path, help="Save a new comparison file instead of checking the pin")
    cli.add_argument("--platform", type=Path, help="Check the language table against a platform source tree")
    args = cli.parse_args()
    if args.built:
        if args.docs or args.starter:
            cli.error("choose --built or explicit documentation paths")
        args.docs = built_docs(ROOT)
        args.starter = built_docs(ROOT / "starter")
    if (args.starter or args.candidate) and not args.docs:
        cli.error("the starter and candidate options require --docs")
    if not args.docs and not args.platform:
        cli.error("provide a documentation build, a platform or both")
    if args.platform:
        boundaries(args.platform)
    if args.docs:
        revision = inspect(args.docs, args.starter or args.docs)
        content = (json.dumps(revision, sort_keys=True, indent=2, ensure_ascii=True) + "\n").encode("ascii")
        if args.candidate:
            with args.candidate.open("xb") as output:
                output.write(content)
        else:
            check(PIN.read_bytes() == content, "Review the API change against a fresh --candidate")
            extension(revision["crates"])
            print("Rust item inventory matched.")
