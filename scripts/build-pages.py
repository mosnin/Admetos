"""Build Admetos' public pages. Account, grant and installation state stays with Accounts."""
from collections import defaultdict
from pathlib import Path
from html import escape as esc
from email.utils import formatdate
from datetime import datetime, timezone
import json
import re

R = Path(__file__).resolve().parents[1]
kit = R / "platform/packages/site-kit"
site = "https://admetos.si"
dashboard = site + "/dashboard"
docs = "https://docs.admetos.si"
guide = docs + "/docs/getting-started/quickstart"
help_center = "https://help.admetos.si"
source = "https://github.com/mosnin/Admetos"
release = "054d46e11c87e6b9096340d85021cccb2251edf5"
repo = source + "/tree/" + release + "/platform"
files = source + "/blob/" + release + "/platform"
email = "hello@admetos.org"
routes, canonical_paths = [], []
marks = json.loads((kit / "product-marks.json").read_text())
registry = {b["id"]: b for b in json.loads((kit / "ecosystem.json").read_text())["brands"]}
systems = json.loads((R / "content/systems.json").read_text())
products = json.loads((R / "content/products.json").read_text())
for product in products:
    product["id"] = product["slug"].replace("company-os", "companyos")
    if product["id"] in registry:
        product["category"] = registry[product["id"]]["category"]

# Product names, capability descriptions and outbound destinations are public.
# These are not installation records. The catalog checks availability after sign-in.
for product_id, slug, description, capabilities in [
    ("glove", "glove", "Give a visitor a live, guided product demo. Glove handles questions while the visitor works through your product.", ["Live demos", "Product guidance", "Visitor questions"]),
    ("overkill", "heat-ray", "Organize a business around the people doing the work and the agents helping them. Use a shared workspace to keep projects and responsibilities together.", ["Team workspace", "Shared projects", "Agent coordination"]),
    ("pipes", "fabric1", "Map how agents, tools and information move through a system. Keep a visual plan alongside a machine-readable description.", ["System diagrams", "Agent workflows", "Machine-readable plans"]),
    ("podium", "podium", "Bring calls, meetings and messages into the same conversation. Include agents in the work your team coordinates there.", ["Calls", "Meetings", "Chat"]),
]:
    b = registry[product_id]
    products.append(dict(id=product_id, slug=slug, name=b["name"], category=b["category"], tagline=b["tagline"],
                         description=description, capabilities=capabilities, url=("https://" + b["domain"]) if b["domain"] else None))
products += [
    dict(id="orbit", slug="orbit", name="Orbit", category="Workspaces", url="https://orbit-inky-alpha.vercel.app",
         tagline="Trace research decisions to the evidence.", description="Keep the evidence for a decision close to the work it informs. Open Orbit through the product directory to use the access granted to your workspace.",
         capabilities=["Research workspace", "Source evidence", "Decision history"]),
    dict(id="poggle", slug="poggle", name="Poggle", category="Infrastructure", url="https://poggle.admetos.si",
         tagline="Review the evidence behind an agent run.", description="Inspect what an agent did and what supports the result. The build context for a run is available only to accounts with access.",
         capabilities=["Agent runs", "Build context", "Verification evidence"]),
    dict(id="sulphur", slug="sulphur", name="Sulphur", category="Applications", url=None,
         tagline="Explore interface designs together.", description="Compare design variations on a shared canvas and choose which interface to take forward.",
         capabilities=["Interface design", "Shared canvas", "Visual comparisons"]),
]
by_id = {p["id"]: p for p in products}
categories = ("Workspaces", "Applications", "Infrastructure")
publications = defaultdict(list)
for file in sorted((R / "content/published").glob("*.json")):
    item = json.loads(file.read_text())
    publications[item["url"].split("/")[1]].append(item)

def svg(path, size=17):
    return f'<svg width="{size}" height="{size}" viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="{path}"/></svg>'

arrow = svg("M4 12h16m-6-6 6 6-6 6")
external = svg("M5 19 19 5M6 5h13v13")
down = svg("m7 10 5 5 5-5", 14)
search = svg("M16 16l5 5M18 10.5a7.5 7.5 0 1 1-15 0 7.5 7.5 0 1 1 15 0")
copy = svg("M9 4h10a1 1 0 0 1 1 1v10M4 9a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z")
check = svg("M5 12l4 4L19 6")
close = svg("M5 5l14 14M5 19 19 5")
folder = svg("M3 5h7l2 2h9v12H3zM3 11h18")
brand = '<a class="wordmark" href="/" aria-label="Admetos home"><img src="/admetos-mark-96.png" width="30" height="30" alt="">Admetos</a>'

