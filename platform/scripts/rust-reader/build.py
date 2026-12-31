"""Create an offline backend handbook from verified release inputs. No Cargo or network access."""
from argparse import ArgumentParser
from base64 import b64encode
from collections import Counter
from hashlib import sha256
from html import escape as esc
import json
from pathlib import Path
import re
import sys
from urllib.parse import unquote, urlsplit

from bs4 import BeautifulSoup
from markdown_it import MarkdownIt
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name

HERE = Path(__file__).resolve().parent
DEFAULT = HERE.parents[1]
sys.path.insert(0, str(HERE))
from edition import ARCHITECTURE, DOCUMENTS, RELEASE, RUST_DIGEST, fixed, native, reference, require

BOOK = [
    ("Start", [
        ("welcome", "Admetos for Rust", None),
        ("first-read", "Build your first read", "docs/sdk/rust/first-read-1.27.md"),
        ("native", "Run the examples", "rust/README.md"),
        ("starter", "Job Desk starter", "rust/starter/README.md"),
    ]),
    ("Design", [
        ("architecture", "One protected read", "docs/sdk/rust/architecture-1.27.md"),
        ("reads", "Explore read outcomes", None),
        ("placement", "Placement explorer", None),
        ("capacity", "Capacity and contention", "docs/sdk/rust/capacity-1.27.md"),
        ("decision", "Decision 0082", "docs/adr/0082-assigned-reads.md"),
    ]),
    ("Operate", [
        ("migration", "Upgrade and roll back", "docs/sdk/rust/migration-1.27.md"),
        ("operations", "Trust and recovery", "docs/sdk/rust/operations-1.26.md"),
        ("offline", "Offline builds", "docs/sdk/rust/offline-1.27.md"),
        ("evidence", "Compatibility results", "docs/sdk/rust/verification-1.27.md"),
        ("verify", "Repeat the checks", "rust/checks/README.md"),
    ]),
    ("Reference", [
        ("languages", "Language boundaries", "docs/sdk/rust/interfaces-1.26.md"),
        ("api", "Rust API", None),
        ("files", "Source files", None),
        ("history", "Version history", "docs/sdk/rust/README.md"),
    ]),
    ("Architecture 1.26", [
        ("baseline", "Request and recovery", "docs/sdk/rust/architecture-1.26.md"),
        ("adopt", "Adoption evidence", "docs/sdk/rust/adoption-1.26.md"),
        ("original", "Decision 0081", "docs/adr/0081-native-application-sdk.md"),
    ]),
]
PAGES = [(key, title, path, group) for group, items in BOOK for key, title, path in items]
PUBLISHED = {path: key for key, _, path, _ in PAGES if path}
SUPPORT = [
    "docs/adr/0079-application-sdk.md", "docs/adr/0080-gateway-approval-continuity.md",
    *DOCUMENTS,
    "scripts/sdk-rust/check_mirror.py", "scripts/sdk-rust/test_mirror.py", "scripts/sdk-rust/offline.toml",
    "scripts/sdk-rust/compare_queue.mjs", "scripts/sdk-rust/tutorial.py", "scripts/sdk-rust/review.sh",
    "docs/sdk/rust/first-read-1.26.md", "docs/sdk/rust/offline-1.26.md",
]
ASSETS = {
    "brand-mark-96.png": "816eb52a97fc4f29802ba0c2a5114d113b159db1ff2fff9be3356344f27f2cc1",
    "assets/fonts/inter-latin-opsz.woff2": "2c295d99e26dcf357d4d01bcf270fd6924b600c9a13dd8c363ef114f4c6976fa",
    "assets/fonts/Inter-LICENSE.txt": "3b0a5fca3d17942cde889069889dedbbbd075e9b599968c82a95f4d944e9b345",
}


def text(name):
    return (HERE / name).read_text(encoding="utf-8")


def encode(data):
    return b64encode(data).decode("ascii")


def digest(data):
    return sha256(data).hexdigest()


def inputs(platform, assets):
    resources = {key: fixed(assets, key) for key in ASSETS}
    require({k: digest(v) for k, v in resources.items()} == ASSETS, "Unexpected assets")
    files = native(platform)
    for k in sorted(set(PUBLISHED).union(SUPPORT).difference(files)):
        files[k] = fixed(platform, k)
    files["licenses/Inter-LICENSE.txt"] = resources["assets/fonts/Inter-LICENSE.txt"]
    return {k: v.decode("utf-8") for k, v in sorted(files.items())}, resources, reference(files)


