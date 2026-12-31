"""Assemble one offline guide from the checked SDK, its installed packages and versioned evidence."""
import argparse
from base64 import b64encode
from hashlib import sha256
from html import escape
import json
from pathlib import Path
import re
import subprocess
from urllib.parse import quote

from bs4 import BeautifulSoup
from markdown_it import MarkdownIt
from pygments import highlight
from pygments.formatters import HtmlFormatter
from pygments.lexers import get_lexer_by_name

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]
DOCS = ROOT / "docs/sdk/v1"
ASSETS = ROOT / "apps/accounts/public"
ADR = ROOT / "docs/adr/0079-application-sdk.md"
GROUPS = [
    ("Guide", [
        ("overview", "Overview", "README.md"), ("first-read", "Start with one read", "first-read.md"),
        ("assurance", "Security and migration", "assurance.md"),
        ("adoption", "Review an existing server", "adoption.md"),
        ("project", "Create a project", "project.md"),
        ("quickstart", "Build an application", "quickstart.md"),
        ("web", "Sign in on the web", "web.md"),
        ("local", "Try a local agent", "local.md"), ("revisions", "MCP revisions", "mcp.md"),
        ("python", "Call from Python", "python.md"),
        ("discovery", "Discover workspace tools", "discovery.md"),
        ("residents", "Let an agent read one record", "residents.md"),
        ("shared", "Share a record", "shared.md"),
        ("attachments", "Attach a file", "attachments.md"),
        ("meter", "Check a charge", "meter.md"),
        ("portability", "Move product records", "portability.md"),
        ("approvals", "Continue a held change", "approvals.md"),
        ("registration", "Set up a webhook", "registration.md"),
        ("webhooks", "Select webhook subscribers", "webhooks.md"),
        ("consumers", "Run a pull worker", "consumers.md"),
        ("kit", "Developer kit", "kit.md"), ("protocol", "Application protocol", "protocol.md"),
    ]),
    ("Scale and operate", [
        ("geometry", "Geometry and capacity", "geometry.md"), ("lab", "Placement lab", None),
        ("directory", "Place membership checks", "directory.md"),
        ("reads", "Read one busy job", "reads.md"),
        ("demand", "Size a batch of requests", "demand.md"),
        ("gate-pair", "Place work during a rollout", "gate-pair.md"),
        ("history", "Capacity over time", "history.md"), ("fleet", "Fleet budgets", "fleet.md"),
        ("ranges", "Split a busy home", "ranges.md"), ("owners", "Physical owners", "owners.md"),
        ("transfer", "Move a writer", "transfer.md"),
        ("contraction", "Return to fewer writers", "contraction.md"),
        ("metrics", "Measure a running app", "metrics.md"),
        ("operations", "Pilot and operations", "operations.md"),
    ]),
    ("Reference", [
        ("api", "API reference", None), ("data", "Schemas and evidence", None),
    ]),
    ("Decisions", [
        ("research", "Research", "research.md"), ("decision", "ADR 0079", "../../adr/" + ADR.name),
        ("gateway-decision", "ADR 0080", "../../adr/0080-gateway-approval-continuity.md"),
        ("experiments", "Test protocols", "experiments.md"), ("verification", "Verification", "verification.md"),
        ("range-checks", "Replay placement decisions", "range-checks.md"),
        ("transfer-checks", "Verify a writer transfer", "transfer-checks.md"),
        ("graph-checks", "Verify Graph reads", "graph-checks.md"),
        ("pull-checks", "Verify pull delivery", "pull-checks.md"),
        ("versions", "Version history", "versions.md"),
    ]),
]
PAGES = [(key, title, file, group) for group, items in GROUPS for key, title, file in items]
PAGE_IDS = {(DOCS / path).resolve(): key for key, _, path, _ in PAGES if path}
MARKDOWN = MarkdownIt("commonmark", {"html": False, "linkify": False}).enable("table")
CODE_LABELS = {"sh": "Shell", "ts": "TypeScript", "typescript": "TypeScript", "python": "Python", "json": "JSON", "sql": "SQL", "text": "Text"}


def read(path):
    return path.read_text(encoding="utf-8")


def encoded(content):
    return b64encode(content).decode("ascii")


def html(content):
    return BeautifulSoup(content, "html.parser")


def heading_slug(heading):
    return re.sub("[^a-z0-9]+", "-", heading.get_text().lower()).strip("-")


