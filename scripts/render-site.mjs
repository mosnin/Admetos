import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  ArrowDownToLine, ArrowLeft, ArrowRight, ArrowUp, ArrowUpRight, AudioLines, Box,
  Check, ChevronRight, Clipboard, CreditCard, FileSearch, Folder, MessagesSquare, Wallet,
  Link2, LockKeyhole, Mail, Menu, Monitor,
  Moon, Rss, Search, ShieldCheck, Sun, X,
} from "lucide-react";

const read = path => JSON.parse(readFileSync(path, "utf8"));
const products = read("content/products.json");
const firstActions = read("platform/apps/web/src/products/titles.json");
const systems = read("content/systems.json");
const featured = read("content/spotlights.json");
const ecosystem = read("platform/packages/site-kit/ecosystem.json");
const { tools } = read("platform/integrations/mcp/inventory.json");
const tasks = read("platform/integrations/mcp/workflows.lock.json");
const services = [...new Set(tools.map(t => t.app))];
const accounts = ecosystem.company.accounts;
const web = "https://app.admetos.org";
const site = "https://admetos.org";
const project = "https://github.com/mosnin/Admetos";
const contact = "hello@admetos.org";
const file = (path, value) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, value.trim() + "\n"); };
const e = value => String(value).replaceAll("&", "&amp;").replaceAll("<", "&lt;")
  .replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
const icon = (name, size = 18) => renderToStaticMarkup(createElement(name, {
  size, strokeWidth: 1.8, "aria-hidden": true, focusable: false,
}));
const routes = [];
const canonicals = [];
const pages = new Map();
const current = (page, path) => page === path || (path !== "/" && page.startsWith(path)) ? ' aria-current="page"' : "";
const brand = `<a class="site-brand" href="/" aria-label="Admetos home"><img width="36" height="36" alt="" src="/brand/mark-96.png">Admetos</a>`;
const links = [
  ["Products", "/products/"], ["Research", "/research/"], ["Developers", "/developers/"], ["Company", "/company/"],
];
const action = (text, path, variant = "", glyph = path.startsWith("https:") ? ArrowUpRight : ArrowRight) =>
  `<a class="orbit-button" data-variant="${variant}" href="${e(path)}">${e(text)}${glyph ? icon(glyph, 16) : ""}</a>`;
const textLink = (name, url, glyph = ChevronRight) =>
  `<a class="site-link" href="${e(url)}">${e(name)}${icon(glyph, 16)}</a>`;
const navLinks = (pairs, page) => pairs.map(([name, href]) => `<a href="${href}"${current(page, href)}>${name}</a>`).join("");
const header = page => `
  <a href="#main" class="orbit-skip">Skip to content</a>
  <header class="site-head">
    <div class="site-head-inner">
      ${brand}
      <nav aria-label="Main" class="site-nav">${navLinks(links, page)}</nav>
      <div class="site-actions">
        <button class="orbit-button appearance" type="button" data-icon data-variant="ghost" data-size="sm" aria-label="Switch appearance" title="Switch appearance">
          ${icon(Moon)}${icon(Sun)}
        </button>
        <a class="site-signin" href="${web}/">Sign in</a>
        ${page === "/connect/" ? action("My workspace", web + "/mcp") : action("Connect", "/connect/", "", ArrowUpRight)}
        <button class="orbit-button menu-trigger" type="button" data-icon data-variant="secondary" aria-label="Open navigation" aria-controls="menu" aria-expanded="false">
          ${icon(Menu)}${icon(X)}
        </button>
      </div>
    </div>
    <nav id="menu" class="site-menu" aria-label="Mobile" hidden>
      ${navLinks([...links, ["Assistant setup", "/connect/"], ["Help", "/docs/"], ["Contact", "/contact/"], ["Sign in", web + "/"]], page)}
    </nav>
  </header>`;
const foot = `
  <footer class="site-foot">
    <div class="foot-links">
      <div>${brand}<p>Tools for people and agents.</p></div>
      <nav aria-label="Platform"><strong>Platform</strong>${navLinks([
        ["Workspace", web + "/"], ["Products", "/products/"], ["Connect an assistant", "/connect/"],
        ["My account", accounts + "/"], ["Manage access", accounts + "/connect"],
      ], "")}</nav>
      <nav aria-label="Company"><strong>Company</strong>${navLinks([
        ["About", "/company/"], ["News", "/news/"], ["Careers", "/careers/"], ["Investors", "/investors/"], ["Contact", "/contact/"],
      ], "")}</nav>
      <nav aria-label="Resources"><strong>Resources</strong>${navLinks([
        ["Help", "/docs/"], ["For developers", "/developers/"], ["Tool directory", "/connect/?view=tools"], ["Research", "/research/"],
        ["Security", "/legal/security/"], ["GitHub", project],
      ], "")}</nav>
    </div>
    <div class="foot-base"><span>© Admetos</span>
      <a href="/legal/privacy/">Privacy</a><a href="/legal/terms/">Terms</a><a href="/legal/cookies/">Cookies</a>
      <a href="#top" aria-label="Back to top">${icon(ArrowUp, 15)}</a>
    </div>
  </footer>`;

