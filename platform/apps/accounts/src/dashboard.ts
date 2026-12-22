import { edges, edgeStyle } from "./edges.js";
import { sql } from "kysely";
import type { Sql } from "./limits.js";
import { esc, FEEDBACK, securityHeaders } from "./pages.js";
import { button, emptyState, formRow, input, kpis, panel, primaryLink, row, rows, stateWord, view } from "./ui.js";

// SVG parts from Ingot UI’s icon registry, adapted to server rendering.
const icons = {
  overview: '<path d="M3.75 10.25 L12 3.75 L20.25 10.25 V18.25 Q20.25 20.25 18.25 20.25 H5.75 Q3.75 20.25 3.75 18.25 Z"/><path d="M9.75 20.25 V15.75 Q9.75 13.75 12 13.75 Q14.25 13.75 14.25 15.75 V20.25"/>',
  team: '<path d="M12 3.75 L20.25 8 L12 12.25 L3.75 8 Z"/><path d="M3.75 12 L12 16.25 L20.25 12"/><path d="M3.75 16 L12 20.25 L20.25 16"/>',
  key: '<path d="M8.25 7.75 L3.75 12 L8.25 16.25"/><path d="M15.75 7.75 L20.25 12 L15.75 16.25"/><path d="M13.25 4.75 L10.75 19.25"/>',
  person: '<circle cx="12" cy="8" r="3.75" /><path d="M4.75 20.25 Q4.75 14.25 12 14.25 Q19.25 14.25 19.25 20.25 Z"/>',
  shield: '<rect x="4.75" y="10.25" width="14.5" height="10" rx="2" /><path d="M12 14.25 V16.25"/><path d="M8 10.25 V7.75 A4 4 0 0 1 16 7.75 V10.25"/>',
  exit: '<path d="M10 3H4v18h6 M9 12h12l-5-5 M21 12l-5 5"/>',
};
function icon(key: keyof typeof icons) {
  return `<svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">${icons[key]}</svg>`;
}
function link(key: keyof typeof icons, href: string, label: string, selected = false) {
  return `<a href="${esc(href)}"${selected ? ' aria-current="page"' : ""}>${icon(key)}${esc(label)}</a>`;
}