def mark(key, size=40):
    if key == "chippi":
        return f'<span class="chip-mark" aria-hidden="true">{svg("M12 3A9 9 0 1 0 21 12Q15 12 15 6Q12 6 12 3ZM8 9h.1M11 15h.1M16 17h.1",size//2)}</span>'
    fill, ink, path = marks[key]
    return f'<svg class="product-mark" width="{size}" height="{size}" viewBox="0 0 40 40" aria-hidden="true"><rect width="40" height="40" rx="11" fill="{fill}"/><path transform="translate(8 8)" fill="{ink}" fill-rule="evenodd" d="{path}"/></svg>'

def link(label, url, cls=""):
    return f'<a class="{cls}" href="{esc(url)}">{esc(label)}</a>'

def button(label, url, secondary=False):
    icon = external if url.startswith(("https://","mailto:")) else arrow
    return f'<a href="{esc(url)}" class="action{" quiet" if secondary else ""}">{esc(label)}{icon}</a>'

def row(title, url, detail="", icon=""):
    lead = f'<small>{esc(detail)}</small>' if detail else ""
    return f'<a class="line" href="{esc(url)}">{icon}<span><strong>{esc(title)}</strong>{lead}</span>{external if url.startswith(("https://","mailto:")) else arrow}</a>'

areas = [
    ("Accounts","/product/accounts/"),("Files","/dashboard/files"),("Workspaces","/product/organizations/"),("Agents","/product/agents/"),
    ("Events","/product/events/"),("SDK","/product/sdk/"),("App directory","/product/app-store/"),
]
solutions = [("Teams","/solutions/teams/"),("Builders","/solutions/builders/"),("Agent operators","/solutions/agents/")]
about = [("About Admetos","/about/"),("Research","/research/"),("News","/news/"),("Careers","/careers/"),("Investors","/investors/"),("Contact","/contact/")]
top = [("Products","/products/"),("Files","/dashboard/files"),("Agents","/agents/"),("Developers","/developers/"),("Research","/research/")]
resources = [("Documentation",docs),("Help center",help_center),("Learn","/learn/"),("Changelog","/changelog/"),("Security","/security/"),("Legal","/legal/")]
foot_groups = [("Platform",areas),("Solutions",solutions+[("Products","/products/"),("Connect an agent","/agents/")]),("Resources",resources),("Company",about)]

def navigation(path):
    def navitem(label,url):
        current = ' aria-current="page"' if path.startswith(url) else ''
        return f'<a href="{url}"{current}>{label}</a>'
    return f'''<a class="skip" href="#main">Skip to content</a>
<header class="mast"><div class="wrap mast-inner">
  {brand}
  <nav aria-label="Main">{''.join(navitem(*item) for item in top)}
    <details class="flyout"><summary>Platform{down}</summary>
      <div class="flyout-panel">{''.join(link(*a) for a in areas)}{link("Security","/security/")}</div>
    </details><a href="/about/">Company</a>
  </nav>
  <div class="mast-actions"><a class="signin" href="{dashboard}">Sign in</a><a class="action" href="{site}/signup">Get started{arrow}</a>
    <details class="phone-nav"><summary aria-label="Menu">{svg("M3 8h18M3 16h18",21)}</summary>
      <nav aria-label="Mobile">{''.join(navitem(*a) for a in top+areas[:2]+[("Company","/about/"),("Help",help_center),("Sign in",dashboard)])}</nav>
    </details>
  </div>
</div></header>'''

footer = f'''<footer class="footer"><div class="wrap">
  <div class="footer-main"><div>{brand}<p>Software for people and agents.</p></div>
    {''.join('<div><h2>'+n+'</h2>'+''.join(link(*v) for v in items)+'</div>' for n,items in foot_groups)}
  </div>
  <div class="footer-bottom"><span>© Admetos</span>{link("Terms","/legal/terms/")}{link("Privacy","/legal/privacy/")}{link("Cookies","/legal/cookies/")}
    <button type="button" hidden data-theme-switch aria-label="Switch color theme">{svg("M20 15A9 9 0 1 1 9 4a8 8 0 0 0 11 11")}<span>Theme</span></button>
  </div>
</div></footer>'''

