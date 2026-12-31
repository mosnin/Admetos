import { AGENT_COLORS, SETUP_AGENT_NAME_MAX, agentColorFor } from "@admetos/contracts";
import { agentColor, listOrgAgents } from "./agents.js";
import { activeInstallation } from "./installations.js";
import type { Sql } from "./limits.js";
import { isWaiting, standing } from "./approvals-pages.js";
import { readAutonomy, readDecisions, type AutonomySource, type LoggedDecision } from "./autonomy.js";
import type { AuditLog } from "./audit.js";
import { shell } from "./dashboard.js";
import { AUDIT_LABEL, esc, hidden } from "./pages.js";
import type { WorkspaceView } from "./products.js";
import { at, button, emptyState, input, kpis, panel, primaryLink, row, rows, segmented, stateWord, timeline, view } from "./ui.js";

interface Options {
  tab:"agents" | "activity" | "approvals";
  audit:AuditLog;
  sql:Sql;
  activity:boolean;
  gateway?:AutonomySource;
  filter?:string;
  agent?:string;
}

function colorPicker(selected:string) {
  return `<fieldset class="agent-colors"><legend>Agent colour</legend>
    <div>${AGENT_COLORS.map(color=>`<label title="${color}">
      <input type="radio" aria-label="${color}" name="color" value="${color}"${color===selected ? " checked" : ""} required>
      <span class="agent-orb" data-color="${color}"></span>
    </label>`).join("")}</div></fieldset>`;
}

