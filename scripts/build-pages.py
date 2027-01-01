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

def link(label, url, description=""):
    return f'<a href="{esc(url)}" data-description="{esc(description)}">{esc(label)}</a>'

def action(label, url, secondary=False):
    return f'<a data-action="{"secondary" if secondary else "default"}" href="{esc(url)}">{esc(label)}</a>'

def group(title, items, ident=""):
    anchor = f' id="{esc(ident)}"' if ident else ""
    return f'<section{anchor}><h2>{esc(title)}</h2><ul>' + ''.join(
        f'<li><a href="{esc(url)}">{esc(label)}</a><p>{esc(desc)}</p></li>' for label,desc,url in items) + '</ul></section>'

def product_href(p):
    return "/products/"+p["slug"]+"/"

def catalog_item(p):
    return (p["name"], p["tagline"], product_href(p))

areas = [
    ("Accounts","/product/accounts/"),("Workspaces","/product/organizations/"),("Agents","/product/agents/"),
    ("Events","/product/events/"),("SDK","/product/sdk/"),("App directory","/product/app-store/"),
]
solutions = [("Teams","/solutions/teams/"),("Builders","/solutions/builders/"),("Agent operators","/solutions/agents/")]
about = [("About Admetos","/about/"),("Research","/research/"),("News","/news/"),("Careers","/careers/"),("Investors","/investors/"),("Contact","/contact/")]
destinations = [
    ("Admetos", [
        ("Open workspace",dashboard,"Sign in to Admetos"),
        ("Files","/dashboard/files","Open your folders, shared files and storage."),("Create an account",site+"/signup","Get started"),
        ("All products","/products/","Browse the product directory"),("Connect an agent","/agents/","Claude, Codex and Grok"),
        ("Developers","/developers/","TypeScript and Rust SDKs")]),
    ("Products",[(p["name"],product_href(p),p["tagline"]) for p in sorted(products,key=lambda p:p["name"])]),
    ("Platform", [(name,url,detail) for (name,url),detail in zip(areas,(
        "Use one sign-in across products.","Choose where your team works.","Give each agent its own access.",
        "Receive changes from connected apps.","Use TypeScript or Rust.","Review access and installations."), strict=True)]),
    ("Solutions",[(n,u,"") for n,u in solutions]),
    ("Resources",[
        ("Documentation",docs,"Find a guide for a product or API."),("Help center",help_center,"Get help with your account."),
        ("Learn","/learn/","Read the workspace guides."),("Changelog","/changelog/","See what changed."),
        ("Security","/security/","Manage access to your data."),("Legal","/legal/","Read the policies and terms.")]),
    ("Company",[(name,url,detail) for (name,url),detail in zip(about,(
        "What we build.","Hades and Scorpio.","Articles and releases.","Work with us.","Investor inquiries.","Reach the team."),strict=True)]),
]
navigation = "\n".join(f'<nav data-section="{esc(name)}" aria-label="{esc(name)}"><h2>{esc(name)}</h2>' +
    "".join(link(*item) for item in entries) + "</nav>" for name,entries in destinations)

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
<html lang="en" class="antialiased">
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
  <link rel="stylesheet" href="/_astro/orbit/site/globals.css">
  <link rel="stylesheet" href="/_astro/orbit/site/app.css">
  <script type="module" blocking="render" src="/_astro/orbit/site/app.js"></script>