def checked_link(href, source, assets):
    if href.startswith("https://"):
        return href
    local, marker, fragment = href.partition("#")
    path = (source.parent / local).resolve() if local else source.resolve()
    if marker:
        if path in PAGE_IDS and fragment:
            # The offline router scopes headings to their chapter. Validate the
            # exact destination before emitting a link, even for same-page refs.
            target = html(MARKDOWN.render(read(path)))
            names = [heading_slug(h) for h in target.find_all(["h2", "h3"])]
            if names.count(fragment) == 1:
                return "#" + PAGE_IDS[path] + "--" + fragment
        raise ValueError(f"Unknown or ambiguous section {href} in {source.name}")
    if path in PAGE_IDS:
        return "#" + PAGE_IDS[path]
    for parent, prefix in ((DOCS, ""), (ROOT / "schemas", "schemas/")):
        if path.is_relative_to(parent):
            key = prefix + str(path.relative_to(parent))
            if key in assets:
                return "#data~" + quote(key, safe="/")
    raise ValueError(f"Unknown link {href} in {source.name}")


def chapter(key, path, assets):
    source = (DOCS / path).resolve()
    soup = html(MARKDOWN.render(read(source)))
    for link in soup.find_all("a"):
        href = link["href"] = checked_link(link["href"], source, assets)
        if href.startswith("https://"):
            link["rel"] = "noreferrer noopener"
            link["target"] = "_blank"
            link["class"] = "external"
    # The reader already provides navigation and a breadcrumb above each chapter.
    first = soup.find("p")
    if first and first.find("a") and first.get_text().startswith("Architecture"):
        first.decompose()
    if key == "overview":
        soup.h1.find_next_sibling("p")["class"] = "version"
        first = soup.find("p", class_="version").find_next_sibling("p")
        first["class"] = "intro"
        cta = soup.find("a", href="#first-read").find_parent("p")
        cta.insert_after(html('<p class="actions screen"><a class="primary" data-squircle href="#first-read">Add one read tool</a>'
                              '<a href="#project">Create a project</a>'
                              '<a href="#lab">Explore placement →</a></p>'))
        cta["class"] = "print"
        table = soup.table.extract()
        soup.append(html("<h2>Where to start</h2>"))
        soup.append(table)
        soup.find("pre").replace_with(html(read(HERE / "save.html")))
    if key == "geometry":
        soup.find("p").insert_after(html('<p class="screen"><a href="#lab">Try your own record in the placement lab →</a></p>'))
    if key == "directory":
        soup.find("h3").find_next_sibling("p").insert_after(html(read(HERE / "contacts.html")))
        soup.find("h2", string="Decide whether the wait pays").insert_after(html(read(HERE / "grouping.html")))
    if key == "gate-pair":
        section = soup.find("h2", string="Plan for one gate loss")
        section.find_next_sibling("p").insert_after(html(read(HERE / "gate-pair.html")))
    if key == "demand":
        soup.find("h2", string="Review the count").insert_before(html(read(HERE / "demand.html")))
    if key == "adoption":
        soup.find("h2", string="Read a partial result").insert_before(html(read(HERE / "adoption.html")))
    if key == "first-read":
        section = soup.find("h2", string="When access or the row changes")
        section.find_next_sibling("p").insert_after(html(read(HERE / "first-read.html")))
    if key == "meter":
        lab = soup.find("h2", string="Size the recovery path")
        lab.find_next_sibling("p").insert_after(html(read(HERE / "meter.html")))
    if key == "attachments":
        cost = soup.find("h2", string="Cost of recovering an upload")
        cost.find_next_sibling("p").insert_after(html(read(HERE / "attachment.html")))
    if key == "reads":
        work = soup.find("h2", string="Compare the work")
        work.find_next_sibling("p").insert_after(html(read(HERE / "group-work.html")))
        times = soup.find("h2", string="Compare real waits")
        times.find_next_sibling("p").insert_after(html(read(HERE / "group-times.html")))
    if key == "transfer":
        recovery = soup.find("h2", string="Recover after an interruption")
        recovery.find_next_sibling("p").insert_after(html(read(HERE / "writer-recovery.html")))
        price = soup.find("h2", string="Decide how much to copy")
        price.find_next_sibling("p").insert_after(html(read(HERE / "writer-cost.html")))
    if key == "registration":
        recover = soup.find("h2", string="Recover without a second registration")
        recover.find_next_sibling("p").insert_after(html(read(HERE / "registration.html")))
        routing = soup.find("h2", string="Route the signed event")
        routing.find_next_sibling("p").insert_after(html(read(HERE / "overlap.html")))
    if key == "verification":
        measure = soup.find("h3", string="Work to open and close a position")
        measure.find_next_sibling("p").insert_after(html(read(HERE / "replacements.html")))
    if key == "webhooks":
        section = soup.find("h2", string="What happened in a local worker")
        section.find_next_sibling("p").insert_after(html(read(HERE / "webhooks.html")))
        queue = soup.find("h3", string="How much work does a send require?")
        queue.find_next_sibling("p").insert_after(html(read(HERE / "slots.html")))
    if key == "project":
        soup.find("h2", string="Choose the first tool").insert_before(html(read(HERE / "project.html")))
    if key == "residents":
        intro = soup.find("h2", string="When another host recovers the turn").find_next_sibling("p")
        intro.insert_after(html(read(HERE / "residents.html")))
    if key == "operations":
        section = soup.find("h3", string="Check an uncertain save")
        section.find_next_sibling("p").insert_after(html(read(HERE / "interruptions.html")))
    if key == "metrics":
        soup.find("h2", string="Add one observer").insert_before(html(read(HERE / "metrics.html")))
    if key == "web":
        soup.find("p").insert_after(html(read(HERE / "web.html")))
    if key == "portability":
        soup.find("p").insert_after(html(read(HERE / "portability.html")))
    if key == "contraction":
        soup.find("p").insert_after(html(read(HERE / "contraction.html")))
    if key == "history":
        soup.find("p").insert_after(html(read(HERE / "history.html")))
    if key == "pull-checks":
        soup.find("h2", string="Compare database work").insert_after(html(read(HERE / "pull.html")))
    if key == "ranges":
        soup.find("p").insert_after(html(read(HERE / "ranges.html")))
        soup.find("h2", string="Price an installation").insert_after(html(read(HERE / "migration.html")))
    if key == "fleet":
        soup.find("p").insert_after(html('<p class="screen"><a href="#lab--rolling">Compare rollout timing in the placement lab →</a></p>'))
    if key == "protocol":
        soup.find("p").insert_after(html('<p class="screen"><a href="#data~interop.json">Inspect the wire examples →</a></p>'))
    for h in soup.find_all(["h2", "h3"]):
        h["id"] = key + "--" + heading_slug(h)
        h["tabindex"] = "-1"
    for table in soup.find_all("table"):
        for th in table.find_all("th"):
            th["scope"] = "col"
        for cell in table.select("[style]"):
            if "right" in cell["style"]:
                cell["class"] = "numeric"
            del cell["style"]
        table.wrap(soup.new_tag("div", attrs={"class": "scroll-table", "tabindex": "0", "role": "region",
                                             "aria-label": table.find("tr").get_text(" ", strip=True)}))
    for i, code in enumerate(soup.find_all("pre")):
        if not code.code:
            continue
        language = code.code.get("class", ["language-text"])[0].replace("language-", "")
        label = CODE_LABELS[language]
        text = code.code.get_text()
        if language == "text":
            body = escape(text)
        else:
            body = highlight(text, get_lexer_by_name(language), HtmlFormatter(nowrap=True))
        code.replace_with(html(f'<figure class="snippet" data-squircle><figcaption>{label}'
                               f'<button class="copy screen" data-squircle data-copy="code-{key}-{i}">Copy</button></figcaption>'
                               f'<pre tabindex="0"><code id="code-{key}-{i}">{body}</code></pre></figure>'))
    return str(soup)