def write(path, title, description, content, *, canonical=None, page="story"):
    assert path.startswith("/") and path.endswith("/") and ".." not in path
    route = path.lstrip("/") + "index.html"
    assert route not in routes
    routes.append(route)
    if not canonical:
        canonical_paths.append(path)
    target = R/route
    target.parent.mkdir(exist_ok=True,parents=True)
    full_title = esc(title + " · Admetos" if path != "/" else title)
    document = f'''<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <title>{full_title}</title>
  <meta name="description" content="{esc(description)}">
  <meta property="og:title" content="{full_title}">
  <meta property="og:description" content="{esc(description)}">
  <meta property="og:url" content="{site}{canonical or path}">
  <meta property="og:image" content="{site}/brand/admetos-mark.png">
  <link rel="canonical" href="{site}{canonical or path}">
  <link rel="icon" type="image/png" href="/admetos-mark-96.png">
  <link rel="alternate" type="application/rss+xml" title="Admetos updates" href="/feed.xml">
  <script src="/appearance.js"></script>
  <link rel="stylesheet" href="/src/site.css">
  <script type="module" src="/src/site.ts"></script>
</head>
<body data-page="{page}">
{navigation(path)}
<main id="main">{content}</main>
{footer}
</body></html>
'''
    target.write_text("\n".join(line.rstrip() for line in document.splitlines()) + "\n")

def intro(kicker, title, description, actions=""):
    return f'''<header class="page-lede"><span class="eyebrow">{esc(kicker)}</span>
    <h1>{esc(title)}</h1><p class="lead">{esc(description)}</p>
    {f'<div class="actions">{actions}</div>' if actions else ''}</header>'''

def endcap(title, desc, label, url):
    return f'<section class="wrap endcap"><div><h2>{esc(title)}</h2><p>{esc(desc)}</p></div>{button(label,url)}</section>'

def product_href(p):
    return "/products/"+p["slug"]+"/"

def catalog_link(p):
    if p["id"] in registry or p["id"] in ("orbit","poggle","sulphur"):
        return dashboard + "/products/" + p["id"]
    return None

def product_card(p):
    return f'''<a class="product-link" data-product="{p['id']}" href="{product_href(p)}">
      {mark(p['id'],42)}<span><strong>{esc(p['name'])}</strong><small>{esc(p['tagline'])}</small></span>{arrow}
    </a>'''

def group_title(title, desc, action=""):
    return f'<header class="section-heading"><div><h2>{esc(title)}</h2><p>{esc(desc)}</p></div>{action}</header>'

def field(kind, label=""):
    return f'<div class="field" data-particles="{esc(kind)}" aria-hidden="true"><div class="field-fallback"><div></div></div><div class="field-art"></div></div>'

def product_stage():
    # A non-interactive crop of the signed-in directory. The link opens Accounts.
    return f'''<div class="orbit-stage" aria-hidden="true" inert>
    <div class="stage-panel">
      <div class="stage-top"><img width="21" height="21" alt="" src="/admetos-mark-96.png">Admetos<span>Workspace</span></div>
      <div class="stage-body"><div class="stage-title">Connected products</div>
      <div class="stage-app">{mark("stored",36)}<div><b>Stored</b><span>Shared memory</span></div><span class="state">{check}Connected</span></div>
      <div class="stage-app">{mark("scalar",36)}<div><b>Scalar</b><span>Sales desk</span></div><span class="state">{check}Connected</span></div>
      <div class="stage-app">{mark("govern",36)}<div><b>Govern</b><span>Agent permissions</span></div><span class="state">{check}Connected</span></div>
      </div>
    </div></div>'''

