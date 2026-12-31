import { navigationStyle, navigation, link } from "./navigation.js";
import { sql } from "kysely";
import type { Sql } from "./limits.js";
import { esc, FEEDBACK, securityHeaders } from "./pages.js";
import { button, emptyState, formRow, input, kpis, panel, primaryLink, row, rows, stateWord, view } from "./ui.js";

export function shell(title: string, body: string, opts: { org?: string; current?: string; overview?: boolean; admin?: boolean; owner?: boolean; status?: number } = {}) {
  const admin = !!opts.admin;
  const nav = navigation(admin ? "shield" : opts.current ?? "overview", admin || opts.owner, true, opts.org);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${esc(title)} · Admetos</title><link rel="icon" href="/brand-mark-96.png">
    <link rel="stylesheet" href="/assets/apollo/theme.css"><link rel="stylesheet" href="/assets/console.css"><link rel="stylesheet" href="/assets/platform.css">${navigationStyle}${FEEDBACK}</head>
    <body class="ac platform"${opts.overview ? " data-overview" : ""}><a class="skip" href="#main">Skip to content</a>${nav}<main id="main">
    <div class="bar"><span>${admin ? "Administration" : "Workspace"} <b>/</b> ${esc(title)}</span>${link("person","/account","Account")}</div>
    ${body}</main></body></html>`;
  // Distortion Waves measures its DOM snapshot inside a hidden frame.
  // Allow only its exact "display:none" attribute on the overview.
  const media = opts.overview
    ? "img-src 'self' data:; connect-src 'self'; style-src-attr 'unsafe-hashes' 'sha256-aqNNdDLnnrDOnTNdkJpYlAxKVJtLt9CtFLklmInuUAE=';"
    : "img-src 'self';";
  const policy = "default-src 'none'; script-src 'self'; " + media + " style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  return new Response(html, { status: opts.status ?? 200, headers: securityHeaders(policy, html) });
}

type Space = { id: string; slug: string; name: string; role: string; personal: number; members: number; apps: number; agents: number };
type User = { id: string; name: string; twoFactorEnabled?: boolean | null };

type DashboardOptions = {
  create?: boolean;
  failed?: boolean;
  values?: Record<string, string>;
  directoryOnly?: boolean;
};

export async function dashboard(db: Sql, user: User, owner: boolean, options: DashboardOptions = {}) {
  const { create = false, failed = false, values, directoryOnly = false } = options;
  // Authorize each aggregate through the signed in person's membership.
  const { rows: spaces } = await sql<Space>`
    select o.id, o.name, o.slug, m.role,
      case when json_valid(o.metadata) then json_extract(o.metadata,'$.personal') else 0 end as personal,
      (select count(*) from member n where n.organizationId=o.id) as members,
      (select count(*) from appInstallation i where i.organizationId=o.id and i.status='active') as apps,
      (select count(*) from agentPrincipal a where a.organizationId=o.id and a.status='active') as agents
    from member m join organization o on o.id=m.organizationId where m.userId=${user.id}
    order by personal desc, o.createdAt desc, o.id`.execute(db);
  const sum = (key: "apps" | "agents") => spaces.reduce((total,s) => total + s[key], 0);
  const hasTeam = spaces.some(s => !s.personal);
  const cards = kpis([
    { label: "Workspaces", value: String(spaces.length), note: hasTeam ? "Personal and shared" : "Personal", href: "/dashboard/workspaces" },
    { label: "Connected apps", value: String(sum("apps")), note: "Active installations", href: "/dashboard/products" },
    { label: "Active agents", value: String(sum("agents")), note: "Across workspaces", href: "/dashboard/agents" },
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
    const open = `<a class="ui-open-files" href="/dashboard/files?workspace=${encodeURIComponent(space.id)}" aria-label="Open Files in ${esc(space.name)}">Files</a>`;
    return row({ title: space.name, href: path,
      metaHtml: [space.personal ? "Personal" : "Shared", space.members + (space.members === 1 ? " member" : " members"),
        space.apps + (space.apps === 1 ? " app" : " apps"), space.agents + (space.agents === 1 ? " agent" : " agents")],
      valueHtml: stateWord(space.role, "accent"), actionsHtml: open + (/(^|,)(owner|admin)(,|$)/.test(space.role) ? `<a href="${path}/audit">Audit log</a>` : "") });
  }).join("");
  const next = !hasTeam ? row({ title: "Create a shared workspace", href: createPath, metaHtml: ["Invite your team and decide which apps they can use."] }) : "";
  const protect = user.twoFactorEnabled ? "" : row({ title: "Set up Google Authenticator", href: owner ? "/admin" : "/account",
    metaHtml: [owner ? "Required before you can manage users or register apps." : "Protect access to your account."] });
  const connect = row({ title: "Connect an AI client", href: "/mcp-keys", metaHtml: ["Choose a workspace and limit what the client can do."] });
  const details = panel({ id: "workspaces", label: "Your workspaces", note: String(spaces.length),
    bodyHtml: directory ? rows(directory) : emptyState("Create your first workspace.") });
  if (directoryOnly) return shell("Workspaces", view({ title:"Workspaces", wide:true, stack:true,
    answer:"Open a workspace to manage people, teams and connected products.",
    actionHtml:primaryLink("+ New workspace", createPath), bodyHtml: details,
  }), { owner, current:"team" });
  const admin = owner ? row({ title: "Platform administration", href: "/admin", metaHtml: ["Find an account, review access or register an app."] }) : "";
  const more = panel({ id: "next", label: "Quick actions", bodyHtml: rows(row({ title: "Open Files", href: "/dashboard/files", metaHtml: ["Documents, folders and shared files"] }) + row({ title: "Browse products", href: "/dashboard/products", metaHtml: ["Explore the catalog and review workspace access."] }) + protect + next + connect + admin) });
  return shell("Overview", view({ title: "Overview", wide: true, stack: true,
    answer: "Manage your workspaces, connect applications and give agents access to the tools they need.",
    actionHtml: create ? "" : primaryLink("+ New workspace", createPath), toolsHtml: cards,
    bodyHtml: (create ? add : "") + details + more,
  }), { owner, overview: !create, status: failed ? 400 : 200 });
}
