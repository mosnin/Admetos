import { MCP_READ_GRANT_MAX, MCP_MIXED_READ_SCOPES, MCP_READ_LIST_LIMIT,
  MCP_FIXED_INPUT_BYTES, MCP_FIXED_INPUT_TOOLS } from "@admetos/contracts";
import { ACCESS_KEY_NAME_MAX } from "./access-keys.js";
import { READ_KEY_MINUTES, type FixedReadChoices, type FixedReadReview } from "./mcp-fixed-read.js";
import { readListField, readOptions, togetherChoice, togetherNotice } from "./mcp-read-fields.js";
import { esc, hidden, page } from "./pages.js";
import { button, callout, emptyState, input, panel, select, stateWord, view } from "./ui.js";

const path = "/mcp-keys/reads";
const back = { href: "/mcp-keys", label: "Access keys" };
const utc = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace("T", " ") + " UTC";
const warn = "Only the listed reads can run. Graph reads and product actions stay off. Revoke and replace this key to change its list.";

export function readKeyUnavailablePage() {
  return page("Review your keys", view({
    title: "Review your keys", answer: "We couldn’t confirm this request.", back, stack: true,
    bodyHtml: callout("Check your access keys. If the new key appears and you haven’t saved it, revoke it before starting again.", "warn"),
  }), 503, { layout: "console" });
}

function duration(minutes: number) {
  if (minutes < 60) return minutes + " minutes";
  if (minutes < 1440) return (minutes / 60) + (minutes === 60 ? " hour" : " hours");
  return (minutes / 1440) + (minutes === 1440 ? " day" : " days");
}

export function readKeyChoicesPage(e: FixedReadChoices) {
  const { org } = e;
  const nav = (after?: string) => esc(path + "?" + new URLSearchParams({ org: org.slug, ...(after ? { after } : {}) }));
  const workspace = panel({
    id: "workspace", label: "Workspace",
    bodyHtml: `<form method="get" class="ui-pad ui-form-row" action="${path}">
      ${select({ id: "read-org", label: "Choose workspace", attrs: 'name="org"',
        optionsHtml: e.workspaces.map(w => `<option value="${esc(w.slug)}"${org.id === w.id ? " selected" : ""}>${esc(w.name)} · ${esc(w.slug)}</option>`).join(""),
      })}
      ${button("Show available reads")}
    </form>`,
  });
  const choices = readOptions(e.apps);
  const details = panel({
    id: "create", label: "Choose reads",
    bodyHtml: `${callout(warn)}<form method="post" action="${path}" aria-label="Prepare a fixed read key">
      ${hidden("org", org.slug)}
      <div class="ui-pad ui-form-row">
        ${input({ id: "read-name", label: "Key name", attrs: `name="name" required maxlength="${ACCESS_KEY_NAME_MAX}" autocomplete="off"` })}
        ${select({ id: "read-time", label: "Maximum lifetime", attrs: 'name="minutes"',
          optionsHtml: READ_KEY_MINUTES.map(v => `<option value="${v}"${v === 60 ? " selected" : ""}>${duration(v)}</option>`).join(""),
        })}
      </div>
      <div class="ui-pad">
        ${e.keyTickets ? hidden("oncePerTool", "yes") +
          callout("This workspace requires one ticket per selected tool and exact arguments. Even a failed read can spend a ticket.", "warn") : `
        ${input({ id: "read-grants", label: "Lifetime read grants (optional)",
          attrs: `name="readGrantLimit" inputmode="numeric" pattern="([1-9][0-9]{0,3}|${MCP_READ_GRANT_MAX})" maxlength="5" autocomplete="off" aria-describedby="grant-help"` })}
        <p id="grant-help">Choose 1 to ${MCP_READ_GRANT_MAX.toLocaleString("en-US")} grants across all tools, or leave blank to skip a shared limit. Each authorized read uses one grant, even if delivery fails. Checking available tools uses none.</p>
        <label class="ui-choice rounded-control" data-control>
          <input type="checkbox" name="oncePerTool" value="yes">
          <span class="ui-row-main"><span class="ui-row-title">One ticket per selected tool</span>
          <span class="ui-row-meta">Use each read at most once. Leave the shared limit blank and provide exact arguments for every tool below. Up to ${MCP_FIXED_INPUT_TOOLS} tools.</span></span>
        </label>
        <p>Leave both settings empty for no count limit.</p>`}
        ${togetherChoice(!e.keyTickets)}
      </div>
      <p class="ui-pad">Select up to ${e.keyTickets ? MCP_FIXED_INPUT_TOOLS : MCP_READ_LIST_LIMIT} tools on this page or paste a read list below. A read can expose private information. Only include data this host may receive.</p>
      ${choices || emptyState("No eligible reads on this page. Review workspace client rules, personal limits and app access.")}
      ${e.after || e.next ? `<div class="ui-pad">Switching pages clears unsaved choices. A pasted list can cover several pages.
        ${e.after ? `<a class="ui-btn rounded-control" href="${nav()}">First apps</a>` : ""}
        ${e.next ? `<a class="ui-btn rounded-control" href="${nav(e.next)}">Next apps</a>` : ""}</div>` : ""}
      ${readListField()}
      <details class="ui-sec"${e.keyTickets ? " open" : ""}><summary class="ui-pad">Restrict the arguments for every read</summary>
      <div class="ui-pad">
        <p>${e.keyTickets ? "Required." : "Optional."} For up to ${MCP_FIXED_INPUT_TOOLS} selected reads, enter one JSON object with a complete set of arguments for each tool. Omitted and extra arguments will differ.${e.keyTickets ? "" : " Leave blank to let the host choose arguments."}</p>
        <p>Use short selectors such as a file ID and byte limit. Never enter credentials or confidential text. Keep the original arguments privately. Accounts will retain fingerprints for matching.</p>
        <span class="ui-field"><label class="ui-label" for="read-inputs">Exact read arguments</label>
        <textarea class="ui-input rounded-control" name="readInputs" id="read-inputs"${e.keyTickets ? " required" : ""} maxlength="${MCP_FIXED_INPUT_BYTES}" spellcheck="false" autocomplete="off" autocapitalize="off" rows="5"
          placeholder='{"drive_list_files":{"space":"workspace"}}'></textarea></span>
        <p>Use ordinary JSON, whole numbers and direct text, up to 8 KiB. Include every selected tool, even if its arguments are <code>{}</code>. Check required fields with the host first.</p>
      </div></details>
      <div class="ui-foot">${button("Preview fixed read key", 'name="intent" value="preview" data-primary')}</div>
    </form>`,
  });
  return page("Fixed read key", view({
    title: "Fixed read key", answer: org.name, back, stack: true, bodyHtml: workspace + details,
  }), 200, { layout: "console" });
}

