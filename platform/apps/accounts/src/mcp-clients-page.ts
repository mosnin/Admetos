import { agentRequirements } from "./mcp-agent-labels.js";
import { comparisonNote, receiptForm } from "./mcp-receipt-page.js";
import { compareMcpBoundaries, type McpClientRules } from "@admetos/contracts";
import { agentMode, clientSelection, type ClientAction, type ClientCard, type ClientChange, type ClientEditor } from "./mcp-clients.js";
import type { ClientPin } from "./mcp-registration.js";
import { esc, hidden, notice, page } from "./pages.js";
import { button, callout, emptyState, panel, select, stateWord, view } from "./ui.js";

const oauth = { all: "All registrations", approved: "Reviewed registrations only" };
const keyOptions = { on: "Allow", once: "One ticket per tool only", off: "Block" };
const keyMode = (r: McpClientRules) => r.requireKeyTickets ? "once" : on(r.keys);
const modes = {
  on: "Allow general agent access", ...agentRequirements, off: "Block agents",
};
const effects = {
  on: "General agent tokens can qualify for product and graph access again. A stricter rule for one agent still applies. Review each agent’s saved permissions.",
  selected: "Agents need a short-lived read list from Govern. General agent tokens lose product and graph access. Input values may vary unless Govern fixes them.",
  fixed: "Govern must specify every read and its exact arguments. General and list-only tokens lose access. Agents cannot use the graph.",
  once: "Govern must fix the exact inputs and allow only one ticket per selected tool in each run. Even a lost response can spend it. Each new grant starts a new allowance. Agents cannot use the graph.",
  off: "All MCP agent tokens lose product and graph access, including active read grants.",
};
const on = (b: boolean) => b ? "on" : "off";
const options = (entries: Record<string, string>, value: string) => Object.entries(entries)
  .map(([id, name]) => `<option value="${esc(id)}"${id === value ? " selected" : ""}>${esc(name)}</option>`).join("");

function href(e: ClientEditor, list = e.list, after?: string) {
  return "/mcp-clients?" + esc(new URLSearchParams({ org: e.org.slug, list, ...(after ? { after } : {}) }).toString());
}
function fields(e: ClientEditor, action: ClientAction, pin?: ClientPin) {
  return hidden("org", e.org.slug) + hidden("list", e.list) + hidden("after", e.after) +
    hidden("revision", String(e.saved.revision)) + hidden("action", action) +
    hidden("id", pin?.id) + hidden("binding", pin?.binding);
}

function identity(card: ClientCard) {
  const c = card.current;
  const shown = c ? `<p>Callback origins · <bdi>${c.origins.map(esc).join(", ")}</bdi></p>
    <p>${c.callbacks} registered callback${c.callbacks === 1 ? "" : "s"} · Revision ${c.revision}</p>
    <p>${c.dpop ? "DPoP required" : "Bearer tokens allowed"}</p>
    <p>Registration fingerprint<br><code>${esc(c.pin.binding)}</code></p>
    ${c.native ? callout("This registration uses a local or native callback. Verify the installed client and device separately.", "warn") : ""}`
    : "<p>No eligible public OAuth registration to review.</p>";
  return `<p><strong><bdi>${esc(card.name)}</bdi></strong></p>${shown}`;
}

function cardView(e: ClientEditor, card: ClientCard) {
  const same = card.approved && card.current?.pin.binding === card.approved.binding;
  const approve = !same && card.current ? `<form method="post" action="/mcp-clients">
    ${fields(e, "approve", card.current.pin)}${button("Review registration", 'name="intent" value="preview"')}</form>` : "";
  const remove = card.approved ? `<form method="post" action="/mcp-clients">
    ${fields(e, "remove", card.approved)}${button("Review removal", 'name="intent" value="preview"')}</form>` : "";
  const status = same ? stateWord("Reviewed") : card.approved ? stateWord("Review inactive", "warn") : stateWord("Unreviewed");
  return `<div class="ui-sec ui-pad">${status}${identity(card)}
    ${!same && card.approved ? `<p>Previous review<br><code>${esc(card.approved.binding)}</code></p>` : ""}
    <div class="ui-form-row">${approve}${remove}</div></div>`;
}

function comparison(current: McpClientRules, proposed: McpClientRules) {
  const rows: [string, (r: McpClientRules) => string][] = [
    ["OAuth clients", r => oauth[r.oauth]],
    ["Saved reviews", r => String(r.approved.length)],
    ["Sender proof", r => r.requireDpop ? "DPoP required" : "Bearer tokens allowed"],
    ["OAuth permissions", r => r.requireOAuthTickets ? "One ticket per tool only" : "Regular consent allowed"],
    ["Access keys", r => keyOptions[keyMode(r)]],
    ["Admetos specialists", r => r.specialists ? "Allow" : "Block"],
    ["Agents", r => modes[agentMode(r)]],
  ];
  return `<div class="client-comparison">
    <div aria-hidden="true"><span></span><span>Current</span><span>Proposed</span></div>
    ${rows.map(([label, display]) => {
      const a = display(current), b = display(proposed);
      return `<div${a !== b ? " data-changed" : ""}>
        <strong>${label}${a !== b ? "<small>Changed</small>" : ""}</strong>
        <span><span class="ac-sr">Current </span>${esc(a)}</span>
        <span><span class="ac-sr">Proposed </span>${esc(b)}</span>
      </div>`;
    }).join("")}
  </div>`;
}