// A registered identity does not prove that a run or a grant exists.
export async function missionPage(
  { db, space, owner, manager, picker }: WorkspaceView,
  { tab, audit, sql, gateway, activity, filter, agent }: Options,
) {
  const slug = encodeURIComponent(space.slug);
  const workspace = "/orgs/" + slug;
  const query = "?org=" + slug;
  const agentsPage = "/dashboard/agents" + query;
  const [agents, queue, recent, report, log, govern] = await Promise.all([
    listOrgAgents(db, space.id),
    gateway && tab !== "activity" ? readDecisions(gateway, space.id, { waiting:true, limit:100 }) : undefined,
    gateway && tab !== "approvals" ? readDecisions(gateway, space.id, { limit:50 }) : undefined,
    gateway && manager && tab === "agents" ? readAutonomy(gateway,space.id,30) : undefined,
    manager && tab === "activity" ? audit.forWorkspace(space.id,{limit:40}) : undefined,
    tab === "agents" ? activeInstallation(db,space.id,"govern") : undefined,
  ]);
  const now = Date.now();
  const names = new Map(agents.map(a=>[a.agentId,a.name]));
  const by = (d:LoggedDecision) => d.principal.kind === "agent" ? names.get(d.principal.id) ?? "Former agent" : "Person";
  const waiting = queue && "rows" in queue ? queue.rows.filter(d => isWaiting(d,now)).sort((a,b)=>a.at.localeCompare(b.at)) : undefined;
  // Non managers only see requests that already belong on the member approvals page.
  const events = recent && "rows" in recent ? recent.rows.filter(d => manager || (d.decision === "require_approval" && d.handle && d.status && d.status !== "held")).slice(0,manager ? 50 : 20) : undefined;
  const missing = (data: typeof recent) => emptyState(data && "unavailable" in data ? "The gateway could not return this list. Reload to try again." : "Decision history is unavailable for this workspace.");
  const detail = (d:LoggedDecision) => d.handle ? workspace + "/approvals/" + encodeURIComponent(d.handle) :
    manager ? workspace + "/autonomy/decisions/" + encodeURIComponent(d.id) : undefined;
  function inbox(list:LoggedDecision[] | undefined) {
    return panel({id:"inbox",label:"Needs review",note:list ? String(list.length) : undefined,
      bodyHtml:!list ? missing(queue) : !list.length ? emptyState("No requests waiting for review.") : rows(list.map(d =>
        row({title:d.tool,href:detail(d),metaHtml:[esc(by(d)),esc(d.app),at(d.at)],valueHtml:stateWord("Waiting","warn")})
      ).join("")),footHtml:`<a href="${workspace}/approvals">Open approval history</a>`});
  }
  function history(list:LoggedDecision[] | undefined) {
    return panel({id:"timeline",label:"Decision timeline",note:"UTC",bodyHtml:!list ? missing(recent) :
      !list.length ? emptyState("No decisions in this view.") : timeline(list.map(d=>{
        const s = standing(d,now);
        const href = detail(d);
        const label = esc(d.app) + " · " + esc(d.tool);
        return {title:by(d),timeHtml:at(d.at),tone:s.tone,stateHtml:stateWord(s.word,s.tone),
          detailHtml:href ? `<a href="${esc(href)}">${label}</a>` : label};
      }),"Recent gateway decisions")});
  }
  const page = (title:string, description:string, body:string, actionHtml="", toolsHtml="") =>
    shell(title,view({title,answer:space.name+" · "+description,wide:true,stack:true,actionHtml,toolsHtml,bodyHtml:picker+body}),
      {current:tab,owner,org:space.slug,orgName:space.name});
  const authority = "/dashboard/products/govern" + query;
  if (tab === "approvals") return gateway
    ? page("Approvals","Check a request before you let an agent act.",inbox(waiting))
    : page("Approvals","Review agent access in Govern.",emptyState(
        "This deployment has no approval feed. Check permissions in Govern before authorizing an action.",
        primaryLink("View Govern",authority)));
  if (tab === "activity") {
    const ledger = log ? panel({id:"ledger",label:"Workspace changes",note:"UTC",
      bodyHtml:log.entries.length ? timeline(log.entries.map(e=>({
        title:AUDIT_LABEL[e.action] ?? e.action, timeHtml:at(e.at), tone:e.outcome==="failure" ? "bad" : "accent",
        detailHtml:esc((e.target && names.get(e.target)) || e.actorType) + (e.outcome==="failure" ? " · Failed" : ""),
      })),"Workspace audit events") : emptyState("No workspace changes recorded."),
      footHtml:`<a href="${workspace}/audit">Full audit log</a>`}) : "";
    const decisions = gateway ? history(events) : "";
    const feed = activity ? primaryLink("Product events",workspace+"/activity") : "";
    return page("Activity",gateway ? "Latest workspace events and gateway decisions." : "Recent workspace changes.",
      ledger || decisions ? `<div class="mission${ledger && decisions ? "" : " single"}">${decisions}${ledger}</div>` :
        emptyState("Workspace changes are visible to owners and admins.",primaryLink("Your products","/dashboard/products"+query)),
      feed);
  }

  const next = panel({id:"access",label:"Agent permissions",bodyHtml:rows(
    row({title:"Govern",href:authority,
      metaHtml:[govern?.scopes.includes("agents:act") ? "Review the rules for acting on behalf of this workspace." : "Connect Govern and review its permission to act for agents."],
      valueHtml:govern?.scopes.includes("agents:act") ? stateWord("Connected","good") : stateWord("Review","warn")}) +
    row({title:"Workspace products",href:"/dashboard/products"+query,metaHtml:["Review each product’s granted permissions."]}) +
    row({title:"AI clients",href:"/mcp-keys"+query,metaHtml:["Connect a client that acts with your own permissions."]})
  )});
  if (!agents.length) {
    const first = manager ? panel({id:"first",label:"Register an agent",bodyHtml:
      `<form class="first-agent" method="post" action="${workspace}/agents/first">
      <div class="ui-pad">
        ${input({id:"agent-name",label:"Agent name",attrs:`name="name" placeholder="Research assistant" required pattern=".*\\S.*" maxlength="${SETUP_AGENT_NAME_MAX}" autocomplete="off"`})}
        ${colorPicker(AGENT_COLORS[0])}
        <p>Registration creates an identity in ${esc(space.name)}. You decide which products it can use in Govern.</p>
      </div><div class="ui-foot">${button("Register agent","data-primary")}</div>
      </form>`}) :
      emptyState("A workspace owner or admin can register the first agent.",primaryLink("View members",workspace+"#members"));
    return page("Agents","Choose how agents and AI clients access your workspace.",
      `<div class="mission">${first}${next}</div>`);
  }

  const belongs = (d:LoggedDecision,id:string) => d.principal.kind==="agent" && d.principal.id===id;
  const groups = [
    {key:"all",label:"All",items:agents},
    {key:"active",label:"Active",items:agents.filter(a=>!a.revoked)},
    ...(waiting ? [{key:"waiting",label:"Needs review",items:agents.filter(a=>waiting.some(d=>belongs(d,a.agentId)))}] : []),
    {key:"revoked",label:"Revoked",items:agents.filter(a=>a.revoked)},
  ];
  const group = groups.find(g=>g.key===filter) ?? groups[0]!;
  const focus = group.items.find(a=>a.agentId===agent);
  const ids = new Set((focus ? [focus] : group.items).map(a=>a.agentId));
  const selected = (d:LoggedDecision) => d.principal.kind==="agent" && ids.has(d.principal.id);
  const tools = segmented(groups.map(g=>({label:g.label,count:g.items.length,current:g===group,href:agentsPage+"&filter="+g.key})),"Agent access");
  const roster = group.items.map(a=>{
    const stats = report?.agents.find(r=>r.agentId===a.agentId);
    return row({title:a.name,selected:a===focus,href:agentsPage+"&filter="+group.key+(focus===a ? "" : "&agent="+encodeURIComponent(a.agentId)),
      metaHtml:stats ? [stats.calls+" calls",stats.records+" records","30 days"] : ["Workspace access"],
      valueHtml:a.revoked ? stateWord("Revoked","bad") : stateWord("Active","good")});
  }).join("");
  const fleet = panel({id:"fleet",label:"Agent access",bodyHtml:roster ? rows(roster) :
    emptyState("No agents match this filter.",primaryLink("All agents",agentsPage)),
    footHtml:manager && gateway ? `<a href="${workspace}/autonomy">View autonomy report</a>` : ""});
  const color = focus ? agentColorFor(focus.agentId,(await agentColor(sql,focus.agentId)).color) : undefined;
  const selectedAgent = focus && color ? `<section class="ui-card selected-agent">
    <header><span class="agent-orb" data-color="${color}"></span>
      <div><strong>${esc(focus.name)}</strong><p>${focus.revoked ? "Access revoked" : "Registered identity"}</p></div>
      <a href="${agentsPage}&amp;filter=${group.key}">Close</a></header>
    ${!focus.revoked && manager ? `<details><summary>Change colour</summary>
      <form method="post" action="${workspace}/agents/color">
      ${hidden("agent",focus.agentId)}${colorPicker(color)}${button("Save colour","data-primary")}</form></details>` : ""}
  </section>` : "";
  const stats = focus && report?.agents.find(a=>a.agentId===focus.agentId);
  const totals = stats ? kpis((["calls","records","sends","deletes"] as const).map(key=>({
    label:key[0]!.toUpperCase()+key.slice(1),value:String(stats[key]),note:"Last 30 days",
  }))) : "";
  return page("Agents","Choose an agent to review its identity and access.",
    tools + selectedAgent + totals + `<div class="mission">${fleet}${next}</div>` +
    (gateway ? `<div class="mission">${inbox(waiting?.filter(selected))}${history(events?.filter(selected))}</div>` : ""),
    primaryLink("Review permissions",authority));
}