export function readKeyReviewPage(r: FixedReadReview) {
  const total = r.apps.reduce((sum, a) => sum + a.tools.length, 0);
  const tools = r.apps.map(a => `<div class="ui-pad">
    <h3>${esc(a.app)}</h3><p>Required scopes · <code>${esc(a.scopes.join(" + "))}</code></p>
    <ul>${a.tools.map(t => `<li><code>${esc(a.app + "_" + t)}</code></li>`).join("")}</ul>
  </div>`).join("");
  const summary = panel({
    id: "review", label: r.name, note: "Preview",
    bodyHtml: `<div class="ui-pad">
        <p>Workspace · <strong>${esc(r.workspace)}</strong> · ${esc(r.slug)}</p>
        <p>Expires · <strong>${utc(r.expiresAt)}</strong></p>
        <p>The lifetime starts at preview. Earlier workspace, team or personal limits shorten the key’s lifetime.</p>
        <p>Lifetime read grants · <strong>${r.readGrantLimit ?? "No count limit"}</strong></p>
        ${r.issueTogether ? callout(togetherNotice, "warn") : ""}
        ${r.oncePerTool ? callout("One ticket per selected tool. Each tool can use only its own ticket. A failed read can spend it. Do not retry without checking the audit.") : ""}
        ${r.readGrantLimit ? "<p>Each approved tool read consumes one grant before delivery. A group can use several and may finish only in part. Failures consume any grants already issued. The count does not limit rows or bytes.</p>" : ""}
        ${stateWord("Graph off", "neutral")}
      </div>${tools}
      ${r.displayedInputs ? `<div class="ui-pad">
        <h3>Only these arguments</h3>
        <p>Review every value. The same request can return different records over time. A product may refuse invalid arguments.</p>
        <span class="ui-field"><label class="ui-label" for="review-inputs">Approved JSON</label>
        <textarea id="review-inputs" class="ui-input rounded-control" rows="8" readonly autocomplete="off" spellcheck="false" dir="ltr">${esc(r.displayedInputs)}</textarea></span>
      </div>` : callout("The host can choose arguments for the selected reads.")}
      ${r.scopes.some(s => MCP_MIXED_READ_SCOPES.includes(s))
        ? callout("Some scopes can also cover actions. This key stays restricted to the exact reads above.", "warn") : ""}
      ${callout(warn, "warn")}
      <form method="post" action="${path}" aria-label="Confirm a fixed read key">
        ${hidden("name", r.name)}${hidden("org", r.slug)}${hidden("minutes", String(r.minutes))}
        ${r.oncePerTool ? hidden("oncePerTool", "yes") : r.readGrantLimit ? hidden("readGrantLimit", String(r.readGrantLimit)) : ""}
        ${r.inputReview ? hidden("inputReview", r.inputReview) : ""}
        ${r.issueTogether ? hidden("issueTogether", "yes") : ""}
        ${hidden("readList", r.readList)}${hidden("id", r.id)}${hidden("start", String(r.start))}${hidden("stamp", r.stamp)}
        <div class="ui-pad"><label class="ui-choice ui-consent rounded-control" data-control>
          <input type="checkbox" required name="confirm" value="yes"><span class="ui-row-main">
          <span class="ui-row-title">I reviewed these reads${r.inputReview ? ", their exact arguments" : ""} and the expiry${r.issueTogether ? " and require all tickets together" : r.oncePerTool ? " and accept one ticket per tool" : r.readGrantLimit ? " and accept the grant limit" : ""}</span>
          <span class="ui-row-meta">Anyone with the key can attempt these reads. Store it in the host’s secret manager.</span></span></label></div>
        <div class="ui-foot">${button("Create fixed read key", 'name="intent" value="issue" data-primary')}
          <a class="ui-btn rounded-control" href="${esc(path + "?org=" + encodeURIComponent(r.slug))}">Start over</a></div>
      </form>`,
    footHtml: "Confirm within five minutes. This preview creates no key and reads no product data.",
  });
  return page("Review fixed read key", view({
    title: "Review fixed read key", answer: total + (total === 1 ? " read" : " reads") + " · " + r.apps.length + (r.apps.length === 1 ? " app" : " apps"),
    back, stack: true, bodyHtml: summary,
  }), 200, { layout: "console" });
}