def connector():
    # Only the two products with a published connection address get copy actions.
    items = []
    for key in ("operate","companyos"):
        product = registry[key]
        url = product["mcp"]
        commands = [
            ("claude","Claude", f"claude mcp add --transport http {key} {url}"),
            ("codex","Codex",f"codex mcp add {key} --url {url}"),
            ("grok","Grok",json.dumps({"tools":[{"type":"mcp","server_url":url,"server_label":key}]},indent=2)),
        ]
        lines = []
        for client, name, cmd in commands:
            lines.append(f'''<div class="client-example" data-client="{client}">
              <p class="static-client">{name}</p>
              <div class="command"><pre><code>{esc(cmd)}</code></pre>
              <button type="button" hidden data-copy aria-label="Copy {name} configuration for {esc(product['name'])}">{copy}</button></div>
            </div>''')
        items.append(f'''<div class="endpoint" data-endpoint="{key}">
            <div class="endpoint-title">{mark(key,29)}<b>{esc(product['name'])}</b>
              {link("Review access",dashboard+"/products/"+key)}</div>
            {''.join(lines)}</div>''')
    clients = ''.join(f'<button type="button" aria-pressed="{str(key=="claude").lower()}" data-client-button="{key}"><img src="/marks/{key}.svg" alt="" width="18" height="18">{name}</button>' for key,name in [("claude","Claude"),("codex","Codex"),("grok","Grok")])
    return f'''<div class="connector">
      <div class="control-tray" role="group" aria-label="AI client" hidden>{clients}</div>
      {''.join(items)}
      <div class="connector-foot"><p data-client-help>Use a product’s published MCP address. Your client may ask you to sign in and approve access.</p><span role="status"></span></div>
    </div>'''

def agent_section():
    return f'''<section class="wrap connect-band"><div>
      <span class="eyebrow">Agent access</span><h2>Connect the tools you already use.</h2>
      <p>Choose an AI client to see the configuration for Operate and Company OS. For access across products, create a key in your workspace.</p>
      {button("Set up an AI client",site+"/mcp-keys",True)}
    </div>{connector()}</section>'''

hero = f'''<section class="wrap opening">
  <div class="opening-copy">
    <h1>One workspace<br>for people<br>and agents.</h1>
    <p>Connect your products, choose what agents can do and review their work from one Admetos account.</p>
    <div class="actions">{button("Open workspace",dashboard)}{button("Browse products","/products/",True)}</div>
  </div>
  <div class="sculpture">{field("admetos")}
    <div class="shape-control" hidden role="group" aria-label="Change the artwork">
      <button aria-label="Admetos sphere" data-form="admetos" aria-pressed="true">{svg("M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0M12 2v20M2 12h20")}</button>
      <button aria-label="Orbital rings" data-form="rings" aria-pressed="false">{svg("M4 19C-1 13 16-1 20 5S9 24 4 19ZM4 5C10 0 25 14 20 19S-1 10 4 5Z")}</button>
      <button aria-label="Woven field" data-form="wave" aria-pressed="false">{svg("M2 8c5-10 15 10 20 0M2 13c5-10 15 10 20 0M2 18c5-10 15 10 20 0")}</button>
    </div>
  </div>
</section>'''
featured = ("companyos","stored","govern","scalar","operate","symbolic")
shelf = f'''<section class="wrap shelf">
  <div class="shelf-head"><h2>Featured products</h2><a href="/products/">All products{arrow}</a></div>
  <div class="shelf-rail">{''.join(f'<a href="{product_href(by_id[k])}">{mark(k,44)}{esc(by_id[k]["name"])}</a>' for k in featured)}</div>
</section>'''
overview = f'''<section class="wrap overview">
  {product_stage()}
  <div><span class="eyebrow">Your account</span><h2>Know who has access.</h2>
    <p>Open a workspace to see its products, people and active agents. Review the permissions a product requests before connecting it.</p>
    <div class="lines">
      {row("Choose a workspace",dashboard+"/workspaces","Keep personal and shared work separate.")}
      {row("Open Files","/dashboard/files","Find documents, shared folders and files from connected apps.")}
      {row("Review agent access",dashboard+"/agents","See which agents can act on your behalf.")}
      {row("Check approvals",dashboard+"/approvals","Open pending decisions in their original context.")}
    </div>
  </div>
</section>'''
builder = f'''<section class="wrap endcap"><div><h2>Bring your app to Admetos.</h2><p>Start with a working example. Add sign-in and subscribe to the events your app needs.</p></div>{button("Developer guide","/developers/")}</section>'''
write("/", "Admetos · One workspace for people and agents", "Connect products, manage your team, and give AI agents the permissions they need. Use one account across the Admetos ecosystem.", hero+shelf+overview+agent_section()+builder, page="home")

product_groups = []
for category in categories:
    cards = sorted((p for p in products if p["category"] == category),key=lambda p:p["name"])
    product_groups.append(f'''<section class="directory-group" id="{category.lower()}" data-category="{category.lower()}">
      <h2>{category} <span>{len(cards)}</span></h2><div class="catalog-grid">{''.join(map(product_card,cards))}</div>
    </section>''')