function write(path, title, description, body, { canonical = path, image = "authority" } = {}) {
  const target = path.slice(1) + "index.html";
  const sharedTitle = title === "Admetos" ? "Admetos · A workspace for people and agents" : title + " · Admetos";
  const html = `<!doctype html>
<html lang="en" id="top">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
  <meta name="color-scheme" content="light dark">
  <title>${e(sharedTitle)}</title>
  <meta name="description" content="${e(description)}">
  <link rel="canonical" href="${site}${canonical}">
  <link rel="icon" href="/brand/mark-96.png">
  <link rel="alternate" type="application/rss+xml" title="Admetos News" href="/feed.xml">
  <meta property="og:site_name" content="Admetos">
  <meta property="og:title" content="${e(sharedTitle)}">
  <meta property="og:description" content="${e(description)}">
  <meta property="og:url" content="${site}${canonical}">
  <meta property="og:image" content="${site}/editorial/${image}.jpg">
  <script src="/appearance.js"></script>
  <link rel="stylesheet" href="/src/site.css">
  <script type="module" src="/src/site.ts"></script>
</head>
<body>
  ${header(canonical)}
  <main id="main" tabindex="-1">${body}</main>
  ${foot}
</body>
</html>`;
  file(target, html.replace(/[ \t]+$/gm, ""));
  routes.push(target);
  if (path === canonical) {
    canonicals.push(site + path);
    pages.set(path, { title, description, body, image });
  }
}
function alias(path, canonical) {
  const { title, description, body, image } = pages.get(canonical);
  write(path, title, description, body, { image, canonical });
}

const productMark = p => {
  const mark = p.logo
    ? `<img loading="lazy" width="52" height="52" src="/brand/${p.logo}" alt="">`
    : icon(p.slug === "govern" ? ShieldCheck : p.slug === "tellme" ? AudioLines : Monitor, 24);
  return `<span aria-hidden="true" class="product-mark mark-${p.slug}">${mark}</span>`;
};
const productList = list => list.map(p => `
  <a class="directory-item" href="/products/${p.slug}/" data-category="${e(p.category)}" data-product="${e(p.name)}">
    ${productMark(p)}
    <div><h3>${e(p.name)}</h3><p>${e(p.tagline)}</p></div>
    <span class="item-category">${e(firstActions[p.slug === "company-os" ? "companyos" : p.slug] || p.category)}</span>
    ${icon(ArrowRight)}
  </a>`).join("");

const hero = featured[0];
const assistantLinks = [
  ["ChatGPT", "chatgpt", "openai"], ["Claude", "claude", "claude"],
  ["Cursor", "cursor", "cursor"], ["Gemini", "gemini", "gemini-color"], ["Grok", "grok-build", "grok"],
  ["Other MCP", "portable", "mcp"],
].map(([label, client, mark]) =>
  `<a class="assistant" href="/connect/?client=${client}"><img width="25" height="25" src="/platform/packages/site-kit/marks/${mark}.svg" alt="" data-client="${client}">${label}</a>`
).join("");
const assistantBar = `<section class="assistant-row" aria-label="Connect an assistant">
  <span>Connect with</span><div>${assistantLinks}</div></section>`;
const journal = `<section class="research-links">
  <header><h2>Inside the lab</h2>${textLink("All research", "/research/", ArrowRight)}</header>
  <div>${systems.map((s, i) => `<a href="/research/${s.slug}/">
    <figure><img src="/editorial/${i ? "scene-4" : "execution"}.jpg" loading="lazy" width="1600" height="900" alt=""></figure>
    <div><h3>${s.name}${icon(ArrowUpRight,20)}</h3><p>${e(s.role)}</p></div></a>`).join("")}</div>
</section>`;
const actionBand = `<section class="action-band">
  <div><h2>Where do you want to start?</h2><p>Bring your agent into a workspace or choose a single product.</p></div>
  <div>${action("Connect an assistant", "/connect/")}${action("Explore products", "/products/", "outline")}</div>
</section>`;
write("/", "Admetos", hero.description, `
  <div class="site-wide">
    <section class="showpiece" aria-label="Highlights">
      <img class="showpiece-image" src="${hero.src}" fetchpriority="high" width="1672" height="941" alt="${e(hero.alt)}">
      <div class="showpiece-copy">
        <h1>${hero.title.map(line => `<span>${e(line)}</span>`).join(" ")}</h1>
        <p>${e(hero.description)}</p>
        <div class="showpiece-actions">${action(hero.action, hero.href)}${textLink(hero.more, hero.path, ArrowRight)}</div>
      </div>
      <div class="showpiece-switch"><div id="feature-control"></div></div>
    </section>
    ${assistantBar}
  </div>
  <div class="site-measure">
    <section class="home-products">
      <header><div><h2>Find your starting point.</h2>
        <p>Use a product on its own, or bring your team together in Admetos.</p></div>
        ${action("All products", "/products/", "outline")}</header>
      <div class="directory">${productList(["company-os", "stored", "govern", "operate"].map(slug => products.find(p => p.slug === slug)))}</div>
    </section>
    <section class="permission-panel">
      <div class="permission-picture">
        <img src="/editorial/context.jpg" alt="Light tracing the outline of a doorway" width="1672" height="941" loading="lazy">
      </div>
      <div>
        <span class="site-kicker">${icon(LockKeyhole,15)}Access controls</span>
        <h2>Give an assistant one job.</h2>
        <p>Start with the tools it needs. View what each one can read, set limits and disconnect the client from Accounts.</p>
        <div>${action("Explore tasks", "/connect/?view=tasks")}${textLink("Review access", accounts + "/connect", ArrowUpRight)}</div>
      </div>
    </section>
    ${journal}
  </div>`);
