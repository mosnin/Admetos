import { productMark } from "../../../packages/site-kit/src/product-mark.js";
import { navigation, link } from "./navigation.js";
import { MemberRole } from "@admetos/contracts";
import { catalog } from "./products.js";
import { sql } from "kysely";
import type { Sql } from "./limits.js";
import { esc, ACCOUNT_HEAD, securityHeaders } from "./pages.js";
import { button, emptyState, formRow, input, kpis, panel, primaryLink, row, rows, stateWord, view } from "./ui.js";

export function shell(title: string, body: string, opts: { org?: string; orgName?: string; current?: string; overview?: boolean; admin?: boolean; owner?: boolean; status?: number } = {}) {
  const admin = !!opts.admin;
  const nav = navigation(admin ? "shield" : opts.current ?? "overview", admin || opts.owner, true, opts.org, opts.orgName);
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${esc(title)} · Admetos</title>${ACCOUNT_HEAD}</head>
    <body class="ac" data-layout="console"${opts.overview ? " data-overview" : ""}>
    <a class="skip" href="#main">Skip to content</a>${nav}<main id="main">
    <div class="bar"><span>${admin ? "Administration" : "Workspace"} <b>/</b> ${esc(title)}</span>${link("person","/account","Account")}</div>
    ${body}</main></body></html>`;
  const policy = "default-src 'none'; script-src 'self'; img-src 'self'; style-src 'self'; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
  return new Response(html, { status: opts.status ?? 200, headers: securityHeaders(policy, html) });
}

type Space = { id: string; slug: string; name: string; role: string; personal: number; members: number; apps: number; agents: number };
type User = { id: string; name: string; email?: string; emailVerified?: boolean; twoFactorEnabled?: boolean | null };

type DashboardOptions = {
  create?: boolean;
  failed?: boolean;
  values?: Record<string, string>;
  directoryOnly?: boolean;
  selected?: string | undefined;
  cloud?: boolean | undefined;
  gateway?: boolean;
  messaging?: boolean;
  connections?: boolean;
  cards?: boolean;
  wallet?: boolean;
};

export async function dashboard(db: Sql, user: User, owner: boolean, options: DashboardOptions = {}) {
  const { create = false, failed = false, values, directoryOnly = false } = options;
  // Authorize each aggregate through the signed in person's membership.
  const { rows: memberships } = await sql<Space>`
    select o.id, o.name, o.slug, m.role,
      case when json_valid(o.metadata) then json_extract(o.metadata,'$.personal') else 0 end as personal,
      (select count(*) from member n where n.organizationId=o.id) as members,
      (select count(*) from appInstallation i where i.organizationId=o.id and i.status='active') as apps,
      (select count(*) from agentPrincipal a where a.organizationId=o.id and a.status='active') as agents
    from member m join organization o on o.id=m.organizationId where m.userId=${user.id}
    order by personal desc, o.createdAt desc, o.id`.execute(db);
  const spaces = memberships.filter(s => MemberRole.safeParse(s.role).success);
  const current = options.selected === undefined ? spaces[0] : spaces.find(s => s.slug === options.selected);
  if (options.selected !== undefined && !current) {
    return shell("Choose a workspace", emptyState("This workspace is unavailable.", primaryLink("Your workspaces", "/dashboard/workspaces")), { owner, status:403 });
  }
  const createPath = "/dashboard/new";
  // Private invites belong on the recipient's personal home and workspace
  // picker only. The review page rechecks the address, expiry and membership.
  let invitations = "";
  if (!create && (directoryOnly || current?.personal || !current) && user.emailVerified && user.email) {
    const {rows:pending} = await sql<{id:string;name:string;role:string;expiresAt:string|number}>`
      select i.id, o.name, i.role, i.expiresAt from invitation i
      join organization o on i.organizationId=o.id
      where i.email=${user.email.toLowerCase()} and i.status='pending'
        and not exists (select 1 from member m where m.organizationId=o.id and m.userId=${user.id})
      order by i.createdAt desc limit 20`.execute(db);
    const open = pending.filter(i=>new Date(i.expiresAt).getTime()>Date.now());
    if (open.length) invitations = panel({id:"invitations",label:"Workspace invitations",note:String(open.length),
      bodyHtml:rows(open.map(i=>row({title:i.name,metaHtml:[i.role === "owner" ? "Owner" : i.role === "admin" ? "Admin" : "Member"],
        href:"/invite/"+encodeURIComponent(i.id),valueHtml:stateWord("Review","accent")})).join(""))});
  }
  const add = panel({ id: "create", label: "Create a shared workspace",
    bodyHtml: (failed ? '<p role="alert">We could not create this workspace. Check the name and try another handle.</p>' : "") +
      formRow({ action: "/orgs", hiddenHtml: '<input type="hidden" name="from" value="dashboard">',
        fieldsHtml: input({ id: "name", label: "Organization name", attrs: `name="name" required maxlength="100" placeholder="Admetos" value="${esc(values?.name ?? "")}"` }) +
          input({ id: "slug", label: "Handle", attrs: `name="slug" required pattern="[a-z][a-z0-9\\-]*[a-z0-9]" minlength="2" maxlength="40" autocapitalize="none" placeholder="admetos" value="${esc(values?.slug ?? "")}"` }),
        buttonHtml: button("Create workspace","data-primary") }), footHtml: '<a href="/dashboard/workspaces">Cancel</a>' });
  const directory = spaces.map(space => {
    const path = "/orgs/" + encodeURIComponent(space.slug);
    return row({ title: space.name, href: "/dashboard?org=" + encodeURIComponent(space.slug),
      metaHtml: [space.personal ? "Personal" : "Shared", space.members + (space.members === 1 ? " member" : " members"),
        space.apps + (space.apps === 1 ? " app" : " apps"), space.agents + (space.agents === 1 ? " agent" : " agents")],
      valueHtml: stateWord(space.role, "accent"), actionsHtml: `<a href="/dashboard/files?workspace=${encodeURIComponent(space.id)}" aria-label="Open Files in ${esc(space.name)}">Files</a><a href="${path}">Members</a>` + (["owner","admin"].includes(space.role) ? `<a href="${path}/audit">Audit log</a>` : "") });
  }).join("");
  const details = panel({ id:"workspaces", label:"Your workspaces", note:String(spaces.length),
    bodyHtml:directory ? rows(directory) : emptyState("Create your first workspace.") });
  if (create || directoryOnly || !current) {
    return shell(create ? "New workspace" : "Workspaces", view({
      title:create ? "New workspace" : "Workspaces", stack:true,
      answer:create ? "Give your team a place to share products and invite people." : "Choose a workspace to see its apps and agents.",
      actionHtml:create ? "" : primaryLink("New workspace", createPath),
      bodyHtml:create ? add : invitations + details,
    }), { owner, current:"team", status:failed ? 400 : 200 });
  }
  const org = encodeURIComponent(current.slug);
  const linkTo = (path: string) => `/dashboard/${path}?org=${org}`;
  const workspace = "/orgs/" + org;
  // Read only active installation names, through the person's current membership.
  const { rows: recent } = await sql<{ appId: string }>`
    select i.appId from appInstallation i
    join organization o on i.organizationId=o.id
    join member m on m.organizationId=o.id
    where o.slug=${current.slug} and m.userId=${user.id} and m.role=${current.role} and i.status='active'
    order by i.appId limit 8`.execute(db);
  const apps = recent.map(({appId}) => {
    const product = catalog.find(item => item.id === appId);
    const href = product ? linkTo("products/" + encodeURIComponent(product.id)) : workspace + "#apps";
    const label = product?.name ?? appId;
    return `<a class="launch" href="${esc(href)}">
      ${productMark(appId)}
      <span>${esc(label)}</span><span class="ui-chev" aria-hidden="true"></span></a>`;
  }).join("");
  const manager = current.role === "owner" || current.role === "admin";
  const launch = apps ? `<section class="launcher"><header><h2>Connected products</h2>
    <a href="${linkTo("products")}">Browse products <span aria-hidden="true">→</span></a></header>
    <div class="app-strip">${apps}</div></section>` : manager ? "" :
    emptyState("Your workspace admin can connect products for the team.",primaryLink("Browse products",linkTo("products")));
  // Bencho Checklist, adapted for actual account state. Only a completed
  // operation can check a task. Opening the link never changes permissions.
  const steps = [
    { title:"Connect a product", text:"Choose an app and review the access it needs.", href:linkTo("products"), done:current.apps>0 },
    { title:"Set up an agent", text:"Give your first agent a name and review what it can do.", href:linkTo("agents"), done:current.agents>0 },
    current.personal
      ? { title:"Protect your account", text:"Turn on two-step verification with an authenticator.", href:"/account#security", done:!!user.twoFactorEnabled }
      : { title:"Bring in your team", text:"Invite a teammate and choose their role.", href:workspace+"#members", done:current.members>1 },
  ];
  const completed = steps.filter(s=>s.done).length;
  const checklist = !manager || completed===steps.length ? "" :
    `<details class="start-here" data-orbit-bencho="checklist"${!current.apps ? " open" : ""}>
      <summary>Set up your workspace <span>${completed} of ${steps.length} complete</span></summary>
      <ul class="ui-card">${steps.map(step=>`<li>
        <a href="${esc(step.href)}" data-done="${step.done}"><span class="chk-box" aria-hidden="true"><i></i>
          <svg viewBox="0 0 24 24"><path d="M6 12.4 L10.3 16.7 L18 7.6" pathLength="1" stroke-dasharray="1"/></svg>
        </span><span><strong>${esc(step.title)}<i></i></strong>
        <small>${step.done ? "Completed" : esc(step.text)}</small></span>
        <span class="ui-chev" aria-hidden="true"></span></a>
      </li>`).join("")}</ul></details>`;
  const stats = kpis([
    { label:"Members", value:String(current.members), note:"People with access", href:workspace },
    { label:"Active agents", value:String(current.agents), note:"Review access", href:linkTo("agents") },
    { label:"Connected apps", value:String(current.apps), note:"See permissions", href:linkTo("products") + "&category=connected" },
  ]);
  const actions = panel({ id:"work", label:"Workspace activity", bodyHtml:rows(
    row({ title:"Files", metaHtml:["Open documents, shared folders and app files."], href:"/dashboard/files?workspace=" + encodeURIComponent(current.id) }) +
    (options.cloud ? row({ title:"Agent Cloud", metaHtml:["Review runs, cost and evaluation results."], href:"/dashboard?org=" + org }) : "") +
    (options.gateway ? row({ title:"Approvals", metaHtml:["Review requests before agents take action."], href:linkTo("approvals") }) : "") +
    row({ title:"Activity", metaHtml:["See recent workspace changes."], href:linkTo("activity") }) +
    row({ title:"AI clients", metaHtml:["Connect Claude, Codex or another client to " + esc(current.name) + "."], href:"/mcp-keys?org=" + org }) +
    (options.messaging ? row({ title:"Messaging", metaHtml:["Choose the agent that receives your texts or Slack messages."], href:"/messaging" }) : "") +
    (options.connections ? row({ title:"Connections", metaHtml:["Link services and review who can use them."], href:workspace + "/connections" }) : "")
  ) });
  const manage = panel({ id:"manage", label:"Access and security", bodyHtml:rows(
    row({ title:current.personal ? "Workspace settings" : "People and teams", metaHtml:[esc(current.name)], href:workspace }) +
    (options.wallet && manager ? row({ title:"Wallet and spending limits", href:workspace + "/wallet" }) : "") +
    (options.cards && (current.personal || manager) ? row({ title:"Cards and grants", href:current.personal ? "/cards" : workspace + "/cards" }) : "") +
    (manager ? row({ title:"Audit log", metaHtml:["Review changes to access and permissions."], href:workspace + "/audit" }) : "") +
    row({ title:"Two-step verification", valueHtml:stateWord(user.twoFactorEnabled ? "On" : "Off", user.twoFactorEnabled ? "good" : "neutral"),
      metaHtml:[user.twoFactorEnabled ? "Manage account security." : "Protect your account with an authenticator."], href:"/account#security" }) +
    (owner ? row({ title:"Platform administration", href:"/admin", metaHtml:["Manage account access."] }) : "")
  ) });
  return shell("Overview", view({
    title:current.name,
    answer:(current.personal ? "Personal workspace" : "Shared workspace") + " · " + current.role,
    actionHtml:primaryLink(spaces.length > 1 ? "Switch workspace" : "New workspace", spaces.length > 1 ? "/dashboard/workspaces" : createPath),
    wide:true, stack:true,
    bodyHtml:invitations + launch + checklist + (apps || current.agents || current.members>1 ? stats : "") + `<div class="mission">${actions}${manage}</div>`,
  }), { owner, overview:true, org:current.slug, orgName:current.name });
}
