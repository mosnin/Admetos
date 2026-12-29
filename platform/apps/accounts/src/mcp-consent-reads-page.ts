import { MCP_FIXED_INPUT_TOOLS, MCP_MIXED_READ_SCOPES, MCP_READ_LIST_LIMIT, SCOPES } from "@admetos/contracts";
import type { McpConsent } from "./mcp-consent.js";
import { OAUTH_READ_MINUTES, type ConsentReadPreview } from "./mcp-consent-reads.js";
import { readListField, readOptions, togetherChoice, togetherNotice } from "./mcp-read-fields.js";
import type { ReadMenu } from "./mcp-read-review.js";
import { esc, hidden, page } from "./pages.js";
import { button, callout, emptyState, panel, select, stateWord, view } from "./ui.js";

const path = "/consent/reads";
const hiddenReview = (r: McpConsent) => hidden("oauth_query", r.oauthQuery) + hidden("mcp_review", r.stamp);
const answer = (r: McpConsent) => r.workspace + " · " + r.slug;
const duration = (n: number) => n < 60 ? n + " minutes" : n < 1440
  ? n / 60 + (n === 60 ? " hour" : " hours") : n / 1440 + (n === 1440 ? " day" : " days");

export function chooseReadForm(r: McpConsent, label: string, after?: string, ticketed = false) {
  return `<form method="post" action="${path}">${hiddenReview(r)}${hidden("after", after)}
    ${ticketed ? hidden("oncePerTool", "yes") : ""}
    ${button(label, 'name="step" value="choose"')}</form>`;
}

function deny(r: McpConsent) {
  return `<form method="post" action="/consent">${hiddenReview(r)}
    ${button("Deny", 'name="accept" value="false"')}</form>`;
}

function destination(r: McpConsent) {
  return `<div class="ui-pad">
    <div class="ui-row-main"><strong class="ui-row-title">Returns to ${esc(r.returnsTo)}</strong>
      <span class="ui-row-meta">${r.returnsTo !== r.protocol ? esc(r.protocol.replace(/:$/, "").toUpperCase()) + " · " : ""}The client supplied its own name. Check the destination.</span>
    </div>
    <p>${r.dpop ? "Every request must include this client’s proof of possession (DPoP)." :
      "This client uses bearer tokens. Anyone holding a token may be able to access these reads."}</p>
    <p>Only selected product reads will be available. Shared graph access, paid tools and product actions stay off.</p>
    </div>`;
}

export function readConsentChoices(r: McpConsent, client: string, menu: ReadMenu, ticketed: boolean) {
  const options = readOptions(menu.apps);
  const title = ticketed ? "Choose one-time reads" : "Choose specific reads";
  const body = panel({
    id: "client", label: client, note: "New MCP connection",
    bodyHtml: `${destination(r)}
      <form method="post" action="${path}" aria-label="${title}">
        ${hiddenReview(r)}${ticketed ? hidden("oncePerTool", "yes") : ""}
        <div class="ui-pad">
          ${select({ id: "maximum", label: "Maximum read access", attrs: 'name="minutes"',
            optionsHtml: OAUTH_READ_MINUTES.map(n => `<option value="${n}"${n === 60 ? " selected" : ""}>${duration(n)}</option>`).join(""),
          })}
          ${r.scopes.includes("offline_access") ? `<label class="ui-choice ui-consent rounded-control" data-control>
            <input type="checkbox" name="stay" value="yes">
            <span class="ui-row-main"><span class="ui-row-title">Allow token refresh</span>
            <span class="ui-row-meta">Let this client stay signed in. Refreshing cannot extend the read access deadline.</span></span>
          </label>` : ""}
          ${ticketed ? `<p>Choose up to ${MCP_FIXED_INPUT_TOOLS} tools or paste a person’s list. Review one exact request per tool. Each ticket can be spent once, even if the response is lost. A read may reveal private information.</p>` :
            `<p>Choose up to ${MCP_READ_LIST_LIMIT} reads or paste a person’s list. The host can supply arguments. A read may reveal private information.</p>`}
        </div>
        ${options || emptyState("No eligible reads on this page. Check the host request, installations and workspace rules.")}
        ${readListField()}
        ${ticketed ? `<div class="ui-pad">
          ${togetherChoice()}
          <label class="ui-field" for="read-inputs"><span class="ui-label">Exact arguments for every read</span>
            <textarea id="read-inputs" class="ui-input rounded-control" name="readInputs" rows="6" required
              autocomplete="off" spellcheck="false" dir="ltr" aria-describedby="input-hint"></textarea></label>
          <p id="input-hint">Paste one JSON object up to 8 KiB. Use each full tool name as a key and its arguments as the value. For example, <code>{"drive_list_files":{"space":"workspace"}}</code>. Use <code>{}</code> for an empty argument object. Leave credentials out. Keep a private copy for verification.</p>
        </div>` : ""}
        <div class="ui-foot">${button("Preview read access", 'name="step" value="preview" data-primary')}</div>
      </form>
      ${menu.after || menu.next ? `<p class="ui-pad">Switching pages clears unsaved choices. Paste a list to select across pages.</p>
        <div class="ui-foot">${menu.after ? chooseReadForm(r, "First apps", undefined, ticketed) : ""}${menu.next ? chooseReadForm(r, "Next apps", menu.next, ticketed) : ""}</div>` : ""}
      <div class="ui-foot">${deny(r)}</div>`,
  });
  return page(title, view({
    title, answer: answer(r), bodyHtml: body, stack: true,
  }), 200, { layout: "console" });
}

