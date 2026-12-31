import {
  MCP_GRAPH_TOOLS, MCP_MIXED_READ_SCOPES, MCP_SPEND_SCOPES, mcpApprovalFor, federatedToolName, nativeMcpName, returnsCredential,
} from "@admetos/contracts";
import { ticketNote, togetherNotice, toolTitle } from "./mcp-read-fields.js";
import { graphNames, graphStatus } from "./mcp-graph-labels.js";
import { approvalCount, approvalLabel } from "./mcp-approval-labels.js";
import { safetyName } from "./mcp-safety-page.js";
import type { ConnectionLimits } from "./mcp-effective.js";
import { esc, page } from "./pages.js";
import { callout, emptyState, kpis, panel, primaryLink, row, rows, stateWord, view } from "./ui.js";

const utc = (epoch: number) => new Date(epoch * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
const plural = (n: number, word: string) => n + " " + word + (n === 1 ? "" : "s");
const noun = { agent: "Agent", specialist: "Specialists", oauth: "OAuth client", key: "Access key" };
const modes = { off: "Off", inherit: "Inherit", custom: "Custom" };

export function limitsUrl(org: string, target: string, after?: string) {
  return "/mcp-permissions/current?" + new URLSearchParams({ org, target, ...(after ? { after } : {}) });
}

function gates(state: ConnectionLimits) {
  const { clientBlocked, summaries, missingSelection, expired, needsGovern, keySelection, keyEnd, end } = state;
  const warnings = [
    state.safety && "Active safety limit · " + safetyName(state.safety) + ". Workspace graph access is blocked.",
    state.requireChangeReview && "Changes need a matching preview. Direct actions, credential tools and automatic undo are blocked. Human approval depends on policy.",
    state.changeApproval && "Minimum independent approvals · " + approvalLabel(state.changeApproval) + ". Other policies may require more.",
    state.missingTickets
      ? state.kind === "key" ? "A fixed read key with one ticket per selected tool is required. This key cannot be converted."
        : "One-time OAuth reads are required. This connection needs a new task approval."
      : clientBlocked && "Workspace client rules block this connection. A workspace administrator can review the client policy.",
    needsGovern && "This agent needs an active Govern installation with agents:act in this workspace.",
    expired && "A saved limit has expired. It continues to block access until the affected setting changes.",
    summaries.slice(0, -1).some(s => s.mode === "off") && "A higher permission level is off. Every level must allow a tool for it to appear here.",
    missingSelection
      ? (keySelection ? "This key is off until you choose its access. Use Edit limits to select what it can do."
        : "A higher level requires an individual selection. Use Edit limits to choose what this connection can do.")
      : summaries.at(-1)?.mode === "off" && "This connection is off. Use Edit limits to change it.",
  ].filter(Boolean);
  const ends = [keyEnd, end].filter((v): v is number => v !== undefined);
  const facts = ends.length ? "<p>Earliest key or permission deadline · " + utc(Math.min(...ends)) + "</p>" : "";
  return warnings.map(w => callout(String(w), "warn")).join("") + facts;
}

function limits(state: ConnectionLimits) {
  return panel({
    id: "levels", label: "How access is limited",
    bodyHtml: rows(state.summaries.map(s => {
      const expired = s.end !== undefined && s.end <= state.now;
      const detail = [s.revision ? "Revision " + s.revision : "No saved restriction"];
      if (s.hasInputLimits) detail.push("Change input limits apply");
      if (s.individual) detail.push("Requires individual selection");
      if (s.safety) detail.push("Safety limit · " + safetyName(s.safety));
      if (s.changeApproval) detail.push(approvalLabel(s.changeApproval));
      if (s.requireChangeReview || s.changeApproval) detail.push("Matching preview required");
      if (!s.graphTools.length) detail.push("Graph off");
      else if (s.graphTools.length < MCP_GRAPH_TOOLS.length) detail.push("Graph · " + graphNames(s.graphTools));
      if (s.end) detail.push((expired ? "Ended " : "Ends ") + utc(s.end));
      return row({
        title: s.label, metaHtml: detail,
        valueHtml: stateWord(expired ? "Expired" : modes[s.mode],
          expired || s.mode === "off" ? "warn" : s.mode === "custom" ? "accent" : "neutral"),
      });
    }).join(""), "Permission levels"),
    footHtml: "A tool must pass every level and fit the connection’s scopes. A changed installation may require a new selection.",
  });
}

function products(state: ConnectionLimits) {
  const details = state.apps.map(app => {
    const tools = app.tools.map(t => {
      const title = federatedToolName(app.id, t.name);
      const native = nativeMcpName(app.id, t.name);
      const required = t.scopes;
      const readable = toolTitle(title, t.effect);
      const meta = [...(readable ? [esc(title)] : []), "Requires " + esc(required.join(" + "))];
      if (t.readTicket) meta.push(state.kind === "agent" ? "Requires one ticket per selected tool and exact arguments" : ticketNote(t.readTicket));
      if (returnsCredential(t)) meta.push("Returns a credential");
      if (required.some(s => MCP_SPEND_SCOPES.includes(s))) meta.push("Scope can permit spending");
      if (t.effect === "read" && required.some(s => MCP_MIXED_READ_SCOPES.includes(s))) meta.push("Scope also covers actions");
      if (t.irreversible || t.effect === "external" || t.effect === "destructive") meta.push("Irreversible");
      if (t.areas?.length) meta.push(esc(t.areas.join(" · ")));
      const minimum = mcpApprovalFor(state.changeApproval, t);
      if (minimum) meta.push("At least " + approvalCount(minimum));
      if (t.restrictedInputs) meta.push("Restricted inputs · " + t.restrictedInputs.map(f => esc(f.argument) + " (" + f.type + ")").join(", "));
      if (app.requireChangeReview && t.effect !== "read") meta.push("Submit with admetos_change after a matching preview");
      else if (native && native !== title) meta.push("Native name · " + esc(native));
      return row({ title: readable ?? title, metaHtml: meta, valueHtml: stateWord(t.effect, t.effect === "read" ? "neutral" : "warn") });
    }).join("");
    return `<details class="ui-sec"><summary class="ui-pad">${esc(app.name)} · ${plural(app.tools.length, "tool")}</summary>
      ${rows(tools, app.name + " tools")}</details>`;
  }).join("");
  const url = (after?: string) => esc(limitsUrl(state.org.slug, state.target, after));
  const nav = (state.after ? `<a class="ui-btn orbit-button" href="${url()}">First page</a>` : "") +
    (state.next ? `<a class="ui-btn orbit-button" href="${url(state.next)}">Next apps</a>` : "");
  return panel({
    id: "tools", label: "Eligible product tools", note: "Current page",
    bodyHtml: (details || emptyState("No eligible product tools on this page.")) +
      (nav ? `<nav class="ui-foot" aria-label="Product pages">${nav}</nav>` : ""),
    footHtml: "Only current protocol declarations are shown. The gateway can disable an app. Product roles, linked accounts, records, budgets and approvals can narrow access further.",
  });
}

export function currentAccessPage(state: ConnectionLimits) {
  const edit = "/mcp-permissions?" + new URLSearchParams({ org: state.org.slug, target: state.target });
  const tools = state.apps.flatMap(a => a.tools);
  const reads = tools.filter(t => t.effect === "read").length;
  const explain = state.agentReads
    ? "General agent tokens are blocked. These reads may be selected for a future Govern task. Each task has its own list and expiry. " +
      (state.agentReads === "once" ? "Govern must fix the inputs and allow only one ticket per tool in each run. A listed tool might already be spent." :
        state.agentReads === "fixed" ? "Govern must fix the exact arguments for every read." : "The workspace allows variable inputs.")
    : state.kind === "agent"
    ? "This is the most an active agent could use. Its issued token and each app’s agent scopes also apply."
    : state.kind === "specialist" ? "Specialists also need a live dock session and a current refresh grant."
    : state.firstReads ? "Your first read limit also applies. Its original tools and deadline cannot be extended by editing settings. First read deadline · " + utc(state.firstReads)
    : state.kind === "oauth" ? "This is the maximum under current consent. Earlier authorizations can have a narrower list, fewer scopes or an earlier deadline."
    : state.fixedRead ? "This list can only include reads from the fixed selection. Current limits can narrow it further. Revoke and replace this key to change its list."
    : "This is the maximum under this key’s original scopes and all current permission settings.";
  const overview = panel({
    id: "connection", label: state.label, note: noun[state.kind],
    bodyHtml: `<div class="ui-pad"><p>${explain}</p>${gates(state)}</div>` +
      (state.grantUsage?.spent ? callout("One ticket per selected tool. This page shows permissions. Check ticket use under MCP permissions before calling a tool.") : "") +
      (state.issueTogether ? callout(togetherNotice, "warn") : "") +
      (state.grantUsage ? callout(`${state.grantUsage.used} of ${state.grantUsage.limit} lifetime read grants used when this page opened.`) : "") + kpis([
      { label: "Reads", value: String(reads), note: "On this page" },
      { label: "Actions", value: String(tools.length - reads), note: "On this page",
        tone: tools.length > reads ? "warn" : "neutral" },
      { label: "Graph", value: graphStatus(state.graphTools), note: "Workspace" },
    ]) + (state.graph ? callout("Graph access can include records and links from apps that are outside this tool selection.", "warn") +
      `<div class="ui-pad"><p>Graph reads · ${esc(graphNames(state.graphTools))}</p><p>${esc(state.graphTools.join(" · "))}</p></div>`
      : state.graphScope ? "" : callout("This connection does not have the events:read scope for the shared graph.")),
    footHtml: "Saved settings checked " + utc(state.now) + ". No tool was called.",
  });
  const response = page("Current MCP access", view({
    title: "Current MCP access", answer: state.org.name, stack: true,
    back: { href: edit, label: "MCP permissions" }, actionHtml: state.fixedRead
      ? primaryLink("Access keys", "/mcp-keys") : primaryLink("Edit limits", edit + "#permissions"),
    bodyHtml: overview + limits(state) + products(state),
  }), 200, { layout: "console" });
  response.headers.set("cache-control", "private, no-store");
  response.headers.set("referrer-policy", "no-referrer");
  return response;
}