const intro = (label, title, copy, children = "") => `<header class="site-intro">
  <span class="site-kicker">${e(label)}</span><h1>${e(title)}</h1><p>${e(copy)}</p>${children}</header>`;
const categories = ["All products", "Platform", ...new Set(products.map(p => p.category))];
const serviceIcons = { billing: Wallet, cards: CreditCard, candor: ShieldCheck, collab: MessagesSquare,
  drive: Folder, messaging: Mail, connections: Link2, research: FileSearch };
const servicesList = ecosystem.workspaceApps.map(app => {
  const available = tools.filter(t => t.id === app.id);
  const related = tasks.filter(t => t.products.some(p => p.app === app.id));
  return `<details data-category="Platform" class="directory-service" data-product="${e(app.name)}" id="workspace-${app.id}">
    <summary>
      <span aria-hidden="true" class="orbit-service-icon" data-app="${app.id}">${icon(serviceIcons[app.id], 24)}</span>
      <span><strong>${e(app.name)}</strong><span>${e(app.description)}</span></span>
      <span class="service-count">${available.length} tools</span>${icon(ChevronRight, 18)}
    </summary>
    <div>
      <div class="button-row">
        ${action("View in workspace", web + "/apps?app=" + app.id, "outline")}
        ${textLink("Browse " + app.name + " tools", "/connect/?view=tools&app=" + app.id)}
      </div>
      ${related.length ? `<nav aria-label="Tasks with ${e(app.name)}">
        ${related.map(t => textLink(t.title, "/connect/?view=tasks&task=" + t.id, ArrowRight)).join("")}
      </nav>` : ""}
    </div>
  </details>`;
}).join("");
const productDescription = "Find a workspace service or explore individual products for your team.";
write("/products/", "Products", productDescription, `<div class="site-measure">
  ${intro("The Admetos ecosystem", "Choose a product.", productDescription)}
  <div class="product-controls">
    <div class="orbit-segments" role="group" aria-label="Filter products">
      ${categories.map((cat,i) => `<button type="button" data-filter="${i ? cat : ""}" aria-pressed="${!i}">${cat}</button>`).join("")}
    </div>
    <label>${icon(Search, 16)}<input type="search" aria-label="Search products" placeholder="Search products" class="orbit-field" maxlength="80"></label>
  </div>
  <p role="status" class="directory-empty" hidden>No products match. Try a different name or clear the filters.</p>
  <section class="workspace-catalog" aria-label="Workspace apps" data-collection>
    <div><h2>In your workspace</h2>
      <p>Explore tasks across apps. You’ll need the appropriate installations and permissions to use them.</p>
      ${textLink("Explore tasks", "/connect/?view=tasks", ArrowRight)}
    </div>
    <div>${servicesList}</div>
  </section>
  <section class="directory catalog-independent" aria-label="Individual products" data-collection>
    <h2>Individual products</h2>
    <div class="catalog-first"><p class="catalog-hint">Try an action here or in the Products tab of offline Connect. Copy or save your text before leaving. To save privately in Drive, start from Apps in your workspace.</p>
      <a class="orbit-button" data-variant="outline" download="admetos-connect.html" href="/connect/admetos-connect.html">${icon(ArrowDownToLine,16)}Use offline</a></div>
    ${productList(products)}
  </section>
  <section class="action-band">
    <div><h2>Using an MCP client?</h2>
    <p>Explore the ${services.length} built-in services. Independent products may offer their own connections.</p></div>
    ${action("View tool directory", "/connect/?view=tools")}
  </section>
</div>`);