</head>
<body data-page="{page}">
<div id="site"><main id="main">{content}</main>
{navigation}</div>
</body></html>
'''
    target.write_text("\n".join(line.rstrip() for line in document.splitlines()) + "\n")

def intro(kicker, title, description, actions=""):
    return f'<header><small>{esc(kicker)}</small><h1>{esc(title)}</h1><p>{esc(description)}</p></header>{actions}'

write("/", "Admetos · One workspace for people and agents",
      "Connect products, manage your team and give AI agents the permissions they need.",
      intro("","Admetos","One workspace for people and agents",action("Open workspace",dashboard)+action("Browse products","/products/",True)),
      page="home")

directory = intro("Admetos","Products","Choose a product to see what it does and check access in your workspace.")
for category in categories:
    directory += group(category, sorted(catalog_item(p) for p in products if p["category"]==category), category.lower())
directory += action("My products", dashboard+"/products")+action("Open Files","/dashboard/files",True)
for path in ("/products/","/projects/","/portfolio/"):
    write(path,"Products","Browse the Admetos product directory.",directory,canonical=None if path=="/products/" else "/products/",page="directory")

for p in products:
    name,key,cat=p["name"],p["id"],p["category"]
    actions=action("Check workspace access",dashboard+"/products/"+key) if key in registry or key in ("orbit","poggle","sulphur") else ""
    if p["url"]:
        actions+=action("Visit "+name,p["url"],bool(actions))
    related=[catalog_item(q) for q in products if q["category"]==cat and q["id"]!=key][:3]
    body=intro(cat,name,p["tagline"],actions)
    body+=f'<section><h2>How {esc(name)} fits in</h2><p>{esc(p["description"])}</p><ul>'+''.join(f'<li>{esc(item)}</li>' for item in p["capabilities"])+'</ul></section>'
    body+=group("More "+cat.lower(),related)+link("All products","/products/#"+cat.lower())
    write(product_href(p),name,p["tagline"],body,page="product")

body=intro("Agents","Give an agent its own access.","Choose the workspace and permissions your client needs. Keep your personal sign-in separate.",
    action("Set up an AI client",site+"/mcp-keys")+action("Review agents",dashboard+"/agents",True))
body+=group("From sign-in to the first action",[
    ("Choose a workspace","Select the team that owns the work.",dashboard+"/workspaces"),
    ("Review connected products","Check the permissions granted to each product.",dashboard+"/products"),
    ("Set up your client","Choose an expiration and the smallest set of permissions for the task.",site+"/mcp-keys"),
    ("Review activity","Look for calls and decisions in the workspace activity log.",dashboard+"/activity"),
    ("Check approvals","Review requests in the workspace that issued them.",dashboard+"/approvals")])
body+='<section data-clients><h2>Connect your AI client</h2><p>Use a product’s published MCP address. Your client may ask you to sign in and approve access.</p>'
for key in ("operate","companyos"):
    product = registry[key]
    url = product["mcp"]
    body+=f'<section><h3>{esc(product["name"])}</h3>'+link("Review access",dashboard+"/products/"+key)
    for name, cmd in [("Claude",f"claude mcp add --transport http {key} {url}"),("Codex",f"codex mcp add {key} --url {url}"),
        ("Grok",json.dumps({"tools":[{"type":"mcp","server_url":url,"server_label":key}]},indent=2))]:
        body+=f'<h4>{name}</h4><pre><code data-client="{name}">{esc(cmd)}</code></pre>'
    body+='</section>'
write("/agents/","Connect an agent","Connect Claude, Codex or Grok with Admetos products.",body+"</section>",page="agents")

body=intro("Developers","Build for Admetos.","Sign people in, request access to the right data and respond to product events.",
    action("Open the quickstart",guide)+action("View the SDK",repo+"/packages/sdk",True))
body+=group("Start with a task",[
    ("Learn the application model","See how an app describes its access and event subscriptions.","/product/app-store/"),
    ("Use Sign in with Admetos","Return people to the right product and workspace.","/product/accounts/"),
    ("Connect an agent","Choose a client and a product.","/agents/"),
    ("Read the application manifest","See the scopes and redirects for the Admetos dashboard.","/.well-known/admetos-app.json")])
body+=group("Read workspace data",[
    ("First read","Use the current workspace.",files+"/docs/sdk/v1/first-read.md"),
    ("TypeScript","Open the SDK package.",repo+"/packages/sdk"),
    ("Rust","Open the native crate and examples.",repo+"/rust/sdk")])
write("/developers/","Developer resources","Build a workspace application with the TypeScript or Rust SDK.",body,page="developers")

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
    body=intro(label,title,desc,action(cta,href))+group("Next steps",items)
    write("/"+path+"/",label,desc,body,page="platform")

def family(path, aliases, title, desc, body, page):
    write(path,title,desc,body,page=page)
    for alias in aliases:
        write("/"+alias+"/",title,desc,body,canonical=path,page=page)

research=intro("Admetos research","How agents carry work forward.","Which context should an agent retain? Who can authorize an action? How does the next run know where to start?")
research+=group("Research systems",[(s["name"],s["role"],"/research/"+s["slug"]+"/") for s in systems])
research+=action("Research inquiries","/contact/?topic=research")
family("/research/",["systems","lab"],"Research","Explore Hades and Scorpio, our studies in agent execution and coordination.",research,"research")
for s in systems:
    other=next(item for item in systems if item!=s)
    body=intro(s["role"],s["name"],s["description"])
    body+='<section><h2>Areas of inquiry</h2><ul>'+''.join(f'<li>{esc(item)}</li>' for item in s["capabilities"])+'</ul></section>'
    body+=action("Contact the team","/contact/?topic=research")+link("Continue to "+other["name"],"/research/"+other["slug"]+"/")
    write("/research/"+s["slug"]+"/",s["name"],s["description"],body,page="research")

company=intro("About Admetos","Software for people and agents.","Teams use our products to manage relationships, coordinate projects, share context and review work.")
company+=group("What we build",[
    ("Platform","Accounts, workspaces and permissions.","/product/accounts/"),
    ("Research","Agent execution and long-running coordination.","/research/"),
    ("Work with us","Careers and introductions.","/careers/")])
family("/about/",["company","mission"],"About","Admetos builds products and conducts research for people and agents.",company,"about")
for path,name,title,desc,body,cta in [
    ("careers","Careers","Work on the tools agents use.","Our work spans product design, applied AI, infrastructure and security.","We have no open roles listed here. For a general introduction, send a link to something you built and tell us which problem you want to work on.","Introduce yourself"),
    ("investors","Investors","Investor inquiries","Admetos develops and operates software companies for people and AI agents.","For a conversation about the group or a specific product, tell us about your organization and what you’d like to discuss.","Contact the team"),
]:
    write("/"+path+"/",name,desc,intro("Company",title,desc)+f'<p>{esc(body)}</p>'+action(cta,"mailto:"+email+"?subject="+name))

contact=intro("Contact","Talk to Admetos.","For product, research or business inquiries, write to our team.")
contact+=group("Contact options",[(email,"General inquiries.","mailto:"+email),("Get account help","Find answers in the help center.",help_center),
    ("Developer documentation","Build an app for the ecosystem.",docs)])
write("/contact/","Contact","Contact the Admetos team or get help with your workspace.",contact,page="contact")
groups = {
    "legal":("Legal","Terms and policies for Admetos Accounts, the platform and this website. Individual products publish their own policies."),
    "learn":("Learn","How account access, workspaces and agent identity work across Admetos."),
    "changelog":("Changelog","Published changes to the Admetos platform."),
}
def date_of(entry):
    return datetime.fromisoformat(entry["date"]).strftime("%B %-d, %Y")
def notes(name):
    return [(entry["title"],date_of(entry),entry["url"]) for entry in publications[name]]

for name,entries in publications.items():
    label, desc = groups[name]
    entries.sort(key=lambda e:e["date"],reverse=True)
    write("/"+name+"/",label,desc,intro("Admetos",label,desc)+group("Articles",notes(name)),page="archive")
    for entry in entries:
        prose="\n".join(entry["body"])
        body=intro(label,entry["title"],date_of(entry))+f'<article>{prose}</article>'+link("Back to "+label,"/"+name+"/")
        write(entry["url"],entry["title"],desc,body,page="document")
news=intro("Admetos","News and updates","Product releases and articles from the team.")+group("Platform releases",notes("changelog"))+group("From the team",notes("learn"))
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