def inventory(files):
    baseline = json.loads(files["rust/inventory/api-1.26.json"])
    catalog = json.loads(files["rust/inventory/api-1.27.json"])
    require(baseline["release"] == "0.1.0-preview.1", "Review the previous inventory")
    require(catalog["release"] == RELEASE, "API release changed")
    owners = dict(admetos_geometry="geometry", admetos_job_desk="starter", admetos_sdk="sdk")
    items = []
    for crate, section in catalog["crates"].items():
        directory = "rust/" + owners[crate] + "/src/"
        for path, item in section["items"].items():
            module, *parts = path.split("::")
            token = parts[-1] if parts else module
            found = []
            expr = re.compile(r"^[ \t]*pub (?:const |async )?(?:struct|enum|type|const|fn|trait) "
                              + re.escape(token) + r"\b", re.M)
            for key, source in files.items():
                if not key.startswith(directory) or not key.endswith(".rs"):
                    continue
                if parts and re.split(r"[/\.]", key[len(directory):])[0] != module:
                    continue
                for match in expr.finditer(source):
                    head = source[:match.start()].splitlines()
                    lead = []
                    for line in reversed(head):
                        line = line.strip()
                        if line.startswith("#["):
                            continue
                        if not line.startswith("///"):
                            break
                        lead.insert(0, line[3:].lstrip())
                    found.append((key, len(head) + 1, "\n".join(lead)))
            require(len(found) == 1, "Review the source map for " + path)
            source, line, description = found[0]
            old = baseline["crates"][crate]["items"].get(path)
            change = "new" if old is None else "same" if old == item else "extended"
            items.append(dict(crate=crate, path=path, file=source, line=line, notes=description,
                              change=change, previous=old if change == "extended" else None, **item))
    require(len(items) == 165 and sum(a["change"] == "new" for a in items) == 4
            and sum(a["change"] == "extended" for a in items) == 5, "Review API changes")
    return sorted(items, key=lambda a: (a["crate"] != "admetos_sdk", a["crate"], a["path"]))


def syntax(code, lang, *args):
    if not lang:
        return ""
    return highlight(code, get_lexer_by_name(lang), HtmlFormatter(nowrap=True, classprefix="token-"))


def slug(value):
    return re.sub(r"\s+", "-", re.sub(r"[^\w -]", "", value.casefold()).strip())


def mark_map(soup, key, files):
    """Index the checked tables once. They remain readable in print and without JavaScript."""
    if key == "architecture":
        table = soup.find(id="architecture--dependency-direction").find_next_sibling("table")
        plan = json.loads(files["rust/inventory/layers-1.27.json"])
        parts = plan["groups"] + plan["isolated"]
        require(len(parts) == 13, "Review the layer plan")
        for tr, scope in zip(table.select("tbody tr"), parts, strict=True):
            name, modules, needed, role = tr.select("td")
            require(name.get_text() == scope["id"] and role.get_text() == scope["role"]
                    and role.a["href"] == "#files/rust/" + scope["exercise"]
                    and needed.get_text() == (", ".join(scope["requires"]) or "None")
                    and [a.get_text() for a in modules.select("a")] ==
                    [p.replace("/", "::") for p in scope["modules"]], "Layer table differs from the build plan")
            tr["data-layer"] = scope["id"]
        table.insert_before(soup.new_tag("div", id="layers", attrs={"class": "interactive inspector", "tabindex": "-1"}))

    if key == "languages":
        packages = json.loads(files["docs/sdk/v1/api.json"])["packages"]
        paths = {name for pkg in packages.values() for name in pkg["exports"]}
        paths.update(k for k in json.loads(files["docs/sdk/v1/python-api.json"]) if k.startswith("admetos_agent"))
        intro, *tables = soup.select("table")
        seen = {}
        for table, package in zip(tables, ("@admetos/sdk", "@admetos/contracts", "@admetos/conformance", ""), strict=True):
            for tr in table.select("tbody tr"):
                name, status, _, _ = tr.select("td")
                part = name.get_text()
                path = (package if part == "." else package + "/" + part) if package else part
                require(path not in seen, "Repeated language mapping")
                tr["data-import"] = path
                seen[path] = status.get_text()
        require(set(seen) == paths and Counter(seen.values()) ==
                dict(Native=19, Peer=8, Host=11, Existing=21), "Language entries differ from the current inventories")
        intro.insert_after(soup.new_tag("div", id="imports", attrs={"class": "interactive inspector", "tabindex": "-1"}))