const connections = {
  glove: ["tellme", "scalar"],
  "company-os": ["stored", "operate"], stored: ["company-os", "symbolic"], govern: ["cadre", "operate"],
  cadre: ["company-os", "govern"], chippi: ["scalar", "tellme"], scalar: ["tellme", "marketer"],
  tellme: ["chippi", "scalar"], operate: ["govern", "company-os"], marketer: ["scalar", "company-os"],
  symbolic: ["stored", "clusters"], clusters: ["symbolic", "cadre"],
};
const productFocus = {
  glove: ["Show the result first", "Choose one customer question. Show the starting point, perform the key action, then point out what changed. Stop before a step that would affect real records."],
  "company-os": ["Start from a decision", "Write down what the team decided, who owns it and which plan it changes. The next person can pick up the work with the original reasoning intact."],
  stored: ["Choose what to remember", "Turn a useful answer into a memory, inspect what the agent kept and correct it before another tool relies on it."],
  govern: ["Set the boundary first", "Give each agent its own identity. Decide which changes need a person’s approval and use the action history to review what happened."],
  cadre: ["Hand over one task", "Pick a worker and model, share the relevant company context and review the result in its cloud environment."],
  chippi: ["Follow the inquiry", "Start with an incoming question about a property. Check the suggested follow-up before coordinating a tour."],
  scalar: ["Keep the relationship in view", "Review a lead and its company together. Let an agent prepare the next update while the team directs the customer relationship."],
  tellme: ["Ask a better follow-up", "Describe the information you need. Let the interview adapt to the person’s answers and review the structured record afterwards."],
  operate: ["Move a project through review", "Give the team a clear assignment, attach its history and decide what a finished piece of work should look like."],
  marketer: ["Work from one brief", "Start with a product and audience. Review the copy, visuals and channel before anything goes out."],
  symbolic: ["Keep the brief with the change", "Give a coding agent the requirements and design direction. Review the result and its evidence together before release."],
  clusters: ["Find a reusable skill", "Compare capabilities for your agent host. Check the source, instructions and requested permissions before installing."],
};
for (const p of products) {
  const brandInfo = ecosystem.brands.find(b => b.name === p.name);
  const [headline, copy] = productFocus[p.slug];
  const related = connections[p.slug].map(slug => products.find(item => item.slug === slug));
  write("/products/" + p.slug + "/", p.name, p.description, `<div class="site-measure" data-brand="${p.slug}">
    <a class="breadcrumb" href="/products/">${icon(ArrowLeft,15)}All products</a>
    <article class="product-focus">
      <div class="product-intro">
        <div class="product-label">${productMark(p)}<div><strong>${e(p.name)}</strong><span>${e(p.category)}</span></div></div>
        <h1>${e(p.tagline)}</h1>
        <p>${e(p.description)}</p>
        <div class="button-row">${action("Open " + p.name, p.url)}
          ${brandInfo ? textLink("View in workspace", web + "/apps?app=" + brandInfo.id, ArrowUpRight) : ""}
          ${brandInfo?.signIn ? textLink("Sign in", new URL(brandInfo.signIn, p.url).href, ArrowUpRight) : ""}</div>
      </div>
      <div class="product-room" data-product-room="${p.slug}">
        <figure><img src="/editorial/${p.visual}.jpg" width="1536" height="1024" loading="lazy" alt=""></figure>
      </div>
    </article>
    <section class="use-product">
      <div><h2>${e(headline)}</h2><p>${e(copy)}</p></div>
      <ul>${p.capabilities.map(item => `<li>${icon(Check,16)}${e(item)}</li>`).join("")}</ul>
    </section>
    ${brandInfo?.mcp ? `<section class="own-server" id="direct">
      <div>${icon(Link2)}<h3>Direct ${e(p.name)} connection</h3></div>
      <p>Use this product’s own MCP server in a compatible client. Its permissions are managed separately.</p>
      <div class="public-copy"><code>${e(brandInfo.mcp)}</code><button type="button" data-copy class="orbit-button" data-size="sm" data-variant="secondary">${icon(Clipboard,14)}Copy</button></div>
      ${p.slug === "company-os" ? '<div data-direct-setup></div>' : ""}
    </section>` : ""}
    <section class="directory related-products">
      <h2>Works on related tasks</h2>${productList(related)}
    </section>
  </div>`, { image: p.visual });
}

write("/connect/", "Connect your assistant", "Install a client, browse Admetos tools and review workspace access.", `
  <div class="site-measure site-setup">
    <div id="connect-app">
      <h1>Connect your assistant</h1>
      <p role="status">Opening client setup…</p>
      <noscript>
        <p>Use Accounts to find your server address and review permissions. Package preparation requires JavaScript.</p>
        ${action("Open Accounts", accounts + "/connect")}
      </noscript>
    </div>
  </div>`);

