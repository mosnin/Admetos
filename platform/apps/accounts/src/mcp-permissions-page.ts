import { ticketNote, toolTitle } from "./mcp-read-fields.js";
import { agentChoice } from "./mcp-agent-labels.js";
import { graphLabels, graphNames, graphStatus } from "./mcp-graph-labels.js";
import { limitsUrl } from "./mcp-effective-page.js";
import { comparisonNote, receiptForm } from "./mcp-receipt-page.js";
import { approvalLabel } from "./mcp-approval-labels.js";
import { mcpInputRuleCount, mcpReadInputNames } from "@admetos/contracts";
import { togetherNotice } from "./mcp-read-fields.js";
import { inputsUrl } from "./mcp-inputs-page.js";
import { safetyName, safetyUrl } from "./mcp-safety-page.js";
import workflows from "../../../integrations/mcp/workflows.lock.json";
import { parseMcpReadList } from "@admetos/contracts";
import { readListPrincipal, resolveReadList, savedReadList } from "./mcp-read-list.js";
import { MCP_MIXED_READ_SCOPES, MCP_READ_LIST, MCP_READ_LIST_BYTES, MCP_READ_LIST_LIMIT, mcpAddress, mcpGraphSelection, SCOPES } from "@admetos/contracts";
import { connectionsUrl, disconnectButton } from "./mcp-disconnect-page.js";
import { ACCESS_KEY_SPEND_SCOPES } from "./access-keys.js";
import type { PermissionEditor, PermissionPreview } from "./mcp-permissions.js";
import type { ScopeDraft } from "./mcp-scope-plan.js";
import { esc, hidden, notice, page } from "./pages.js";
import { button, callout, emptyState, input, panel, select, stateWord, view } from "./ui.js";

/** Works with scripts off. All labels, including app and client names, are text. */
const option = (value: string, text: string, selected: boolean) => `<option value="${esc(value)}"${selected ? " selected" : ""}>${esc(text)}</option>`;
function choice(name: string, value: string, title: string, detail: string, checked: boolean, warning = "") {
  return `<li><label class="ui-choice ui-consent" data-control>
    <input type="${name === "preset" || name === "enrollment" ? "radio" : "checkbox"}" name="${esc(name)}" value="${esc(value)}"${checked ? " checked" : ""}>
    <span class="ui-row-main"><span class="ui-row-title">${esc(title)}${warning ? " " + stateWord(warning, "warn") : ""}</span>
    <span class="ui-row-meta">${esc(detail)}</span></span></label></li>`;
}
const choices = (label: string, body: string) => `<fieldset class="ui-sec"><legend class="ui-sec-h">${esc(label)}</legend><ul class="ui-choices" role="list" data-cols>${body}</ul></fieldset>`;