def sidebar():
    result = []
    for group, pages in GROUPS:
        result.append(f'<h2>{group}</h2>')
        for key, title, _ in pages:
            result.append(f'<a data-squircle href="#{key}">{escape(title)}</a>')
    return "".join(result)


def articles(assets):
    contents = []
    for i, (key, title, path, group) in enumerate(PAGES):
        body = chapter(key, path, assets) if path else read(HERE / (key + ".html"))
        article = html(body)
        if not article.h1 or article.find_all("h1") != [article.h1]:
            raise ValueError("Each page needs exactly one title")
        article.h1["tabindex"] = "-1"
        article.h1["id"] = f"{key}-title"
        links = []
        for step, direction in ((-1, "Previous"), (1, "Next")):
            j = i + step
            if 0 <= j < len(PAGES):
                other, name, _, _ = PAGES[j]
                links.append(f'<a href="#{other}"><span>{direction}</span>{escape(name)}</a>')
        classes = "" if path else " interactive"
        contents.append(f'<article class="chapter{classes}" id="{key}" aria-labelledby="{key}-title" '
                        f'data-title="{escape(title)}" data-group="{group}">{article}'
                        f'<nav class="pager screen" aria-label="Adjacent chapters">{"".join(links)}</nav></article>')
    return "".join(contents)