const guides = [
  {
    id: "setup", title: "Connect an assistant", symbol: Link2,
    items: [
      ["workspace", "Where do I find my workspace address?",
        "Open AI connections in Accounts and choose a workspace. Check its name and slug, then copy the full MCP server address. A company display name can differ from its slug. If the wrong workspace opens, switch accounts before continuing.",
        "Find my workspace", accounts + "/connect"],
      ["install", "Should I install a plugin or enter a URL?",
        "Choose one installation method. A plugin includes skills and settings. For a direct connection, choose Streamable HTTP and OAuth. In Connect, select a client and open View files and skills → Direct setup for settings you can merge. Keep other servers intact. If your administrator requires proof of possession (DPoP), confirm the host supports it first.",
        "Select a client", "/connect/"],
      ["first", "How can I check my first connection?",
        "Confirm the issuer, callback and workspace in Accounts before approving. For a standard connection, ask the assistant to run admetos_search without filters and list only visible apps. It should leave records unopened. Compare the reply with Current access. If a client claims it needs your password or an access key in chat, stop.",
        "Check authorizations", accounts + "/connect"],
      ["offline", "Can I prepare a package offline?",
        "Save Connect to a trusted device and open the HTML file in a browser. Use Products for a local draft. Use Connect with your workspace slug to prepare a package. Check the setup files and skill text, then download the ZIP. Installation and authorization still require the live services. Keep packages containing workspace details private.",
        "Save offline Connect", "/connect/admetos-connect.html"],
    ],
  },
  {
    id: "access", title: "Control access", symbol: ShieldCheck,
    items: [
      ["reads", "Give a client access to one task",
        "Choose a task and check the caller and required apps. For an eligible read list, choose the specific client, key or agent in Accounts. Preview the task or paste the copied list. Saving replaces that selection across all pages and turns graph access off. Recheck limits before saving.",
        "Plan a task", "/connect/?view=tasks"],
      ["missing", "Why is an app or tool missing?",
        "The public catalog describes supported tools. In Apps, check the installation. In Integrations, check the provider account and its grants. In Accounts, review current access for the exact client. Refresh the client’s tool list after a change. An administrator can review additional workspace restrictions.",
        "Review installed apps", web + "/apps"],
      ["tickets", "Use one-time reads safely",
        "Start with a separate client and confirm your workspace uses guarded mode. In Package options select One-time reads. Expect only admetos_search, admetos_describe, admetos_read and admetos_read_group. Approve the exact inputs. A lost result can still spend a ticket. Check the remaining allowance before doing anything else.",
        "Prepare a ticketed client", "/connect/?profile=ticketed"],
      ["stop", "Stop access or remove a client",
        "Choose the right workspace in Accounts. Open the OAuth authorization and review disconnection. Revoke separate personal keys individually. A request already sent may still finish. If a write is uncertain, check the receiving application before attempting another action.",
        "Review connections", accounts + "/connect"],
      ["rules", "Manage who can connect across a workspace",
        "An owner or admin can open Client rules in Accounts. Compare the callback, registration fingerprint and sender-proof requirement with trusted records. Review a registration before requiring the reviewed-only list. Preview the impact on existing access and confirm the proposed settings.",
        "Review workspace rules", accounts + "/connect"],
    ],
  },
  {
    id: "work", title: "Work in Admetos", symbol: Folder,
    items: [
      ["drafts", "How do I save a product draft to Drive?",
        "Open Apps in your workspace and search for an action like Record a decision. Prepare the draft, select Save to Drive, check the account, text and file name, then select Save private file. Team workspaces use Only me. Use Open file on the receipt to view the file or choose a recipient. Saving a copy leaves the other product unchanged.",
        "Choose an action", web + "/apps"],
      ["local", "Can I keep a draft from the public site?",
        "Choose Save text before navigating away. On the public site the draft lives only in this tab. Opening Apps or signing in starts a separate draft. You can upload the saved file in Drive or paste the text into the appropriate product. Check who can reach the destination before uploading.",
        "Explore products", "/products/"],
      ["invitation", "What should I check before joining a workspace?",
        "Compare the invitation with the team, workspace slug, invited address, role and expiry you expect. If a different account is signed in, change accounts first. Ask the person who invited you directly if the invitation is unexpected. Keep private invitation links and device codes out of chat.",
        "Open Accounts", accounts + "/"],
      ["files", "Share a file or collect an upload",
        "Open Drive and review the file, workspace and recipient. Prefer named recipients and view-only access. For a file request, choose a folder and share the private upload link only with the sender. The sender can check the destination, remove files and review the list before sending. Remove a link from the sharing panel when finished. Never paste a private link into an assistant prompt.",
        "Open Drive", web + "/drive"],
      ["agents", "Send messages to the right agent",
        "Verify a channel, then choose the agent for each workspace. Select Nobody to stop routing. For approval requests, enable them for both the primary channel and the workspace. Set quiet hours in your own time zone.",
        "Manage messaging", accounts + "/messaging"],
      ["held", "Review a held action",
        "Open Approvals & access and check the requested change, agent, destination, time limit and expected cost. Use the registered review link. If the destination is unavailable, stop and contact the workspace administrator. An approval follow-up can execute the action.",
        "Check approvals", web + "/governance"],
      ["payments", "Check a payment without repeating it",
        "Owners and admins can compare a payment’s status with wallet and budget information. Check the payment ID and currency. A balance or a hold alone cannot prove settlement. Never resubmit an uncertain payment just to check its status.",
        "Plan a payment review", "/connect/?view=tasks&task=payment-review"],
      ["evidence", "Review security evidence in Candor",
        "Open Candor from Apps. Review access requests and evidence tiers before sharing. Check the source and any displayed charge before importing a questionnaire. Share only the approved reviewer destination with the intended recipient.",
        "Find Candor", web + "/apps?app=candor"],
    ],
  },
];
write("/docs/", "Help", "Find your workspace, install a client, manage access or recover from a missing tool.", `
  <div class="site-measure help-center">
    <header class="help-question">
      <h1>How can we help?</h1>
      <label>${icon(Search, 20)}<input class="orbit-field" type="search" placeholder="Search help" aria-label="Search help" maxlength="100" autocomplete="off"></label>
      <p class="help-status" role="status" hidden></p>
    </header>
    <div class="help-grid">
      <aside>
        <nav aria-label="Help topics">${guides.map(g => `<a href="#${g.id}">${icon(g.symbol)}${e(g.title)}</a>`).join("")}</nav>
        <div class="help-contact"><h3>Still stuck?</h3><p>Include the app, client and time of the issue. Leave out keys, codes and private records.</p>
          ${textLink("Contact Admetos", "/contact/")}</div>
      </aside>
      <div class="help-answers">
        ${guides.map(g => `<section id="${g.id}">
          <h2>${e(g.title)}</h2>
          ${g.items.map(([id, q, answer, label, href]) => `<details id="${id}"${id === "workspace" ? " open" : ""}>
            <summary>${e(q)}${icon(ChevronRight,17)}</summary>
            <p>${e(answer)}</p>
            ${textLink(label,href,href.startsWith("https:") ? ArrowUpRight : ArrowRight)}
          </details>`).join("")}
        </section>`).join("")}
      </div>
    </div>
  </div>`);