function ticketNotes({ rules, tickets }: ClientChange) {
  if (!tickets) return "";
  const { oauth, keys } = tickets;
  const report = (counts: NonNullable<typeof oauth>, name: string, records: string) =>
    `<p><strong>${name} · ${counts.total}</strong><br>${counts.ticketed} with one ticket per tool · ${counts.ordinary} without</p>` +
    (counts.more ? callout(`Sample only. Counts cover the first ${counts.scanned} ${records} in member and record order.`, "warn") : "");
  return (oauth ? report(oauth, "Consents for public MCP registrations", "OAuth consent records") +
    `<p>${rules.requireOAuthTickets ? "Existing approvals without tickets lose product and graph access. Disconnect and reconnect to approve a task." :
      "Consents without tickets can qualify again. Check existing consent and tool permissions before saving."}</p>` : "") +
    (keys ? report(keys, "Unexpired, unrevoked keys", "unrevoked key records") +
      `<p>${rules.requireKeyTickets ? "Only fixed read keys with one ticket per tool can qualify. This excludes shared allowances." :
        rules.keys ? "Keys without individual tickets can qualify again. Review existing keys before saving." : "No access key can qualify."}</p>` : "") +
    "<p>These counts describe credential types. A task may have ended, used its tickets or lost access under another rule.</p>";
}

function preview(e: ClientEditor, change: ClientChange) {
  const { action, pin, card, rules, impact } = change;
  const agents = change.agents;
  const reach = agents ? `<p><strong>Active agent identities · ${agents.more ? "more than " : ""}${agents.total}</strong></p>
    <p>${effects[agentMode(rules)]} The count includes agents that may already be blocked. It does not measure sessions or outstanding tickets.</p>
    <p>Direct app tokens and specialists acting through a member’s session have separate controls.</p>` : "";
  const impactNote = impact ? `<p><strong>${impact.bearer} of ${impact.more ? "the first " : ""}${impact.total} connected public OAuth registrations</strong>
    allow bearer tokens. ${rules.requireDpop ? "The proof requirement blocks these registrations, including existing sessions." :
      "Removing this requirement allows them to qualify again."}
    ${impact.more ? "More registrations exist. Review all pages before saving." : ""}
    This counts registrations with consent, including any already blocked by another rule.</p>` : "";
  const label = action === "approve" ? "Approve registration" : action === "remove" ? "Remove review" : "Save client rules";
  const warning = action === "settings"
    ? rules.oauth === "approved" ? "Unreviewed OAuth registrations lose product and graph access. This applies to existing sessions."
      : "Any eligible OAuth registration with consent can connect under the other workspace limits."
    : action === "approve" && rules.requireDpop && !card?.current?.dpop ? "This review cannot enable access. The registration still allows bearer tokens."
    : rules.oauth === "all" ? "All eligible OAuth registrations can still connect. Select reviewed registrations only to enforce the list."
    : action === "approve" ? "This admits the registration for every consenting workspace member. Other limits still apply."
    : "This stops new product and graph grants through this registration for everyone in this workspace.";
  const values = action === "settings" ? hidden("oauth", rules.oauth) + hidden("dpop", on(!!rules.requireDpop)) +
    hidden("agents", agentMode(rules)) + hidden("agentPolicy", "1") +
    hidden("ticketPolicy", "1") + hidden("oauthTickets", on(!!rules.requireOAuthTickets)) +
    hidden("keys", keyMode(rules)) + hidden("specialists", on(rules.specialists)) : "";
  return panel({
    id: "confirmation", label, note: "Not saved",
    bodyHtml: `<div class="ui-pad">${card ? identity(card) : ""}
      ${action === "remove" ? `<p>Remove this review<br><code>${esc(pin!.binding)}</code></p>` : ""}
      ${comparison(e.rules, rules)}
      ${comparisonNote(compareMcpBoundaries("workspace", e.saved.boundary, clientSelection(e, change)))}
      ${impactNote}${ticketNotes(change)}${reach}${callout(warning, "warn")}
      <p>This review expires in five minutes and applies only to this session.</p>
      <p>Already issued permits can still finish. Keep the current permissions and installation reviews in place.</p>
      <form method="post" action="/mcp-clients" class="ui-form-row">
        ${fields(e, action, pin)}${values}${hidden("confirmation", change.confirmation)}
        ${button(label, 'data-primary name="intent" value="save"')}
        <a class="ui-btn orbit-button" href="${href(e, e.list, e.after)}">Cancel</a>
      </form></div>`,
  });
}