def python_reference(data, version):
    """Expose the same public names and types as the checked, dependency-free inventory."""
    version = re.sub(r"-rc\.(\d+)$", r"rc\1", version)
    if data["version"] != version:
        raise ValueError("Python and TypeScript preview versions differ")
    modules = {}
    for module in ("admetos_agent", "admetos_agent.https"):
        rows = []
        for name, entry in data[module].items():
            if name == "__version__":
                signature = f"__version__: str = {version!r}"
            elif isinstance(entry, str):
                signature = entry
            else:
                bases = "(" + ", ".join(entry["bases"]) + ")" if entry["bases"] else ""
                lines = ["@" + d for d in entry["decorators"]] + ["class " + name + bases + ":"]
                lines += ["    " + text for text in entry["fields"]]
                for method in entry["methods"].values():
                    lines.append("    " + re.sub(r"^(@\w+) ", r"\1\n    ", method) + ": ...")
                signature = "\n".join(lines)
            # Only list aliases and defaults referenced by this declaration.
            references = []
            for key, value in data["bindings"].items():
                if re.search(r"\b" + re.escape(key) + r"\b", signature):
                    references.append(f"{key} = " + (repr(value) if key in ("ORIGIN", "ISSUER") else value))
            if references:
                signature += "\n\n" + "\n".join(references)
            rows.append({"name": name, "python": True, "signature": signature})
        modules[module] = rows
    return modules


def render(consumer):
    lib = json.loads(subprocess.check_output(["node", HERE / "collect.mjs", consumer]))
    assets = {}
    for base, prefix in ((DOCS, ""), (ROOT / "schemas", "schemas/")):
        for path in sorted(base.glob("**/*.json")):
            assets[prefix + path.relative_to(base).as_posix()] = read(path)
    for name in ("contracts", "sdk", "conformance"):
        root = consumer / "node_modules/@admetos" / name
        assets["licenses/" + name + ".txt"] = read(root / "LICENSE")
    assets["licenses/Inter.txt"] = read(ASSETS / "assets/fonts/Inter-LICENSE.txt")
    assets["licenses/figma-squircle.txt"] = read(ROOT / "apps/web/node_modules/figma-squircle/LICENSE")
    summary = json.loads(assets["evidence/summary.json"])
    headings = []
    for key, title, path, group in PAGES:
        if path:
            headings.append(f'<a href="#{key}">{title}</a>')
    styles = (read(ROOT / "apps/web/src/styles/squircle.css") + read(HERE / "reader.css"))
    heading = re.search(r"\*\*(Architecture v[0-9]+\.[0-9]+) ·", read(DOCS / "README.md"))
    if not heading:
        raise ValueError("Missing architecture version in the SDK overview")
    styles = styles.replace("@@ARCHITECTURE@@", heading[1])
    styles = styles.replace("FONT_DATA", encoded((ASSETS / "assets/fonts/inter-latin-opsz.woff2").read_bytes()))
    lib["api"].update(python_reference(json.loads(assets["python-api.json"]), lib["version"]))
    data = json.dumps({"api": lib["api"], "project": lib["project"], "assets": assets}, ensure_ascii=True, separators=(",", ":"))
    # The only executable code is local and covered by an exact CSP hash.
    code = "\n".join([read(ASSETS / "assets/squircles.js"), lib["bundle"], read(HERE / "history.js"),
                     read(HERE / "ranges.js"), read(HERE / "contraction.js"), read(HERE / "writer.js"),
                     read(HERE / "portability.js"), read(HERE / "web.js"), read(HERE / "metrics.js"),
                     read(HERE / "directory.js"), read(HERE / "first-read.js"), read(HERE / "group-reads.js"), read(HERE / "attachment.js"), read(HERE / "meter.js"), read(HERE / "adoption.js"), read(HERE / "demand.js"), read(HERE / "gate-pair.js"), read(HERE / "interruptions.js"),
                     read(HERE / "residents.js"), read(HERE / "registration.js"), read(HERE / "webhooks.js"), read(HERE / "project.js"), read(HERE / "reader.js")])
    if re.search("</script", code, re.I):
        raise ValueError("Unexpected script end")
    markup = read(HERE / "reader.html")
    values = {
        "SIDEBAR": sidebar(), "CONTENT": articles(assets), "PRINT_LINKS": "".join(headings),
        "MARK": encoded((ASSETS / "brand-mark-96.png").read_bytes()), "STYLES": styles,
        "ARCHITECTURE": heading[1], "PACKAGE_VERSION": escape(lib["version"]), "PROFILE_COUNT": f'{summary["placement"]["profiles"]:,}',
        "EXEC_HASH": encoded(sha256(code.encode()).digest()), "JS": code, "DOCUMENTS": data.replace("<", "\\u003c"),
    }
    return re.sub(r"@@([A-Z_]+)@@", lambda match: values[match[1]], markup)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("consumer", type=Path, help="An installed field-notes directory from the kit")
    parser.add_argument("output", type=Path, help="Destination HTML file")
    args = parser.parse_args()
    if args.output.suffix.lower() != ".html":
        parser.error("Choose an .html output file")
    content = render(args.consumer.resolve())
    args.output.write_text(content, encoding="utf-8")
    print(f"{len(PAGES)} chapters, {len(content.encode()):,} bytes in {args.output}")