const devLinks = [
  ["Prepare a client", "Get a plugin, a Gemini extension or a portable Streamable HTTP connection.", "/connect/", Box],
  ["Browse tools", "Review required scopes and build a read list for one role.", "/connect/?view=tools", Search],
  ["Review authorizations", "Inspect current access, set limits and disconnect a client.", accounts + "/connect", ShieldCheck],
];
write("/developers/", "Developers", "Connect a compatible MCP client to your Admetos workspace.", `<div class="site-measure">
  <section class="developer-top">
    ${intro("Developers", "One address for your apps.", "Connect an MCP client over Streamable HTTP. Admetos checks your workspace, client and permissions before each call.",
      `<div class="button-row">${action("Connect a client", "/connect/")}${textLink("Setup help", "/docs/") + textLink("View source", project, ArrowUpRight)}</div>`)}
    <div id="developer-cube" aria-hidden="true"></div>
  </section>
  <nav class="developer-nav" aria-label="Setup resources">
    ${devLinks.map(([label, copy, url, symbol]) => `<a href="${url}">${icon(symbol,21)}<h3>${label}${icon(ArrowUpRight,16)}</h3><p>${copy}</p></a>`).join("")}
  </nav>
  <article class="dev-guide" id="guide">
    <div>
      <span class="site-kicker">Quick start</span>
      <h2>From install to first call</h2>
      <p>Use a trusted client and confirm the workspace with your administrator.</p>
    </div>
    <ol class="steps">
      <li><h3>Choose a client</h3><p>Use <a href="/connect/">Connect</a> for ChatGPT, Claude Code, Cursor, Grok, Gemini CLI or a portable plugin. Choose the complete kit for a local stdio bridge or the xAI adapter.</p></li>
      <li><h3>Find your address</h3><p>Sign in to <a href="${accounts}/connect">Accounts</a>. Copy the MCP address of the intended workspace and enter it as the remote server in your client.</p>
        <code>https://mcp.admetos.org/&lt;workspace&gt;</code></li>
      <li><h3>Review the request</h3><p>Check the client, callback and requested tools in Accounts. Keep confirmations on. Never put a key or token into chat.</p></li>
      <li><h3>Check discovery</h3><p>Ask your assistant to list the available apps using <code>admetos_search</code> with empty arguments. Check for unavailable services before asking it to open a record.</p></li>
    </ol>
  </article>
  <section class="services">
    <div><h2>Built-in services</h2>
    <p>${tools.length} tools across ${services.length} services in this release. Installation and permissions determine what appears in your workspace.</p></div>
    <div>${services.map(name => `<a href="/connect/?view=tools&amp;app=${name.toLowerCase()}"><span>${name}</span><small>${tools.filter(t => t.app === name).length} tools</small>${icon(ChevronRight,16)}</a>`).join("")}</div>
  </section>
  ${assistantBar}
</div>`, { image: "execution" });
write("/company/", "Company", "Admetos builds products for people who work with software agents.", `<div class="site-measure">
  ${intro("About Admetos", "Software for the people directing the work.",
    "We build focused products for teams that use agents. Each product starts with a job a person needs to get done.")}
  <figure class="wide-picture"><img src="/editorial/scene-5.jpg" width="1536" height="1024" alt="A person assembling a mechanical wing"></figure>
  <section class="company-story">
    <h2>What our products share</h2>
    <div><p>A useful agent needs a brief, a place to work and a clear limit on what it can do. A person needs to know what changed and when to step in.</p>
    <p>Our products address different parts of that relationship, from keeping decisions in Company OS to directing work in Operate. Admetos brings accounts, access and review together.</p>
    ${textLink("Explore products", "/products/", ArrowRight)}</div>
  </section>
  <nav class="editorial-list" aria-label="Learn more">
    ${[["Research", "What we’re exploring", "/research/"], ["Careers", "Work with us", "/careers/"],
      ["Investors", "How we build companies", "/investors/"], ["Contact", "Get in touch", "/contact/"]].map(([title,desc,path]) =>
      `<a href="${path}"><h3>${title}</h3><p>${desc}</p>${icon(ArrowUpRight,18)}</a>`).join("")}
  </nav>
</div>`, { image: "scene-5" });
write("/research/", "Research", "How agents run tasks and coordinate work over time.", `<div class="site-measure">
  ${intro("Research", "How do agents keep working?", "We study what happens inside a single run and what a team needs to carry from one run to the next.")}
  <div class="research-index">
    ${systems.map((s, i) => `<article><figure><img src="/editorial/${i ? "scene-4" : "execution"}.jpg" width="1600" height="900" alt=""></figure>
      <div><span class="site-kicker">${e(s.role)}</span><h2>${s.name}</h2><p>${e(s.description)}</p>
      ${textLink("Explore " + s.name, "/research/" + s.slug + "/", ArrowRight)}</div></article>`).join("")}
  </div>${actionBand}
</div>`, { image: "scene-4" });
const questions = [
  ["What should the user see while an agent is running?", "How does a run learn which tools it can use?", "What information belongs in a handoff between agents?", "What needs to stop when a person cancels an action?"],
  ["What survives after the current session ends?", "Which version of a decision should guide the next run?", "How can two products refer to the same work?", "What happens to a running task when its permissions change?"],
];
systems.forEach((s, index) => {
  const image = index ? "scene-4" : "execution";
  const next = systems[1-index];
  write("/research/" + s.slug + "/", s.name, s.description, `<div class="site-measure">
    <a class="breadcrumb" href="/research/">${icon(ArrowLeft,15)}Research</a>
    <article class="research-detail">
      ${intro(s.role, s.name, s.description)}
      <figure class="wide-picture"><img src="/editorial/${image}.jpg" width="1600" height="900" alt=""></figure>
      <div class="research-questions">
        <h2>Open questions</h2>
        <dl>${s.capabilities.map((cap, i) => `<div><dt>${e(cap)}</dt><dd>${e(questions[index][i])}</dd></div>`).join("")}</dl>
      </div>
    </article>
    <section class="action-band"><h2>${next.role}</h2>${action("Explore " + next.name, "/research/" + next.slug + "/")}</section>
  </div>`, { image });
});
write("/news/", "News", "Product updates and research from Admetos.", `<div class="site-measure">
  ${intro("News", "Updates from Admetos.", "Follow the feed for product announcements and research notes. There are no published articles yet.",
    `<div class="button-row">${action("Open RSS feed", "/feed.xml", "outline", Rss)}</div>`)}
  ${journal}
</div>`, { image: "scene-1" });