function settings(e: ClientEditor) {
  const controls = `<div class="client-groups">
    <fieldset><legend>Apps that ask you to sign in</legend>
      ${select({ id: "oauth", attrs: 'name="oauth"', label: "OAuth clients", optionsHtml: options(oauth, e.rules.oauth) })}
      <p>Only the reviewed option enforces <a href="#registrations">the registration list</a>. Review each callback and fingerprint before switching.</p>
      ${select({ id: "dpop", attrs: 'name="dpop"', label: "OAuth sender proof", optionsHtml: options({
        off: "Allow bearer tokens", on: "Require DPoP",
      }, on(!!e.rules.requireDpop)) })}
      <p>DPoP requires a client to register for sender proofs and sign each request with its private key. Verify support before requiring it.</p>
      ${hidden("ticketPolicy", "1")}
      ${select({ id: "oauthTickets", attrs: 'name="oauthTickets"', label: "OAuth permissions", optionsHtml: options({
        off: "Allow regular consent", on: "One ticket per tool only",
      }, on(!!e.rules.requireOAuthTickets)) })}
      <p>For a new ticketed task, reconnect and approve its exact reads.</p>
    </fieldset>
    <fieldset><legend>Keys and agent access</legend>
      ${select({ id: "keys", attrs: 'name="keys"', label: "Access keys", optionsHtml: options(keyOptions, keyMode(e.rules)) })}
      <p>Anyone who holds a valid key can use it within its limits. Review keys separately from OAuth clients.</p>
      ${select({ id: "specialists", attrs: 'name="specialists"', label: "Admetos specialists",
        optionsHtml: options({ on: "Allow", off: "Block" }, on(e.rules.specialists)) })}
      <p>Specialists act through a member’s session. They have a separate control from agents.</p>
      ${hidden("agentPolicy", "1")}
      ${select({ id: "agents", attrs: 'name="agents"', label: "Agents", optionsHtml: options(modes, agentMode(e.rules)) })}
      <p>Selected reads require a list from Govern for each task. Exact inputs also lock the arguments. Both block changes and graph access, but allow repeated reads.</p>
    </fieldset>
  </div>`;
  return panel({
    id: "workspace-clients", label: "How clients connect", note: "Revision " + e.saved.revision,
    bodyHtml: `<form method="post" action="/mcp-clients" class="ui-pad">
      ${fields(e, "settings")}
      <p>These rules cover all members of this workspace. They limit new product and graph grants. Tool permissions, consent and product checks still apply.</p>
      ${controls}
      <div class="ticket-explainer">
        <strong>How one ticket per tool works</strong>
        <p>One use of each approved read, with exact arguments. A lost response can spend a ticket. Each new task needs a separate allowance. Changes and graph access stay blocked.</p>
      </div>
      ${button("Preview client rules", 'data-primary name="intent" value="preview"')}</form>`,
  });
}

function reviews(e: ClientEditor) {
  const saved = e.list === "approved";
  const nav = `<a class="ui-btn orbit-button" href="${href(e, saved ? "connected" : "approved")}">${saved ? "Connected clients" : "Saved reviews (" + e.rules.approved.length + ")"}</a>`;
  const more = e.next ? `<a class="ui-btn orbit-button" href="${href(e, e.list, e.next)}">Next registrations</a>` : "";
  const start = e.after ? `<a class="ui-btn orbit-button" href="${href(e)}">First registrations</a>` : "";
  return panel({
    id: "registrations", label: saved ? "Saved OAuth reviews" : "Connected OAuth clients",
    bodyHtml: `<div class="ui-pad"><p>Names are supplied by clients. Check every callback origin and compare the fingerprint with a trusted registration in MCP permissions. A changed callback or proof requirement needs a new review.</p>
      <div class="ui-form-row">${nav}${start}</div></div>` +
      (e.cards.map(c => cardView(e, c)).join("") || emptyState(saved ? "No saved reviews on this page." : "No OAuth registrations on this page.")),
    footHtml: more,
  });
}

export function clientRulesPage(e: ClientEditor, o: { problem?: string; status?: number; saved?: boolean; change?: ClientChange } = {}) {
  const message = o.problem ? callout(esc(o.problem), "bad") : o.saved ? notice("Workspace client rules saved.") : "";
  return page("Workspace clients", view({
    title: "Workspace clients", answer: e.org.name, stack: true, wide: !o.change,
    back: { label: "MCP permissions", href: "/mcp-permissions?org=" + encodeURIComponent(e.org.slug) + "&target=workspace" },
    toolsHtml: o.change ? "" : `<nav class="client-jumps" aria-label="Workspace controls">
      <a href="#workspace-clients">Client rules</a><a href="#registrations">Review registrations</a>
      <a href="/orgs/${esc(encodeURIComponent(e.org.slug))}/audit?kind=mcp">Access history</a>
    </nav>`,
    bodyHtml: message + (o.change ? preview(e, o.change) : settings(e) + receiptForm(e.org.slug, "workspace", e.saved, true) + reviews(e)),
  }), o.status ?? 200, { layout: "console" });
}