export function shell(title: string, body: string, opts: { overview?: boolean; admin?: boolean; owner?: boolean; status?: number } = {}) {
  const admin = !!opts.admin;
  const nav = `<aside><a class="wordmark" href="/dashboard"><img src="/brand-mark-96.png" width="26" height="26" alt="">Admetos</a>
  <nav aria-label="Main"><span>Workspace</span>${link("overview","/dashboard","Overview",!admin)}${link("team","/dashboard#workspaces","Workspaces")}${link("key","/mcp-keys","AI clients")}
  <span>Manage</span>${link("person","/account","My account")}${admin || opts.owner ? link("shield","/admin","Administration",admin) : ""}</nav>
  <form class="exit" method="post" action="/logout"><button>${icon("exit")}Sign out</button></form></aside>`;
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${esc(title)} · Admetos</title><link rel="icon" href="/brand-mark-96.png">
    <link rel="stylesheet" href="/assets/console.css"><link rel="stylesheet" href="/assets/platform.css">${edgeStyle}${FEEDBACK}</head>
    <body class="ac platform"${opts.overview ? " data-overview" : ""}><a class="skip" href="#main">Skip to content</a>${nav}<main id="main">
    <div class="bar"><span>${admin ? "Administration" : "Workspace"} <b>/</b> ${esc(title)}</span>${link("person","/account","Account")}</div>
    ${body}</main>${edges}</body></html>`;
  // Distortion Waves measures its DOM snapshot inside a hidden frame.
  // Allow only its exact "display:none" attribute on the overview.
  const media = opts.overview
    ? "img-src 'self' data:; connect-src 'self'; style-src-attr 'unsafe-hashes' 'sha256-aqNNdDLnnrDOnTNdkJpYlAxKVJtLt9CtFLklmInuUAE=';"
    : "img-src 'self';";
  const policy = "default-src 'none'; script-src 'self'; " + media + " style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  return new Response(html, { status: opts.status ?? 200, headers: securityHeaders(policy, html) });
}

type Space = { slug: string; name: string; role: string; personal: number; members: number; apps: number; agents: number };
type User = { id: string; name: string; twoFactorEnabled?: boolean | null };

export async function dashboard(db: Sql, user: User, owner: boolean, create: boolean, failed = false, values?: Record<string, string>) {
  // Authorize each aggregate through the signed in person's membership.
  const { rows: spaces } = await sql<Space>`
    select o.name, o.slug, m.role,
      case when json_valid(o.metadata) then json_extract(o.metadata,'$.personal') else 0 end as personal,
      (select count(*) from member n where n.organizationId=o.id) as members,
      (select count(*) from appInstallation i where i.organizationId=o.id and i.status='active') as apps,
      (select count(*) from agentPrincipal a where a.organizationId=o.id and a.status='active') as agents
    from member m join organization o on o.id=m.organizationId where m.userId=${user.id}
    order by personal desc, o.createdAt desc, o.id`.execute(db);
  const sum = (key: "apps" | "agents") => spaces.reduce((total,s) => total + s[key], 0);
  const hasTeam = spaces.some(s => !s.personal);
  const cards = kpis([
    { label: "Workspaces", value: String(spaces.length), note: hasTeam ? "Personal and shared" : "Personal" },
    { label: "Connected apps", value: String(sum("apps")), note: "Active installations" },
    { label: "Active agents", value: String(sum("agents")), note: "Across workspaces" },
    { label: "Two step verification", value: user.twoFactorEnabled ? "On" : "Off", note: "Account protection", href: owner ? "/admin" : "/account" },
  ]);
  const createPath = "/dashboard/new";
  const add = panel({ id: "create", label: "Create a shared workspace",
    bodyHtml: (failed ? '<p role="alert">We could not create this workspace. Check the name and try another handle.</p>' : "") +
      formRow({ action: "/orgs", hiddenHtml: '<input type="hidden" name="from" value="dashboard">',
        fieldsHtml: input({ id: "name", label: "Organization name", attrs: `name="name" required maxlength="100" placeholder="Admetos" value="${esc(values?.name ?? "")}"` }) +
          input({ id: "slug", label: "Handle", attrs: `name="slug" required pattern="[a-z][a-z0-9\\-]*[a-z0-9]" minlength="2" maxlength="40" autocapitalize="none" placeholder="admetos" value="${esc(values?.slug ?? "")}"` }),
        buttonHtml: button("Create workspace","data-primary") }), footHtml: '<a href="/dashboard" data-cue="sunrise">Cancel</a>' });
  const directory = spaces.map(space => {
    const path = "/orgs/" + encodeURIComponent(space.slug);
    return row({ title: space.name, href: path,
      metaHtml: [space.personal ? "Personal" : "Shared", space.members + (space.members === 1 ? " member" : " members"),
        space.apps + (space.apps === 1 ? " app" : " apps"), space.agents + (space.agents === 1 ? " agent" : " agents")],
      valueHtml: stateWord(space.role, "accent"), actionsHtml: /(^|,)(owner|admin)(,|$)/.test(space.role) ? `<a href="${path}/audit">Audit log</a>` : "" });
  }).join("");
  const next = !hasTeam ? row({ title: "Create a shared workspace", href: createPath, metaHtml: ["Invite your team and decide which apps they can use."] }) : "";
  const protect = user.twoFactorEnabled ? "" : row({ title: "Set up Google Authenticator", href: owner ? "/admin" : "/account",
    metaHtml: [owner ? "Required before you can manage users or register apps." : "Protect access to your account."] });
  const connect = row({ title: "Connect an AI client", href: "/mcp-keys", metaHtml: ["Choose a workspace and limit what the client can do."] });
  const details = panel({ id: "workspaces", label: "Your workspaces", note: String(spaces.length),
    bodyHtml: directory ? rows(directory) : emptyState("Create your first workspace.") });
  const admin = owner ? row({ title: "Platform administration", href: "/admin", metaHtml: ["Find an account, review access or register an app."] }) : "";
  const more = panel({ id: "next", label: "Quick actions", bodyHtml: rows(protect + next + connect + admin) });
  return shell("Overview", view({ title: "Overview", wide: true, stack: true,
    answer: "Manage your workspaces, connect applications and give agents access to the tools they need.",
    actionHtml: create ? "" : primaryLink("+ New workspace", createPath), toolsHtml: cards,
    bodyHtml: (create ? add : "") + details + more,
  }), { owner, overview: !create, status: failed ? 400 : 200 });
}