write("/careers/", "Careers", "Work across Admetos products, design and research.", `<div class="site-measure">
  <section class="contact-page">
    ${intro("Careers", "Build products with us.", "Our work spans design, applications, infrastructure, security and applied research. We have no open roles listed right now.")}
    <aside><h2>Introduce yourself</h2><p>Tell us about a product you made and the problem you chose to solve.</p>${action("Email Admetos", "mailto:" + contact + "?subject=Careers", "", Mail)}</aside>
  </section>
  <figure class="wide-picture"><img src="/editorial/scene-1.jpg" width="1536" height="1024" alt="People between tall illuminated columns"></figure>
</div>`, { image: "scene-1" });
write("/investors/", "Investors", "Learn about the Admetos operating model.", `<div class="site-measure">
  <section class="contact-page">
    ${intro("Investors", "Focused software companies.", "Admetos supports individual software products with shared technology and experience building companies.")}
    <aside><h2>Investor inquiries</h2><p>Contact our team to discuss the portfolio, operating model and research.</p>
      ${action("Contact the team", "mailto:" + contact + "?subject=Investors", "", Mail)}</aside>
  </section>
  <section class="directory">${productList(products.filter(p => p.category === "Infrastructure"))}</section>
  ${actionBand}
</div>`, { image: "scene-2" });
write("/contact/", "Contact", "Talk to Admetos about products, partnerships or research.", `<div class="site-measure">
  <section class="contact-page">
    ${intro("Contact", "Talk to our team.", "For product, research, partnership or company inquiries, reach us by email.",
      `<div class="button-row">${action(contact, "mailto:" + contact, "", Mail)}</div>`)}
    <aside><h2>Account help</h2><p>For a connection problem, check the workspace and permissions first. Keep keys, private records and passwords out of email.</p>${textLink("Manage connections", accounts + "/connect", ArrowUpRight)}</aside>
  </section>
  ${actionBand}
</div>`, { image: "scene-6" });