tray = ''.join(f'<a href="#{n.lower()}" data-filter="{n.lower()}" aria-current="{str(n=="All").lower()}">{n}</a>' for n in ("All",*categories))
directory = f'''<div class="wrap directory" id="all">
  {intro("Product directory","Find your tools.","Choose a product to see what it does, visit its site or check access in your workspace.",button("Open Files","/dashboard/files",True))}
  <div class="directory-tools"><nav class="control-tray" aria-label="Category">{tray}</nav>
  <label class="lookup" hidden>{search}<input type="search" placeholder="Search products" aria-label="Search products"></label></div>
  <p role="status" class="results" hidden></p>{''.join(product_groups)}
  <div hidden class="no-results"><h2>No products match.</h2><button class="action quiet" type="button" data-reset>Clear filters</button></div>
</div>'''
write("/products/","Product directory","Explore the workspaces, applications and infrastructure in Admetos.",directory+endcap("Already connected?","See permissions for the products in your workspace.","My products",dashboard+"/products"),page="directory")

for p in products:
    name, key = p["name"], p["id"]
    cat = p["category"]
    url = catalog_link(p)
    links = button("Check workspace access",url) if url else ""
    if p["url"]:
        links += button("Visit "+name,p["url"],bool(url))
    related = [v for v in products if v["category"]==cat and v["id"]!=key][:3]
    body = f'''<div class="wrap detail">
      <nav class="crumbs" aria-label="Breadcrumb"><a href="/products/">Products</a> / <a href="/products/#{cat.lower()}">{cat}</a></nav>
      <section class="profile">
        <div>{mark(key,54)}<h1>{esc(name)}</h1><p class="lead">{esc(p['tagline'])}</p>
          <div class="actions">{links}</div>
          {'<p class="hint">Availability depends on your workspace and product registration.</p>' if url else ''}
        </div>
        <div class="product-art">{field(key)}</div>
      </section>
      <section class="profile-note"><h2>How {esc(name)} fits in</h2><div><p>{esc(p["description"])}</p>
        <ul>{''.join(f'<li>{check}{esc(item)}</li>' for item in p["capabilities"])}</ul></div>
      </section>
      <section class="related"><h2>More {cat.lower()}</h2><div class="catalog-grid">{''.join(map(product_card,related))}</div></section></div>'''
    write(product_href(p),name,p["tagline"],body,page="product")

# The public app explains actions. A grant is issued only on the authenticated page.
agent_hero = f'''<section class="wrap split">
  {intro("Agents","Give an agent its own access.","Choose the workspace and the permissions your client needs. Keep your personal sign-in separate.",button("Set up an AI client",site+"/mcp-keys")+button("Review agents",dashboard+"/agents",True))}
  <div class="visual">{field("rings")}</div></section>'''
steps = f'''<section class="wrap guide-steps">
  {group_title("From sign-in to the first action","The workspace owner or administrator manages which products and agents can connect.")}
  {row("01   Choose the workspace",dashboard+"/workspaces","Start with your own space or select the team that owns the work.")}
  {row("02   Review the connected products",dashboard+"/products","Check which permissions each product has been granted.")}
  {row("03   Set up your client",site+"/mcp-keys","Choose an expiration and the smallest set of permissions that works for this task.")}
  {row("04   Review what happened",dashboard+"/activity","Look for calls and decisions in the workspace activity log.")}
</section>'''
write("/agents/","Connect an agent","Set up agent access and connect Claude, Codex or Grok with Admetos products.",agent_hero+steps+agent_section()+endcap("Waiting for a decision?","Review requests in the workspace that issued them.","Open approvals",dashboard+"/approvals"),page="agents")

dev = f'''<div class="wrap">
  {intro("Developers","Build for Admetos.","Connect your app to a workspace. Sign people in, request access to the right data and respond to product events.",button("Open the quickstart",guide)+button("View the SDK",repo+"/packages/sdk",True))}
  <section class="dev-grid"><div><h2>Start with a task</h2>
    {row("Learn the application model","/product/app-store/","See how an app describes its access and event subscriptions.")}
    {row("Use Sign in with Admetos","/product/accounts/","Return people to the right product and workspace.")}
    {row("Connect an agent","/agents/","Choose a client and a product.")}
    {row("Read the application manifest", "/.well-known/admetos-app.json","See the scopes and redirects for the Admetos dashboard.")}
  </div><div class="developer-block"><span class="eyebrow">SDK guides</span>
    <h2>Read workspace data</h2><p>Start with the first read. Keep access tokens on the server and request only the permissions your app uses.</p>
    {row("First read",files+"/docs/sdk/v1/first-read.md","Use the current workspace.")}
    {row("TypeScript",repo+"/packages/sdk","Open the SDK package.")}
    {row("Rust",repo+"/rust/sdk","Open the native crate and examples.")}
  </div></section>
</div>'''
write("/developers/","Developer resources","Build a workspace application with the TypeScript or Rust SDK, sign people in, and work with product events.",dev+endcap("Ready to join the directory?","Introduce your product and the permissions it needs.","Contact Admetos","/contact/?topic=application"),page="developers")