def chapter(files, key, path):
    parser = MarkdownIt("commonmark", {"html": False, "highlight": syntax}).enable("table")
    body = re.sub(r"^<!-- layers:(begin|end) -->\n", "", files[path], flags=re.M)
    soup = BeautifulSoup(parser.render(body), "html.parser")
    require(len(soup.select("h1")) == 1, "Check heading in " + path)
    for link in soup.select("a[href]"):
        href = urlsplit(link["href"])
        require(not (href.scheme or href.query or href.netloc), "Expected local link")
        parts = list(Path(path).parent.parts)
        if href.path:
            for bit in unquote(href.path).split("/"):
                if bit == "..":
                    parts.pop()
                elif bit != ".":
                    parts.append(bit)
            dest = "/".join(parts)
        else:
            dest = path
        require(dest in files, "Missing file " + dest)
        if dest in PUBLISHED:
            link["href"] = "#" + PUBLISHED[dest] + ("--" + unquote(href.fragment) if href.fragment else "")
        else:
            require(not href.fragment, "Unsupported file anchor")
            link["href"] = "#files/" + dest
            link["class"] = "file-link"
    headings = []
    for heading in soup.select("h2,h3,h4"):
        heading["id"] = key + "--" + slug(heading.get_text())
        if heading.name == "h2":
            headings.append((heading["id"], heading.get_text()))
    if key == "architecture":
        flow = soup.find(id="architecture--system-context").find_next_sibling("ol")
        require(flow and len(flow.find_all("li", recursive=False)) == 4
                and len(flow.select("ul > li")) == 2, "Review the protected read flow")
        flow["class"] = "request-map"
    mark_map(soup, key, files)
    for cell in soup.select("[style]"):
        require(cell.name in ("td", "th") and cell["style"] == "text-align:right", "Unexpected inline style")
        del cell["style"]
        cell["class"] = "amount"
    for table in soup.find_all("table"):
        for th in table.select("thead th"):
            th["scope"] = "col"
        table.wrap(soup.new_tag("div", attrs={"class": "table-wrap", "tabindex": "0"}))
    return str(soup), headings


def navigation():
    rows = []
    for group, entries in BOOK:
        links = "".join(f'<a href="#{k}">{esc(t)}</a>' for k, t, _ in entries)
        rows.append(f'<div class="nav-group"><h2>{group}</h2>{links}</div>')
    return "".join(rows)


def read_table(files):
    rows = [json.loads(line) for line in files["rust/inventory/reads-1.27.jsonl"].splitlines()]
    require(len(rows) == 336, "Review the status read example")
    fields = ("actor", "transport", "condition", "load", "limit", "present")
    require(len({tuple(row[name] for name in fields) for row in rows}) == len(rows),
            "Duplicate status read")
    for native, peer in zip(rows[::2], rows[1::2], strict=True):
        require(native["transport"] == "rust" and dict(native, transport="mcp") == peer,
                "Entry points disagree")
    counts = {"returned": 20, "absent": 20, "refused": 160, "uncertain": 88, "capacity": 48}
    html = ['<div class="table-wrap" tabindex="0"><table><thead><tr>']
    for field in ("Outcome", "Calls", "Opened", "Lookups", "Finished", "Discarded"):
        html.append(f'<th scope="col">{field}</th>')
    html.append("</tr></thead><tbody>")
    for name, count in counts.items():
        group = [row for row in rows if row["decision"] == name]
        require(len(group) == count, "Review the decision count for " + name)
        html.append(f'<tr><th scope="row">{name.capitalize()}</th><td class="amount">{count}</td>')
        for key in ("opened", "loaded", "finished", "discarded"):
            value = sum(row[key] for row in group)
            html.append(f'<td class="amount">{value}</td>')
        html.append("</tr>")
    return "".join(html) + "</tbody></table></div>"