// Display the existing distribution terms and practical controls. Contract-specific
// documents are requested from the account owner. No legal promises are generated.
const legal = [
  ["terms", "Service terms", "Your workspace agreement governs use and distribution of Admetos services.", [
    ["Client packages", "The integration package provides no additional license grant. The Admetos name and mark remain the property of their respective owners. Review TERMS.txt in your package."],
    ["Your agreement", "Ask your workspace administrator for the applicable terms, or contact Admetos to request the current service documents before installing."],
  ]],
  ["privacy", "Privacy and your account", "Check what information an assistant can reach before connecting a workspace.", [
    ["When you download", "The setup page prepares the ZIP in your browser. The workspace address is part of the package. The builder does not ask for passwords or access keys."],
    ["When you authorize", "A connected client can receive data from the tools you allow. Review the client provider’s data handling as well as the settings in Accounts. Disconnecting a client cannot recall data it already received."],
    ["Your information", "Contact your workspace administrator or Admetos to request the applicable privacy policy or help with a data request."],
  ]],
  ["security", "Security controls", "Keep each assistant limited to its task and review access regularly.", [
    ["Before connecting", "Check the server address, authentication domain and return address. Never share a key in a prompt or paste one into setup."],
    ["While working", "Review changes before approval. Treat messages and files returned by a tool as untrusted content. If a request times out, check the result before repeating it."],
    ["When access should end", "Disconnect the client in Accounts. Check personal keys separately, revoke unused ones and notify your workspace administrator of unexpected activity."],
  ]],
  ["cookies", "Browser storage", "How this site remembers your choices.", [
    ["Appearance", "This site saves your theme in local browser storage when you choose a preference. Clear site data to remove it."],
    ["Setup", "Client and read selections stay in the current page. Downloaded ZIPs remain on your device. Clear your clipboard after copying sensitive information."],
    ["Signed-in products", "Accounts and your workspace use cookies for sign-in and session security. Independent products and assistants have their own settings."],
  ]],
  ["dpa", "Data processing agreements", "Request the documents applicable to your organization.", []],
  ["subprocessors", "Subprocessors", "Contact Admetos for the current provider list applicable to your workspace.", []],
  ["acceptable-use", "Acceptable use", "Ask your administrator for your organization’s applicable use policy before connecting a client.", []],
];
for (const [slug, label, description, sections] of legal) {
  write("/legal/" + slug + "/", label, description, `<div class="site-measure site-legal">
    <nav aria-label="Service information">${navLinks(legal.map(([s,l]) => [l,"/legal/" + s + "/"]), "/legal/" + slug + "/")}</nav>
    <article>
      ${intro("Service information", label, description)}
      ${sections.map(([heading, copy]) => `<h2>${e(heading)}</h2><p>${e(copy)}</p>`).join("")}
      <div class="button-row">${action("Request documents", "mailto:" + contact + "?subject=" + encodeURIComponent(label), "outline", Mail)}
        ${textLink("Manage access", accounts + "/connect", ArrowUpRight)}</div>
    </article>
  </div>`);
}
for (const [path, destination] of [
  ["/projects/","/products/"], ["/portfolio/","/products/"], ["/systems/","/research/"],
  ["/lab/","/research/"], ["/mission/","/company/"], ["/mcp/","/connect/"],
]) alias(path, destination);
file("content/routes.json", JSON.stringify(routes, null, 2));
file("public/sitemap.xml", `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${canonicals.map(href => `  <url><loc>${e(href)}</loc></url>`).join("\n")}
</urlset>`);