# Keep the platform routes linked from documentation and prior releases.
landings = {
    "product/accounts": ("Sign in once. Choose where to work.", "An Admetos account connects you to your personal space and the teams you belong to.",
        "Open your account",site+"/account",[
          ("Sign in","Use an email code to reach your dashboard.",site+"/signup"),
          ("Protect your account","Set up two-step verification and check your sign-in settings.",site+"/account"),
          ("Choose a workspace","Change the workspace you're acting in.",dashboard+"/workspaces")]),
    "product/organizations": ("Keep each team’s work together.", "A workspace groups people, products and agents. Use a separate one for each team that controls its own access.",
        "Create workspace",dashboard+"/new",[
          ("Name and handle","Choose the shared name and the handle your team will recognize.",dashboard+"/new"),
          ("Members and roles","Open a workspace to manage people and teams.",dashboard+"/workspaces"),
          ("Product permissions","Review what’s connected to the selected workspace.",dashboard+"/products")]),
    "product/agents": ("See who an agent acts for.", "An agent has its own identity. Check which workspace it belongs to and review the activity behind its decisions.",
        "View agents",dashboard+"/agents",[
          ("Connect a client","Choose an AI client and see its setup instructions.","/agents/"),
          ("Review a request","Open approvals waiting for a decision.",dashboard+"/approvals"),
          ("Inspect activity","See recent calls and workspace changes.",dashboard+"/activity")]),
    "product/events": ("Follow a change across products.", "A subscribed app can respond when a product publishes an event. Its workspace and permissions determine what it receives.",
        "View activity",dashboard+"/activity",[
          ("Understand the event model","Read how a change becomes a CloudEvent.","/changelog/events/"),
          ("See connected apps","Check each product’s workspace access.",dashboard+"/products"),
          ("Build a subscriber","Read the SDK guide for your app.",repo+"/docs/sdk/v1")]),
    "product/sdk": ("Make your app part of Admetos.", "Use the SDK for sign-in, workspace data and event delivery. Choose the client that fits your service.",
        "Developer resources","/developers/",[
          ("Start a project","Follow the application quickstart.",guide),
          ("TypeScript","Use the SDK in a JavaScript runtime.",repo+"/packages/sdk"),
          ("Rust","Use the native crate in a backend service.",repo+"/rust/sdk")]),
    "product/app-store": ("Review access before connecting.", "Browse products by what they do. A workspace administrator can review the permissions requested by a registered app.",
        "Browse products","/products/",[
          ("Review your workspace","Select a workspace to see which products are available.",dashboard+"/workspaces"),
          ("Check an installation","Open the access details for a connected product.",dashboard+"/products"),
          ("List your app","Prepare your app manifest and contact Admetos.","/developers/")]),
    "solutions/builders": ("Give your product a workspace.", "Use the account your users already have and request access to the products your app works with.",
        "Start building","/developers/",[
          ("Sign users in","Follow the authorization flow.",guide),
          ("Work with events","Subscribe to relevant product changes.","/product/events/"),
          ("Plan your listing","Review the app directory requirements.","/product/app-store/")]),
    "solutions/teams": ("Give each team a place to work.", "Keep projects, shared context and agent permissions with the people responsible for them.",
        "Choose workspace",dashboard+"/workspaces",[
          ("Share context","Keep company knowledge available to the team.","/products/company-os/"),
          ("Coordinate tasks","Put people and agents on the same project.","/products/operate/"),
          ("Review agent access","Decide which requests require your attention.",dashboard+"/approvals")]),
    "solutions/agents": ("Put your agent to work.", "Start with one task. Set a boundary for the agent, then follow its activity in your workspace.",
        "Set up an agent","/agents/",[
          ("Find a capability","Explore tools that fit the task.","/products/clusters/"),
          ("Choose permissions","Connect an AI client to the selected workspace.",site+"/mcp-keys"),
          ("Review calls","See what the agent did.",dashboard+"/activity")]),
    "security": ("Keep control of access.", "Protect your account, review the products in each workspace and change what an AI client can do.",
        "Account security",site+"/account",[
          ("Two-step verification","Set up an authenticator and keep your recovery codes private.",site+"/account"),
          ("AI client keys","Review and revoke access you no longer need.",site+"/mcp-keys"),
          ("Installed products","Check granted permissions in the selected workspace.",dashboard+"/products"),
          ("Security policy","Read the published policy and its review status.","/legal/security/")]),
}
for path,(title,desc,cta,href,items) in landings.items():
    label = next((n for n,u in areas+solutions if u=="/"+path+"/"),"Security")
    body = f'''<div class="wrap landing"><div>
      {intro(label,title,desc,button(cta,href))}
      <div class="lines">{''.join(row(n,u,d) for n,d,u in items)}</div>
    </div><div class="landing-side">{product_stage() if path in ("product/accounts","solutions/teams","product/app-store") else field({"product/agents":"rings","product/events":"wave","product/organizations":"companyos","product/sdk":"rings","security":"govern","solutions/agents":"rings","solutions/builders":"wave"}.get(path,"admetos"))}</div></div>'''
    write("/"+path+"/",label,desc,body,page="platform")