const utc = (epoch: number) => new Date(epoch * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
const end = (epoch?: number) => epoch === undefined ? "No scheduled end" : utc(epoch);

function ticketList(names: readonly string[], spent: readonly number[]) {
  return names.map((name, i) =>
    `<li><span class="ui-row-title">${i + 1}. ${esc(name)}</span><span class="ui-row-meta">${spent.includes(i + 1) ? "Issued" : "Unused"}</span></li>`).join("");
}

function taskReview(e: PermissionEditor) {
  if (!e.task) return "";
  const { digest, expiresAt, names, usage } = e.task;
  return `<div id="oauth-tickets" class="ui-sec">
    <h3>OAuth task · One ticket per selected tool</h3>
    <p>${usage.used} of ${usage.limit} tickets issued · Ends ${utc(expiresAt)}</p>
    ${e.task.issueTogether ? callout(togetherNotice, "warn") : ""}
    <ul class="ui-list">${ticketList(names, usage.spent)}</ul>
    <p>At page load. All sign-ins and refreshes share these tickets. Issued tickets can be spent even if delivery fails. An unused ticket still needs the exact arguments and current access.</p>
    <p>Edits here can narrow the task. Its original tools, arguments and deadline stay fixed. Disconnect the client before starting a new task.</p>
    <details>
      <summary>Download the task receipt</summary>
      <p>This private file covers the original task. Usage and editable settings are separate. Store it privately. Compare its fingerprint with the entry under ${e.admin
        ? `<a href="/orgs/${esc(encodeURIComponent(e.org.slug))}/audit?kind=mcp">Audit log · MCP settings</a>`
        : "Audit log · MCP settings with a workspace admin"}.</p>
      <p><code class="ui-fingerprint">${esc(digest)}</code></p>
      <form method="post" action="/mcp-permissions/receipt" aria-label="Download OAuth task receipt">
        ${hidden("org", e.org.slug)}${hidden("target", e.option.value)}${hidden("revision", "consent")}${hidden("digest", digest)}
        ${button("Download task receipt")}
      </form>
    </details>
  </div>`;
}

function deadline(e: PermissionEditor, selected?: number) {
  const original = e.selected.boundary.mode === "off" ? undefined : e.selected.boundary.expiresAt;
  const now = Math.floor(Date.now() / 1000);
  const choices = new Map<number, string>();
  if (original !== undefined) choices.set(original, original <= now ? "Expired" : "Keep");
  if (selected !== undefined && !choices.has(selected)) choices.set(selected, "Proposed");
  for (const [duration, label] of [[3600, "1 hour"], [28800, "8 hours"], [86400, "1 day"], [604800, "7 days"], [2592000, "30 days"]] as const) {
    if (!choices.has(now + duration)) choices.set(now + duration, label);
  }
  // These are absolute deadlines even on a script-free preview. A late
  // submit never moves a proposed deadline into the future.
  const field = select({
    id: "expiresAt", label: "End product and graph access", attrs: 'name="expiresAt" aria-describedby="expiry-help"',
    optionsHtml: option("none", end(), selected === undefined) +
      [...choices].map(([epoch, text]) => option(String(epoch), text + " · " + utc(epoch), epoch === selected)).join(""),
  });
  const cap = e.parentExpiresAt;
  return `<div class="ui-sec ui-pad">${field}
    <p id="expiry-help">Times start at page load. The end applies to all pages. Expired access stays blocked until you change this setting.</p>
    ${selected !== undefined ? `<p>Selected end · ${utc(selected)}</p>` : ""}
    ${original !== undefined && original <= now ? callout("This selection has expired. Extending or removing the end time can restore saved access on other pages.", "warn") : ""}
    ${cap !== undefined ? callout("A higher level " + (cap <= now ? "ended access at " : "ends access by ") + utc(cap) + ". This selection cannot extend it.", "warn") : ""}
  </div>`;
}

// The same reviewed tasks as Connect. Render only complete, currently
// available lists. Every submission goes through the existing preview form.
function startFromTask(e: PermissionEditor) {
  const principal = readListPrincipal(e);
  if (!principal || e.option.fixedRead || e.missingTickets || !e.apps.length) return "";
  const audience = principal === "agent" ? "agent" : e.org.role;
  const options = workflows.map(w => {
    if (!w.readList || !w.audiences.includes(audience)) return "";
    const text = [MCP_READ_LIST + " " + principal, ...w.steps.map(s => [s.name, ...s.scopes].join(" "))].join("\n");
    const list = parseMcpReadList(text);
    if (!list || !resolveReadList(list, e.apps)) return "";
    const mixed = list.rows.some(r => r.scopes.some(s => MCP_MIXED_READ_SCOPES.includes(s)));
    return `<details class="permission-task" id="read-${esc(w.id)}">
      <summary>${esc(w.title)} <span class="ui-count">${list.rows.length} reads</span></summary>
      <p>${esc(w.question)}</p>
      <ul role="list">${w.steps.map(s => `<li><code>${esc(s.name)}</code>
        <small>${esc(s.scopes.join(" + "))}</small><p>${esc(s.use)}</p></li>`).join("")}</ul>
      ${mixed ? callout("A required scope can also cover changes. Keep the exact tool limits in place.", "warn") : ""}
      <p>${esc(w.caution)}</p>
      ${button("Preview these reads", `name="readList" value="${esc(text)}" aria-label="Preview ${esc(w.title)}"`)}
    </details>`;
  }).join("");
  if (!options) return "";
  return `<details class="ui-sec permission-tasks" id="workspace-tasks">
    <summary class="ui-pad">Start with a task</summary>
    <form method="post" action="/mcp-permissions" class="ui-pad">
      ${hidden("org", e.org.slug)}${hidden("target", e.option.value)}${hidden("revision", String(e.selected.revision))}
      ${hidden("intent", "read-list")}${e.after ? hidden("after", e.after) : ""}${e.only ? hidden("app", e.only) : ""}
      ${e.apps.map(a => hidden("seen." + a.id, a.binding)).join("")}
      <p>Preview a read list for <strong>${esc(e.option.label)}</strong>. Only tasks with all required reads on this page appear.</p>
      <p>Saving replaces selections across every page and turns graph access off. Check your current limits first.</p>
      ${options}
    </form></details>`;
}

function readListForm(e: PermissionEditor) {
  const principal = readListPrincipal(e);
  if (!principal || !e.apps.length) return "";
  const saved = savedReadList(e);
  const sample = MCP_READ_LIST + " " + principal + "\ndrive_list_files drive:read";
  const area = (label: string, id: string, content?: string) => `<span class="ui-field">
    <label class="ui-label" for="${id}">${label}</label>
    <textarea id="${id}" class="ui-input orbit-field" spellcheck="false" autocapitalize="off" autocomplete="off"
      ${content ? "readonly" : `name="readList" required maxlength="${MCP_READ_LIST_BYTES}" placeholder="${esc(sample)}"`}>${esc(content ?? "")}</textarea></span>`;
  if (e.option.fixedRead) return saved ? `<details class="ui-sec"><summary class="ui-pad">Copy the fixed read list</summary>
    <div class="ui-pad">
      <p>This list contains tool names and scopes. It carries no key, lifetime, grant limit or approval. It omits any argument restrictions. Review these separately when replacing a key. Keep it private.</p>
      ${area("Saved list to copy", "savedReads", saved)}
      <a class="ui-btn orbit-button" href="/mcp-keys/reads?org=${esc(encodeURIComponent(e.org.slug))}">Choose fixed reads</a>
    </div></details>` : "";
  return `<details id="use-read-list" class="ui-sec"><summary class="ui-pad">Use a read list</summary>
    <div class="ui-pad">
      <p>Paste up to ${MCP_READ_LIST_LIMIT} reads from the workspace tool picker, offline toolkit or a connection for the same type of caller. Use apps on this page. Never paste a key or token.</p>
      <p>Saving replaces the selection on every page, turns graph access off and keeps any scheduled end. Review the tools and scopes before saving.</p>
      ${saved ? area("Saved list to copy", "savedReads", saved) : ""}
    </div>
    <form method="post" action="/mcp-permissions" aria-label="Review a read list">
      ${hidden("org", e.org.slug)}${hidden("target", e.option.value)}${hidden("revision", String(e.selected.revision))}
      ${e.after ? hidden("after", e.after) : ""}${e.only ? hidden("app", e.only) : ""}
      ${e.apps.map(a => hidden("seen." + a.id, a.binding)).join("")}
      <div class="ui-pad">${area(principal === "person" ? "Read list for a person" : "Read list for an agent", "readList")}</div>
      <div class="ui-foot">${button("Preview read list", 'name="intent" value="read-list"')}</div>
    </form></details>`;
}

function scopeReasons(apps: ScopeDraft) {
  const required = apps.flatMap(a => a.reasons);
  const pending = required.some(r => r.pending);
  const sensitive = apps.some(a => a.actions > 0) || required.some(r =>
    ACCESS_KEY_SPEND_SCOPES.includes(r.scope) || MCP_MIXED_READ_SCOPES.includes(r.scope));
  return `<section aria-label="Required scopes"><h3>Required scopes on this page</h3>
    <p>Each scope below is required by at least one tool you selected. Check the proposed settings before saving.</p>
    ${pending ? callout("This preview includes scopes that can spend money. They remain unchecked. To save, check each required paid scope yourself or remove its tools and preview again.", "warn") : ""}
    ${sensitive ? callout("Review actions, sensitive tools and scopes that can also cover payments or other actions. The tool selection still applies.", "warn") : ""}
    ${apps.map(a => `<details class="ui-sec" open>
      <summary class="ui-pad">${esc(a.app)} · ${a.count} selected · ${a.reasons.length} required scopes</summary>
      <div class="ui-pad">
      ${a.reasons.map(r => `<p><code>${esc(r.scope)}</code> · ${r.pending ? "Check manually" : r.selected ? "Kept" : "Checked for review"}<br>
        Required by <code>${esc(a.app + "_" + r.witness)}</code>${r.count === 1 ? "" : " and " + (r.count - 1) + (r.count === 2 ? " other tool" : " other tools")}.</p>`).join("")}
      ${a.unused.length ? `<p>Unused scopes left unchecked · <code>${a.unused.map(esc).join(", ")}</code></p>` : ""}
      </div></details>`).join("")}
  </section>`;
}

function previewPanel(preview: PermissionPreview): string {
  const { changes, boundary, graphBefore, graphAfter, forgotten } = preview;
  const added = changes.flatMap(c => c.added);
  const removed = changes.flatMap(c => c.removed);
  const total = changes.reduce((sum, c) => sum + c.count, 0);
  const details = changes.map(c => {
    const line = (label: string, items: string[]) => items.length
      ? `<p>${label} <code>${items.map(esc).join(", ")}</code></p>` : "";
    const tools = (list: typeof added) => list.map(t => c.id + "_" + t.name + " (" + t.effect + (t.readTicket ? ", " + ticketNote(t.readTicket) : "") + (t.credential ? ", credential" : "") + ")");
    const diff = line("Allow", tools(c.added)) + line("Remove", tools(c.removed)) +
      line("Add scopes", c.scopesAdded) + line("Remove scopes", c.scopesRemoved);
    return diff ? `<details class="ui-sec" open><summary class="ui-pad">${esc(c.id)} · ${c.count} eligible</summary><div class="ui-pad">${diff}</div></details>` : "";
  }).join("");
  const warn = added.some(t => t.effect !== "read" || t.credential || t.areas?.includes("secrets"))
    || changes.some(c => c.scopesAdded.some(s => ACCESS_KEY_SPEND_SCOPES.includes(s)));
  return panel({
    id: "preview", label: "Preview changes", note: "Not saved",
    bodyHtml: `<div class="ui-pad" role="status">${comparisonNote(preview.comparison)}<p>On this page · ${total} eligible tools · ${added.length} added · ${removed.length} removed</p>
      ${preview.scopes ? scopeReasons(preview.scopes) : ""}
      ${preview.readList && boundary.mode === "custom" ? `${callout("Review this new list. Saving replaces the entire selection and turns graph access off. A read can reveal private data. Check the scopes even if the names look familiar.", "warn")}
        ${boundary.apps.some(a => a.scopes.some(s => MCP_MIXED_READ_SCOPES.includes(s)))
          ? callout("Some required scopes can also cover actions. Keep the exact tool selection. Check each app’s own access rules.", "warn") : ""}
        ${boundary.apps.map(a => `<p><strong>${esc(a.app)}</strong> · <code>${a.tools.map(esc).join(", ")}</code> · ${a.scopes.map(esc).join(" + ")}</p>`).join("")}` : ""}
      <p>End time · ${end(preview.endBefore)} → ${end(preview.endAfter)}</p>
      ${boundary.mode !== "off" && preview.endBefore !== undefined && (preview.endAfter ?? Infinity) > preview.endBefore
        ? callout("This extends access across all pages. Check other saved selections before saving." +
          (preview.keptElsewhere ? " Saved elsewhere · " + preview.keptElsewhere + " apps." : ""), "warn") : ""}
      <p>Workspace graph · ${graphStatus(graphBefore)} → ${graphStatus(graphAfter)}</p>
      ${graphBefore.length ? `<p>Graph before · ${esc(graphNames(graphBefore))}</p>` : ""}
      ${graphAfter.length ? `<p>Graph after · ${esc(graphNames(graphAfter))}</p>` : ""}
      ${graphAfter.some(tool => !graphBefore.includes(tool)) ? callout("Graph access includes data across apps, even unchecked ones. A brief can include record and link details even when their separate tools are off.", "warn") : ""}
      ${warn ? callout("Review new actions, paid access and sensitive data before saving.", "warn") : ""}
      ${preview.requiresBefore !== preview.requiresAfter ? callout(preview.requiresAfter
        ? "Existing and future connections without their own selection will lose product and graph access."
        : "Connections without their own selection can inherit access immediately. Check all linked clients before saving.", "warn") : ""}
      ${preview.requiresAfter && !preview.individualBlocked ? "<p>Each connection needs its own selection. The counts above show the maximum allowed by this level.</p>" : ""}
      ${preview.coverage.length ? `<h3>Current connection settings</h3>
        ${preview.coverage.map(row => `<p><strong>${esc(row.label)}</strong> · ${row.more ? "First " + row.total + " only" : row.total + " total"}
          · ${row.inheriting} inherit · ${row.custom} custom · ${row.blocked} off or expired</p>`).join("")}
        <p>A selection requirement blocks connections set to inherit. An OAuth task counts as an individual selection while its approval is active. Other limits can still apply. These counts exclude Admetos specialist sessions.</p>` : ""}
      ${preview.individualBlocked ? callout("Inherit is blocked here. Select specific tools or start with read access.", "warn")
        : boundary.mode === "inherit" ? callout("Inherit removes this restriction on tools and graph reads across all pages, including future tools.", "warn") : ""}
      ${boundary.mode === "off" ? callout("Turn off blocks all product tools and graph reads on every page.", "warn") : ""}
      ${forgotten.length ? `<p>Forget saved selections on other pages · ${forgotten.map(esc).join(", ")}</p>` : ""}
      </div>${details}`,
    footHtml: "This shows the Accounts limit for the selected target. Other connections, product roles, record permissions, policy and budgets can narrow it further. No product was contacted.",
  });
}

export function permissionsPage(e: PermissionEditor, base: string, saved: boolean, problem?: string, status = 200, preview?: PermissionPreview): Response {
  const { revision } = e.selected;
  const boundary = preview?.boundary ?? e.selected.boundary;
  const custom = boundary.mode === "custom" ? boundary : undefined;
  const blocked = e.parentRequiresSelection && !e.managesEnrollment && !e.task;
  const enrollment = e.managesEnrollment ? choices("Individual connections", [
    choice("enrollment", "allow", "Allow inheritance", "Connections without their own selection follow these limits. Stricter workspace and team rules still apply.", !boundary.requireSelection),
    choice("enrollment", "require", "Require individual selections",
      "Block product and graph access until each OAuth client and key has its own saved selection." +
      (e.option.target.kind === "workspace" ? " Agents also need an admin to select their tools." : "") +
      " This includes existing connections.", !!boundary.requireSelection),
  ].join("")) : "";
  const modes = choices("Access", [
    e.keyRequiresSelection ? "" : choice("preset", "inherit", "Inherit", blocked ? "No product or graph access until you choose a selection for this connection."
      : "Remove this tool and graph restriction. Other permission levels still apply.", boundary.mode === "inherit"),
    choice("preset", "read", "Start with read access", "Replace the entire selection with the read tools on this page and non-spending read scopes. Excludes credentials, secrets and the graph.", false),
    choice("preset", "custom", "Only selected tools", "Pick apps and tools below. Other pages keep their selections. Future tools start off.", !!custom),
    choice("preset", "off", "Turn off", "Block all product tools and workspace graph reads for this selection.", boundary.mode === "off" || (e.keyRequiresSelection && boundary.mode === "inherit")),
  ].join(""));
  const { next: positions, q, paged } = e.connections;
  const browseConnections = (more: string) => "/mcp-permissions?" + esc(new URLSearchParams({
    org: e.org.slug, ...(more ? { more, q } : {}),
  }).toString());
  const lookup = !positions.length && !q && !paged ? "" : `<div class="ui-pad">
    <form class="ui-form-row" action="/mcp-permissions" method="get">
      ${hidden("org", e.org.slug)}
      ${input({ id: "q", label: "Connection name or displayed suffix", attrs: `name="q" maxlength="80" autocomplete="off" value="${esc(q)}"` })}
      ${button("Find connection")}
      ${q || paged ? `<a class="ui-btn orbit-button" href="${browseConnections("")}">Reset list</a>` : ""}
    </form>
    <p>Never enter a token or key. Save changes before switching connections. Search and paging reset the selection to your personal limits.</p>
    ${positions.map(p => `<a class="ui-btn orbit-button" href="${browseConnections(p.value)}">${esc(p.label)}</a>`).join(" ")}
    ${q && !e.options.some(o => /^(client|key|agent|team):/.test(o.value)) ? emptyState("No matching connections.") : ""}
    </div>`;
  const pin = e.option.via?.kind === "oauth" ? e.option.via.registration : undefined;
  const registry = e.admin ? `<p><a href="/mcp-clients?org=${esc(e.org.slug)}">Manage workspace clients</a></p>` : "";
  const profile = !e.clientRules ? "" : `<p>Workspace clients · ${e.clientRules.oauth === "all" ? "All OAuth registrations" : "Reviewed OAuth registrations only"}
    · DPoP ${e.clientRules.requireDpop ? "required" : "optional"}${e.clientRules.requireOAuthTickets ? " · One-time OAuth reads only" : ""}
    · Keys ${e.clientRules.requireKeyTickets ? "require one ticket per tool" : e.clientRules.keys ? "on" : "off"} · Specialists ${e.clientRules.specialists ? "on" : "off"}
    · Agents ${!e.clientRules.agents ? "off" : e.clientRules.agentReads === "once" ? "require one ticket per tool"
      : e.clientRules.agentReads === "fixed" ? "require exact read inputs"
      : e.clientRules.agentReads === "selected" ? "require selected reads" : "on"}</p>`;
  const identity = pin ? `<details><summary>Registration for workspace review</summary>
    <p>${e.option.via?.kind === "oauth" && e.option.via.dpop ? "DPoP required" : "Bearer tokens allowed"}</p>
    <p>Compare this fingerprint with the registration your administrator is reviewing.</p>
    <p><code>${esc(pin.binding)}</code></p></details>` : "";
  const back = { href: "/connect?" + new URLSearchParams({ org: e.org.slug }), label: "AI connections" };
  const header = {
    title: "MCP permissions", answer: e.org.name + " · " + e.org.slug, stack: true, wide: true, back,
    actionHtml: '<a class="ui-btn orbit-button" href="/mcp-keys">Access keys</a>',
  };
  const controls = panel({
    id: "connection", label: "Connection",
    bodyHtml: `<details class="ui-sec"><summary class="ui-pad">Switch workspace</summary>
    <form class="ui-pad ui-form-row" action="/mcp-permissions" method="get">${select({
      id: "workspace", label: "Workspace", attrs: 'name="org"',
      optionsHtml: e.workspaces.map((w) => option(w.slug, w.name, w.id === e.org.id)).join(""),
    })}${button("Open workspace")}</form></details>${lookup}
    <form class="ui-pad ui-form-row" action="/mcp-permissions" method="get">
    ${hidden("org", e.org.slug)}${select({
      id: "target", label: "Edit permissions for", attrs: 'name="target"',
      optionsHtml: e.options.map((o) => option(o.value, o.label, o.value === e.option.value)).join(""),
    })}${button("Review access")}
    ${e.managesEnrollment ? `<p>Choose a specific client, key or agent to see eligible read tasks.</p>` : ""}</form>
    <div class="ui-pad">
      ${e.option.grantUsage && e.option.grantUsage.used >= e.option.grantUsage.limit ? callout("This key has used all its read grants.", "warn") : e.option.via ? `<p><a class="ui-btn orbit-button" href="${esc(limitsUrl(e.org.slug, e.option.value))}">View current access</a></p>` : ""}
      <details class="permission-info"><summary>Server and client rules</summary>
        <p><code dir="ltr">${esc(mcpAddress(e.org.slug, base))}</code></p>
        ${profile}${registry}${identity}
        <p><a href="${esc(connectionsUrl(e.org.slug))}">Your OAuth connections</a></p>
      </details>
      ${e.option.target.kind === "client" ? disconnectButton(e.org.slug, e.option.value) : ""}
      ${e.parentSafety ? callout("A higher level has a safety limit · " + safetyName(e.parentSafety), "warn") : ""}
      ${e.parentApproval ? callout("Higher level approvals · " + approvalLabel(e.parentApproval), "warn") : ""}
      ${e.parentInputs ? callout("Higher levels restrict inputs for some changes. The smallest maximum and shared choices apply.") : ""}
      ${e.parentReview ? callout("A higher level requires a matching preview for changes.", "warn") : ""}
      ${e.option.fixedRead ? "" : `
        <div class="permission-guard">
          <h3>Safety limit</h3>
          <p>${safetyName(e.selected.boundary.safety)} · ${approvalLabel(e.selected.boundary.changeApproval)}</p>
          <p>${e.selected.boundary.requireChangeReview || e.selected.boundary.changeApproval ? "Changes require a matching preview." :
            e.selected.boundary.inputLimits ? "Apps with input limits require a matching preview." : "No additional review required here."}</p>
          <a class="ui-btn orbit-button" href="${esc(safetyUrl(e.org.slug, e.option.value))}">Pause or limit access</a>
        </div>
        <div class="permission-guard">
          <h3>Input limits <span class="ui-count">${mcpInputRuleCount(e.selected.boundary.inputLimits)}</span></h3>
          <p>Set maximums or allowed values per call, including research costs.</p>
          <a class="ui-btn orbit-button" href="${esc(inputsUrl(e.org.slug, e.option.value))}">Limit change inputs</a>
          ${e.selected.boundary.inputLimits ? `<p><a href="${esc(inputsUrl(e.org.slug, e.option.value, { saved: "1" }))}">Review saved limits</a></p>` : ""}
        </div>`}
      ${e.task ? taskReview(e) : e.option.firstReads === "retained" ? callout("The first read limit also applies to this connection. You can reduce access here. More tools or a later deadline require a new sign-in review. Check View current access after saving.") :
        e.option.firstReads === "earlier" ? callout("Grants from the first read review keep the original list and deadline. New sign-ins follow your current choices.") : ""}
      ${e.option.via?.kind === "agent" ? `<p>Agent credentials · ${agentChoice(e.selected.boundary.agentReads)}</p>
        <a class="ui-btn orbit-button" href="${esc(safetyUrl(e.org.slug, e.option.value) + "#agent-credentials")}">Set agent credentials</a>` : ""}
      ${e.option.via?.kind === "agent" && e.clientRules?.agents !== false && (e.clientRules?.agentReads || e.selected.boundary.agentReads)
        ? callout("General agent tokens are blocked. Only eligible reads selected by Govern can run. Broader choices saved here can take effect if the credential rules are relaxed. Use View current access to check the eligible reads.", "warn")
        : e.missingTickets ? callout(e.option.via?.kind === "key"
          ? "This workspace requires a fixed read key with one ticket per selected tool. Editing this key cannot meet that requirement."
          : "This workspace requires one-time OAuth reads. Check which sessions would be affected before disconnecting and reviewing a new task.", "warn")
        : e.deniedClient ? callout("Workspace client rules block this connection. You can prepare selections and preview what they would allow if the connection is admitted. Product and graph access stay off until then.", "warn") : ""}
    </div>`,
  });
  if (e.option.fixedRead) {
    const spent = e.option.grantUsage?.spent;
    const selection = e.selected.boundary;
    const tickets = spent && selection.mode === "custom" && selection.oncePerTool
      ? ticketList(mcpReadInputNames(selection.apps), spent)
      : "";
    const fixed = panel({
      id: "permissions", label: "Fixed read key", note: "Revision " + revision,
      bodyHtml: callout("This key’s read list is fixed. Revoke and replace the key to change the list or grant limit.") +
        (e.selected.boundary.mode === "custom" && e.selected.boundary.fixedReadInputs ?
          callout("Only the reviewed arguments can be used. Accounts stores fingerprints. Keep your original selection for private verification.") : "") +
        (e.option.grantUsage ? callout(`${e.option.grantUsage.used} of ${e.option.grantUsage.limit} lifetime read grants used. A grant counts even if delivery fails.`) : "") +
        (selection.mode === "custom" && selection.fixedReadInputs?.issueTogether ? callout(togetherNotice, "warn") : "") +
        (tickets ? `<div class="ui-pad"><h3>One ticket per selected tool</h3>
          <p>At page load. Issued tickets may have been spent without delivery. An unused ticket still needs current access.</p>
          <ul class="ui-list">${tickets}</ul></div>` : "") +
        receiptForm(e.org.slug, e.option.value, e.selected, e.admin) + readListForm(e),
    });
    return page("MCP permissions", view({
      ...header,
      bodyHtml: `<div class="permission-layout">${controls}${fixed}</div>`,
    }), status, { layout: "console" });
  }
  const grant = new Map(custom?.apps.map((a) => [a.app, a]));
  const manual = new Set(preview?.scopes?.flatMap(a => a.reasons.filter(r => r.pending).map(r => a.app + "/" + r.scope)));
  const available = new Map(e.apps.map((a) => [a.id, a.binding]));
  const changed = [...grant].filter(([id, g]) => available.has(id) && available.get(id) !== g.binding);
  // Compile a previewed read preset to explicit checkboxes. Retain previous
  // off-page removals as checked fields so a subsequent save agrees.
  const elsewhere = (e.selected.boundary.mode === "custom" ? e.selected.boundary.apps : []).filter(g => !available.has(g.app));
  const removed = new Set(preview?.forgotten);
  const offPage = !elsewhere.length ? "" : `<details class="ui-sec">
    <summary class="ui-pad">Saved elsewhere · ${elsewhere.length} apps</summary>
    <p>These selections may include inactive apps. To forget a saved selection, check it here and save with “Only selected tools”.</p>
    ${choices("Remove saved selections", elsewhere.map(g => choice("remove", g.app, g.app, g.tools.length + " tools", removed.has(g.app))).join(""))}
  </details>`;
  const nav = (pos: string) => "/mcp-permissions?" + esc(new URLSearchParams({
    org: e.org.slug, target: e.option.value, ...(pos ? { after: pos } : {}),
  }).toString());
  const pagedApps = e.next || e.after || e.only;
  const browse = e.apps.length ? `<nav aria-label="Jump to an app" class="permission-jump">
      ${e.apps.map((a,i) => `<a href="#permitted-app-${i}">${esc(a.name)} <span>${a.tools.length}</span></a>`).join("")}
    </nav>` : "";
  const pages = !pagedApps ? "" : panel({
    id: "browse", label: "More apps", note: grant.size + " saved",
    bodyHtml: `<div class="ui-pad"><p>Save changes before switching pages. The access mode and graph settings apply to this entire connection.</p>
      <div class="account-choices">
        ${e.after || e.only ? `<a href="${nav("")}">First apps</a>` : ""}
        ${e.next ? `<a href="${nav(e.next)}">Next apps</a>` : ""}
      </div></div>
      <details class="ui-sec"><summary class="ui-pad">Find by app ID</summary>
        <form class="ui-pad ui-form-row" method="get" action="/mcp-permissions">
          ${hidden("org", e.org.slug)}${hidden("target", e.option.value)}
          ${input({ id: "app", label: "App ID", attrs: `name="app" maxlength="40" autocomplete="off" placeholder="drive" value="${esc(e.only ?? "")}"` })}
          ${button("Find app")}
        </form>
      </details>`,
  });
  const products = e.apps.map((app, index) => {
    const old = grant.get(app.id);
    const active = old?.binding === app.binding ? old : undefined;
    const tools = app.tools.map((t) => {
      const detail = [t.effect, ticketNote(t.readTicket), ...(t.areas ?? []), ...(t.access ? ["Requires " + t.access.scopes.join(" + "), t.access.principals.map(p => p === "person" && t.access?.personRoles ? t.access.personRoles.join(" or ") : p).join(" or ")] : []), t.credential ? "Returns a credential" : ""].filter(Boolean).join(" · ");
      const irreversible = t.irreversible || t.effect === "destructive" || t.effect === "external";
      const words = t.name.replaceAll("_", " ");
      const label = toolTitle(app.id + "_" + t.name, t.effect) ?? words.slice(0, 1).toUpperCase() + words.slice(1);
      return choice("tool", app.id + "_" + t.name, label, app.id + "_" + t.name + " · " + detail, active?.tools.includes(t.name) ?? false, irreversible ? "Irreversible" : "");
    });
    const scopes = app.scopes.map((s) => choice("scope", app.id + "/" + s, s, SCOPES[s],
      !!active?.scopes.includes(s) && !manual.has(app.id + "/" + s),
      ACCESS_KEY_SPEND_SCOPES.includes(s) ? "Can spend" : MCP_MIXED_READ_SCOPES.includes(s) ? "Also covers actions" : ""));
    return `<details class="ui-sec"${active ? " open" : ""}>
      <summary class="ui-pad">${esc(app.name)} <span class="ui-count">${app.tools.length} available</span></summary>
      <div class="permission-options" id="permitted-app-${index}" tabindex="-1">
      ${hidden("binding." + app.id, app.binding)}
      ${tools.length ? choices("Tools", tools.join("")) + choices("Scopes", scopes.join("")) : emptyState("No pinned tools. Ask a workspace admin to review this app.")}</div>
    </details>`;
  });
  const who = e.option.target.kind;
  const warning = who === "workspace" ? callout("This change applies to every person, agent and key in this workspace.", "warn") :
    who === "team" ? callout("These limits apply to current and future team members, including their keys and specialist sessions. All team limits apply together. Leaving or deleting a team can restore access. Keep this selection under 64 KiB.", "warn") :
    who === "agent" ? callout("This change applies to the selected agent across its MCP connections.", "warn") : "";
  // The safety limit hides graph access at runtime. Still show the saved
  // choices in this editor so an ordinary save does not discard them.
  const checked = custom ? mcpGraphSelection({ ...custom, safety: undefined }) : [];
  const graph = (checked.some(tool => !e.graphTools.includes(tool))
    ? callout("Some saved graph reads are no longer available. Saving custom access removes those choices.", "warn") : "") +
    (e.graphTools.length ? callout("Graph reads can include data from apps left unchecked. Each tool works independently. Leave all graph tools off to limit access to selected apps. Requires events:read.", "warn") +
      choices("Shared workspace data", e.graphTools.map(tool =>
        choice("graph", tool, graphLabels[tool].title, graphLabels[tool].detail + " " + tool, checked.includes(tool))
      ).join("")) : "");
  const edit = panel({
    id: "permissions", label: e.option.label, note: "Revision " + revision,
    bodyHtml: `${warning}${e.inherited ? callout("Some choices are limited by a higher level. Your settings can only narrow access.") : ""}
      ${boundary.safety ? callout("Safety limit · " + safetyName(boundary.safety) + ". Saving edits changes what may become available when the limit is lifted.", "warn") : ""}
      ${e.teamLimits.length ? callout("Your team limits also apply · " + e.teamLimits.map(t => esc(t.name)).join(", ")) : ""}
      ${e.option.value.startsWith("specialists:") ? callout("These limits apply to specialists you summon from your Admetos dock in this workspace. They can only read context while your dock session and grant are active.") : ""}
      ${changed.length ? callout("A saved app changed or is unavailable. Its old selection is inactive. Review it before saving again.", "warn") : ""}
      ${preview ? "" : startFromTask(e) + readListForm(e) + receiptForm(e.org.slug, e.option.value, e.selected, e.admin)}
      <form method="post" action="/mcp-permissions" aria-label="Set MCP permissions">
        ${hidden("org", e.org.slug)}${hidden("target", e.option.value)}${hidden("revision", String(revision))}
        ${e.after ? hidden("after", e.after) : ""}${e.only ? hidden("app", e.only) : ""}
        ${e.keyRequiresSelection ? callout("This key always needs its own selection. Keep access off or choose tools within the scopes it was created with.") : ""}
        ${e.parentRequiresSelection ? callout(e.task
          ? "A higher level requires an individual selection. The ticket review supplies one for this task only."
          : "A higher level requires a separate selection for each connection. Inheriting alone gives a connection no product or graph access.", "warn") : ""}
        ${modes}
        <fieldset class="ui-sec ui-custom"><legend class="ui-sec-h">Apps and tools</legend>
          <p>Open an app, select tools and preview the scopes they need. Existing approvals and budgets still apply.</p>
          ${browse}
          ${products.join("") || emptyState("No eligible apps in this view.")}${offPage}${graph}
          ${e.apps.some(a => a.tools.length) ? `<div class="ui-pad">
            <p>Use just the scopes needed by the selected tools on this page. Paid scopes need your own check. Review the graph and other saved pages separately.</p>
            ${button("Preview required scopes", 'name="intent" value="minimum"')}
          </div>` : ""}
        </fieldset>
        ${enrollment}
        <div class="permission-deadline">${deadline(e, boundary.mode === "off" ? undefined : boundary.expiresAt)}</div>
        <div class="ui-foot">${button("Preview changes", 'name="intent" value="preview"')}${button("Save permissions", 'name="intent" value="save" data-primary')}</div>
      </form>`,
  });
  return page("MCP permissions", view({
    ...header,
    bodyHtml: (problem ? callout(esc(problem), "bad") : saved ? notice("Permissions saved. Changes apply to the next request.") : "") +
      `<div class="permission-layout">${controls}<div>${preview ? previewPanel(preview) : ""}${edit}${pages}</div></div>`,
  }), status, { layout: "console" });
}
