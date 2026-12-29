import { MCP_MIXED_READ_SCOPES, MCP_READ_LIST_APPS, MCP_READ_LIST_BYTES } from "@admetos/contracts";
import { esc } from "./pages.js";
import type { ReadMenu } from "./mcp-read-review.js";

export function ticketNote(ticket: "single-use" | "fixed-single-use" | undefined) {
  return ticket === "fixed-single-use" ? "Requires a grant limit and exact arguments" :
    ticket === "single-use" ? "Requires a grant limit" : "";
}

export function readOptions(apps: ReadMenu["apps"]) {
  return apps.map(app => `<details class="ui-sec">
    <summary class="ui-pad">${esc(app.name)} · ${app.tools.length} available</summary>
    <ul class="ui-choices" role="list" data-cols>
      ${app.tools.map(t => `<li><label class="ui-choice ui-consent rounded-control" data-control>
        <input type="checkbox" name="choice" value="${esc([t.name, ...t.scopes].join(" "))}">
        <span class="ui-row-main"><span class="ui-row-title">${esc(t.name)}</span>
        <span class="ui-row-meta">${esc(t.scopes.join(" + "))}${t.readTicket ? " · " + ticketNote(t.readTicket) : ""}${t.scopes.some(s => MCP_MIXED_READ_SCOPES.includes(s)) ? " · Scope also covers actions" : ""}</span></span>
      </label></li>`).join("")}
    </ul></details>`).join("");
}

export function readListField() {
  return `<details class="ui-sec"><summary class="ui-pad">Use a read list instead</summary>
      <div class="ui-pad"><p>Use a person’s list from the Admetos toolkit or a saved connection, across up to ${MCP_READ_LIST_APPS} apps. Leave the checkboxes above empty. Never paste a key or token.</p>
      <span class="ui-field"><label class="ui-label" for="read-list">Read list for a person</label>
      <textarea class="ui-input rounded-control" name="readList" id="read-list" maxlength="${MCP_READ_LIST_BYTES}" spellcheck="false" autocomplete="off" autocapitalize="off" rows="5"
        placeholder="admetos.read-list/v1 person&#10;drive_list_files drive:read"></textarea></span></div>
      </details>`;
}