research_body = f'''<section class="wrap split">
  {intro("Admetos research","How agents carry work forward.","We study what happens between a goal and the next decision. Which context should an agent retain? Who can authorize an action? How does the next run know where to start?")}
  <div class="visual">{field("wave")}</div>
</section>
<section class="wrap research-list">{group_title("Research systems","Two related areas of work, from a single run to coordination over time.")}
{''.join(row(s["name"],"/research/"+s["slug"]+"/",s["role"]) for s in systems)}</section>
{endcap("Research inquiries","Share your question or discuss collaboration.","Get in touch","/contact/?topic=research")}'''
for s in systems:
    other = next(item for item in systems if item!=s)
    body = f'''<article class="wrap research-paper"><a class="back" href="/research/">← Research</a>
      {intro(s["role"],s["name"],s["description"])}
      <div class="research-focus"><div class="visual">{field("rings" if s["slug"]=="hades" else "wave")}</div>
        <div><h2>Areas of inquiry</h2><ol>{''.join(f"<li>{esc(item)}</li>" for item in s["capabilities"])}</ol>
          {button("Contact the team","/contact/?topic=research",True)}</div>
      </div>
      {row("Continue to "+other["name"],"/research/"+other["slug"]+"/",other["role"])}</article>'''
    write("/research/"+s["slug"]+"/",s["name"],s["description"],body,page="research")
company = f'''<section class="wrap split">
  {intro("About Admetos","Software for people and their agents.","We build products for the work people do with AI. Each product has its own purpose, customers and domain. One account connects them.",button("Explore the products","/products/"))}
  <div class="visual">{field("admetos")}</div>
</section>
<section class="wrap profile-note">
  <h2>What we build</h2><div>
  <p>Teams use our products to manage relationships, coordinate projects, share context and review work. Our research looks at how an agent can carry a task forward while people keep control of its authority.</p>
  {row("The platform","/product/accounts/","Accounts, workspaces and permissions")}
  {row("The lab","/research/","Execution and long-running coordination")}
  {row("Work with us","/careers/","Careers and introductions")}</div>
</section>'''
def family(path, aliases, title, desc, body, page):
    write(path,title,desc,body,page=page)
    for alias in aliases:
        write("/"+alias+"/",title,desc,body,canonical=path,page=page)

family("/research/",["systems","lab"],"Research","Explore Hades and Scorpio, our studies in agent execution and coordination.",research_body,"research")
family("/about/",["company","mission"],"About","Admetos builds products and conducts research for people and agents.",company,"about")
for path in ("projects","portfolio"):
    write("/"+path+"/","Products","Browse the Admetos product directory.",directory,canonical="/products/",page="directory")
for path,name,title,desc,body,cta in [
    ("careers","Careers","Work on the tools agents use.","Our work spans product design, applied AI, infrastructure and security.","We have no open roles listed here. For a general introduction, send a link to something you built and tell us which problem you want to work on.","Introduce yourself"),
    ("investors","Investors","Investor inquiries","Admetos develops and operates software companies for people and AI agents.","For a conversation about the group or a specific product, tell us about your organization and what you’d like to discuss.","Contact the team"),
]:
    write("/"+path+"/",name,desc,f'''<div class="wrap correspondence">{intro("Company",title,desc)}
      <div><p>{esc(body)}</p>{button(cta,"mailto:"+email+"?subject="+name)}</div></div>''')