def articles(files, label):
    sections = []
    for number, (key, title, path, group) in enumerate(PAGES):
        if path:
            markup, headings = chapter(files, key, path)
        else:
            markup, headings = text(key + ".html"), []
        if key == "reads":
            require(markup.count("@@DECISIONS@@") == 1, "Missing decision table")
            markup = markup.replace("@@DECISIONS@@", read_table(files))
        if key == "welcome":
            require(markup.count("@@REFERENCE@@") == 1, "Missing reference label")
            markup = markup.replace("@@CONTENTS@@", navigation()).replace("@@REFERENCE@@", esc(label))
        side = ""
        if headings:
            subtitle = "".join(f'<a href="#{esc(i)}">{esc(s)}</a>' for i, s in headings)
            side = f'<nav aria-label="In this chapter" class="within"><p>In this chapter</p>{subtitle}</nav>'
        before = ""
        if number:
            left = PAGES[number-1]
            before = f'<a class="prev" href="#{left[0]}">← {esc(left[1])}</a>'
        after = ""
        if number+1 < len(PAGES):
            right = PAGES[number+1]
            after = f'<a class="next" href="#{right[0]}">{esc(right[1])} →</a>'
        detail = f'<p class="kicker">{esc(group)} <span> / </span> {esc(title)}</p>' if number else ""
        foot = f'<nav class="pager" aria-label="Adjacent chapters">{before}{after}</nav>'
        sections.append(f'<article data-title="{esc(title)}" id="{key}" tabindex="-1">'
                        f'<div class="page"><div class="content">{detail}{markup}</div>{foot}</div>{side}</article>')
    return "".join(sections)


def prepare(platform, assets):
    files, resources, (line, version) = inputs(platform, assets)
    label = f"{line.capitalize()} SDK {version}"
    data = dict(api=inventory(files), files=files, release=RELEASE, native=RUST_DIGEST,
                reference=dict(line=line, typescript=version),
                hashes={k: digest(v.encode("utf-8")) for k, v in files.items()})
    articles_html = articles(files, label)
    markup = BeautifulSoup(articles_html, "html.parser")
    require(not markup.select("[style],script,link,style,iframe,img,video"), "Unexpected chapter content")
    ids = [e["id"] for e in markup.select("[id]")]
    require(len(ids) == len(set(ids)), "Duplicate id")
    for item in markup.select("a[href]"):
        href = item["href"]
        require(href.startswith("#"), "Unexpected destination")
        if href.startswith("#files/"):
            require(href[7:] in files, "Missing file " + href)
        elif href.startswith(("#layers/", "#imports/")):
            section, value = href[1:].split("/", 1)
            require(value in {tr["data-" + section[:-1]] for tr in markup.select(f"tr[data-{section[:-1]}]")},
                    "Missing map entry " + href)
        elif href.startswith("#reads/"):
            require(href[7:].isdecimal() and 1 <= int(href[7:]) <= 336, "Unknown case " + href)
        elif href.startswith("#api/"):
            require(href[5:] in {v["crate"] + "::" + v["path"] for v in data["api"]}, "Missing item " + href)
        else:
            require(href[1:] in ids, "Missing link " + href)
    # JSON payload remains inert. Only the trusted script is covered by script-src.
    raw = json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    raw = raw.replace("<", "\\u003c").replace(">", "\\u003e").replace("&", "\\u0026")
    code = "(() => {\n" + text("boundaries.js") + "\n" + text("reader.js") + "\n})();"
    style = text("reader.css").replace("@@FONT@@", encode(resources["assets/fonts/inter-latin-opsz.woff2"]))
    require(re.fullmatch(r"[A-Za-z0-9. -]+", label), "Invalid edition name")
    style = style.replace("@@REFERENCE@@", label)
    require("</script" not in code.lower() and "</style" not in style.lower(), "Unexpected template content")
    parts = dict(REFERENCE=esc(label), SIDEBAR=navigation(), PAGES=articles_html, STYLE=style, SCRIPT=code, DATA=raw,
                 LOGO=encode(resources["brand-mark-96.png"]), RELEASE=RELEASE, REV=ARCHITECTURE,
                 SCRIPT_HASH=encode(sha256(code.encode()).digest()), STYLE_HASH=encode(sha256(style.encode()).digest()))
    template = text("reader.html")
    regex = re.compile(r"@@([A-Z_]+)@@")
    require(set(regex.findall(template)) == set(parts), "Unexpected substitutions")
    return regex.sub(lambda m: parts[m[1]], template).encode("utf-8"), len(files), len(markup.select("a[href]"))


def main():
    parser = ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("output", type=Path)
    parser.add_argument("--platform", type=Path, default=DEFAULT)
    parser.add_argument("--assets", type=Path)
    args = parser.parse_args()
    platform = args.platform.resolve(strict=True)
    assets = (args.assets or platform / "apps/accounts/public").resolve(strict=True)
    data, entries, links = prepare(platform, assets)
    with args.output.open("xb") as stream:
        stream.write(data)
    print(f"{len(PAGES)} chapters, {entries} sources, 165 items, {links} links")
    print(digest(data), len(data))


if __name__ == "__main__":
    main()