export function readConsentReview(r: McpConsent, client: string, selection: ConsentReadPreview) {
  const { approved, readList, start, minutes, expiresAt, stay, stamp, apps } = selection;
  const until = new Date(expiresAt * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
  const body = panel({
    id: "read-review", label: client, note: "New MCP connection",
    bodyHtml: `${destination(r)}
      <div class="ui-pad">
        <strong>Read access ends by ${until}</strong>
        <p>Timing starts now. An earlier workspace, team or personal rule can shorten access. Product permissions still apply.</p>
        ${stateWord(stay ? "Refresh allowed" : "Refresh off", "neutral")}
        ${selection.issueTogether ? callout(togetherNotice, "warn") : ""}
        ${selection.inputReview ? callout("One ticket per selected tool. Every sign-in and refresh for this task shares those tickets. Failed or lost responses can spend them. Check ticket status in MCP permissions. To change the task, disconnect the client first.") :
          "<p>Applies to this client registration for your account in this workspace. You can reduce access in MCP permissions. This authorization can never exceed this list or deadline. A wider grant requires another explicit sign-in review.</p>"}
      </div>
      <div class="ui-pad">
        <h3>Selected reads · ${apps.length} ${apps.length === 1 ? "app" : "apps"}</h3>
        <p>Each line gives the full tool name followed by its required scopes. ${selection.inputReview ? "Only the reviewed arguments below are eligible." : "The host chooses the arguments."}</p>
        <label class="ui-field"><span class="ui-label">Read list for this connection</span>
          <textarea class="ui-input rounded-control" id="approved-list" rows="6" readonly spellcheck="false" autocomplete="off">${esc(readList)}</textarea>
        </label>
      </div>
      ${selection.displayedInputs ? `<div class="ui-pad">
        <label class="ui-field" for="approved-inputs"><span class="ui-label">Exact arguments</span>
          <textarea id="approved-inputs" class="ui-input rounded-control" rows="8" readonly spellcheck="false"
            autocomplete="off" dir="ltr">${esc(selection.displayedInputs)}</textarea></label>
        <p>Check every value. The product can return different records over time or refuse a request. The client must supply these values when calling the tools.</p>
      </div>` : ""}
      <div class="ui-pad"><h3>Permissions this client will receive</h3>
      <ul class="ui-choices" role="list">${approved.map(scope => `<li class="ui-row">
        <span class="ui-row-main"><span class="ui-row-title">${esc(SCOPES[scope])}</span>
        <span class="ui-row-meta">${esc(scope)}</span></span></li>`).join("")}</ul></div>
      ${approved.some(s => MCP_MIXED_READ_SCOPES.includes(s)) ?
        callout("Some scopes can also cover actions. This read grant excludes them. Review future sign-in requests carefully.", "warn") : ""}
      <form method="post" action="${path}" aria-label="Confirm read access">
        ${hiddenReview(r)}${hidden("minutes", String(minutes))}${stay ? hidden("stay", "yes") : ""}
        ${hidden("start", String(start))}${hidden("readList", readList)}${hidden("readReview", stamp)}
        ${selection.issueTogether ? hidden("issueTogether", "yes") : ""}
        ${selection.inputReview ? hidden("oncePerTool", "yes") + hidden("inputReview", selection.inputReview) : ""}
        <label class="ui-choice ui-consent rounded-control" data-control>
          <input type="checkbox" name="confirm" value="yes" required>
          <span class="ui-row-main"><span class="ui-row-title">I reviewed the client, reads, ${selection.inputReview ? "arguments, " : ""}permissions and deadline${selection.issueTogether ? " and require all tickets together" : ""}</span></span>
        </label>
        <div class="ui-foot">${button("Connect with these reads", 'name="step" value="approve" data-primary')}</div>
      </form>
      <div class="ui-foot">${deny(r)}${chooseReadForm(r, "Start over", undefined, !!selection.inputReview)}</div>`,
  });
  return page("Review read access", view({
    title: "Review read access", answer: answer(r), bodyHtml: body, stack: true,
  }), 200, { layout: "console" });
}