contact = f'''<div class="wrap contact">
  <div>{intro("Contact","Talk to Admetos.","For product, research or business inquiries, write to our team.")}
    {row(email,"mailto:"+email)}
    {row("Get account help",help_center,"Find answers in the help center.")}
    {row("Developer documentation",docs,"Build an app for the ecosystem.")}
  </div>
  <form data-contact hidden>
    <h2>Draft an email</h2><p>This opens your email app. You can review your message there before sending.</p>
    <label>Topic<select name="topic"><option value="general">General inquiry</option><option value="product">Product question</option><option value="research">Research</option><option value="application">List my application</option><option value="partnership">Partnership</option><option value="investors">Investors</option><option value="careers">Careers</option></select></label>
    <label>Name<input maxlength="90" required autocomplete="name" name="name" placeholder="Your name"></label>
    <label>Company <small>(optional)</small><input maxlength="100" autocomplete="organization" name="company"></label>
    <label>Message<textarea maxlength="1200" rows="5" required name="message"></textarea></label>
    <button type="submit" class="action">Open email app {external}</button>
    <p role="status"></p>
  </form></div>'''
write("/contact/","Contact","Contact the Admetos team or get help with your workspace.",contact,page="contact")
groups = {
    "legal":("Legal","Terms and policies for Admetos Accounts, the platform and this website. Individual products publish their own policies."),
    "learn":("Learn","How account access, workspaces and agent identity work across Admetos."),
    "changelog":("Changelog","Published changes to the Admetos platform."),
}
def date_of(entry):
    return datetime.fromisoformat(entry["date"]).strftime("%B %-d, %Y")
def notes(group):
    return "".join(row(entry["title"],entry["url"],date_of(entry)) for entry in publications[group])

for group,entries in publications.items():
    label, desc = groups[group]
    entries.sort(key=lambda e:e["date"],reverse=True)
    body = f'<div class="wrap archive">{intro("Admetos",label,desc)}<div>{notes(group)}</div></div>'
    write("/"+group+"/",label,desc,body,page="archive")
    for entry in entries:
        prose = "\n".join(entry["body"])
        toc = re.findall('<h2 id="([^"]+)">([^<]+)</h2>',prose)
        aside = f'<nav aria-label="On this page"><b>On this page</b>{"".join(link(n,"#"+a) for a,n in toc)}</nav>' if toc else ''
        back = link("← "+label,"/"+group+"/","back")
        body = f'''<div class="wrap reading">
          <header>{back}<h1>{esc(entry["title"])}</h1><time datetime="{entry["date"]}">{date_of(entry)}</time></header>
          <div class="document"><article>{prose}</article>{aside}</div>
          {back}
        </div>'''
        write(entry["url"],entry["title"],desc,body,page="document")
news = f'''<div class="wrap archive">{intro("Admetos","News and updates","Product releases and articles from the team.")}
  <h2>Platform releases</h2>{notes("changelog")}<h2>From the team</h2>{notes("learn")}</div>'''
write("/news/","News and updates","Release notes, guides and updates from Admetos.",news,page="archive")

(R/"content/routes.json").write_text(json.dumps(routes,indent=2)+"\n")
(R/"public/sitemap.xml").write_text('<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'+
    ''.join(f'<url><loc>{site}{url}</loc></url>\n' for url in canonical_paths)+'</urlset>\n')
feed = []
for entry in publications["changelog"]:
    url = site+entry["url"]
    dt = datetime.fromisoformat(entry["date"]).replace(tzinfo=timezone.utc)
    feed.append(f'<item><title>{esc(entry["title"])}</title><link>{url}</link><guid>{url}</guid><pubDate>{formatdate(dt.timestamp(),usegmt=True)}</pubDate></item>')
(R/"public/feed.xml").write_text(f'<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0"><channel><title>Admetos updates</title><link>{site}/news/</link><description>Admetos releases</description>'+''.join(feed)+'</channel></rss>\n')
(R/"public/.well-known/admetos-app.json").write_bytes((R/"platform/apps/web/admetos-app.json").read_bytes())
print(f"Built {len(routes)} pages for {len(products)} products and {sum(map(len,publications.values()))} published documents")
