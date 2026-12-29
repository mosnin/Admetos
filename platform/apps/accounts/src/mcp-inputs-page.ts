import {
  MCP_INPUT_CHOICES, MCP_INPUT_LIMIT_COUNT, mcpInputRuleCount, mcpLimitFact, type McpToolLimit,
} from "@admetos/contracts";
import type { InputEditor, InputReview } from "./mcp-inputs.js";
import { esc, hidden, notice, page } from "./pages.js";
import { button, callout, input, panel, view } from "./ui.js";

const path = "/mcp-inputs";
export const inputsUrl = (org: string, target: string, more: Record<string, string> = {}) =>
  path + "?" + new URLSearchParams({ org, target, ...more }).toString();
const link = (e: InputEditor, more: Record<string, string> = {}) => esc(inputsUrl(e.org.slug, e.option.value, more));
const identity = (e: InputEditor) => hidden("org", e.org.slug) + hidden("target", e.option.value) +
  hidden("revision", String(e.selected.revision));
const fields = (e: InputEditor, action: string, app: string, binding: string) =>
  identity(e) + hidden("step", "review") + hidden("action", action) + hidden("app", app) + hidden("binding", binding);
const values = (r: McpToolLimit) => "max" in r ? "At most " + r.max : "Only " + r.allow.join(", ");
const labels = { enum: "Exact choices", domain: "Allowed domains", count: "Maximum count", amount: "Maximum amount" };
function display(app: string, r?: McpToolLimit) {
  if (!r) return "No limit here";
  const text = values(r);
  if (app !== "research" || r.name !== "maxCostMicros" || r.type !== "amount") return text;
  // Split digits to preserve all six decimals, even at Number.MAX_SAFE_INTEGER.
  const digits = String(r.max).padStart(7, "0");
  const dollars = (digits.slice(0, -6) + "." + digits.slice(-6)).replace(/\.?0+$/, "");
  return text + " micro-dollars (US$" + dollars + ") per call";
}
const detail = (app: string, r: McpToolLimit) => `<span class="ui-row-title">${esc(r.tool)} · ${esc(r.name)}</span>
  <span>${esc(display(app, r))}</span>`;
const impact = "Every change in this app will need a matching preview. Agents can request previews. To require a person’s approval, set an approval minimum too.";
const version = "Direct actions, credential tools and automatic undo will be unavailable. Changes to endpoints, scopes or tools can block the whole app, including reads, until you review its limits again.";

function savedRules(e: InputEditor) {
  const saved = e.selected.boundary.inputLimits;
  const entries = e.requested ? saved?.filter(r => r.app === e.requested) : saved;
  const count = mcpInputRuleCount(saved);
  return panel({
    id: "rules", label: e.requested ? "Saved here · " + e.requested : "Saved here", note: count + " of " + MCP_INPUT_LIMIT_COUNT + " across all apps",
    bodyHtml: entries?.length ? entries.map(row => `<div class="ui-pad">
      ${e.requested ? "" : `<h3><a href="${link(e, { app: row.app })}">${esc(row.app)}</a></h3>`}
      ${row.rules.map(rule => `<form method="post" action="${path}" class="ui-form-row">
        ${fields(e, "remove", row.app, row.binding)}${hidden("tool", rule.tool)}${hidden("fact", rule.name)}
        <span class="ui-row-main">${detail(row.app, rule)}</span>
        ${button("Review removal", `aria-label="Review removal · ${esc(row.app)} · ${esc(rule.tool)} · ${esc(rule.name)}"`)}
      </form>`).join("")}
      ${row.rules.length > 1 ? `<form method="post" action="${path}">${fields(e, "clear", row.app, row.binding)}
        ${button("Review removal of all limits for " + row.app)}</form>` : ""}
    </div>`).join("") : '<div class="ui-pad">No limits saved here. Other levels may still restrict changes.</div>',
  });
}

function checkbox(key: string, entry: string, note?: string) {
  return `<li><label class="ui-choice ui-consent rounded-control" data-control>
    <input type="checkbox" name="${key}" value="${esc(entry)}">
    <span class="ui-row-main"><span class="ui-row-title">${esc(entry)}</span>
    ${note ? `<span class="ui-row-meta">${esc(note)}</span>` : ""}</span></label></li>`;
}

function groupForm(e: InputEditor, g: InputEditor["groups"][number], index: number) {
  const app = e.current!;
  const micros = app.id === "research" && g.argument === "maxCostMicros" && g.type === "amount";
  const hint = micros ? "Micro-dollars per call. 1,000,000 is one US dollar. This cap does not track total spending."
    : g.type === "domain" ? "Exact lowercase domains only. Enter up to " + MCP_INPUT_CHOICES + " separated by commas. Subdomains need their own entry."
    : g.type === "enum" ? "Choose up to " + MCP_INPUT_CHOICES + " exact values. An agent must supply one even if the product has a default."
    : "Enter a whole number of zero or more in the app’s units. The app may require a higher minimum.";
  const id = "field-" + index;
  const inputs = g.type === "enum" ? `<fieldset class="ui-sec"><legend class="ui-sec-h">Allowed values</legend>
    <ul class="ui-choices" role="list" data-cols>${g.values!.map(v => checkbox("allow", v)).join("")}</ul></fieldset>` :
    g.type === "domain" ? input({ id: id + "-value", label: "Permitted domains",
      attrs: 'name="domains" type="text" required maxlength="2048" autocomplete="off" autocapitalize="none" spellcheck="false" placeholder="example.org, research.example.org"' }) :
    input({ id: id + "-value", label: micros ? "Maximum micro-dollars" : "Maximum per call",
      attrs: 'name="max" type="text" inputmode="numeric" required pattern="0|[1-9][0-9]{0,15}" maxlength="16" autocomplete="off"' });
  return panel({
    id, label: g.argument, note: labels[g.type],
    bodyHtml: `<form action="${path}" method="post" aria-label="Set ${esc(g.argument)} · ${index + 1}">
      ${fields(e, "set", app.id, app.binding)}${hidden("page", String(e.page))}${hidden("fact", g.fact)}
      <fieldset class="ui-sec"><legend class="ui-sec-h">Choose tools${g.fact === g.argument ? "" : " · " + esc(g.fact)}</legend>
        <ul class="ui-choices" role="list" data-cols>${g.tools.map(t => {
          const saved = e.previous?.rules.find(r => r.tool === t.name && r.name === g.fact);
          return checkbox("tool", t.name, t.effect + (saved ? " · " + display(app.id, saved) : ""));
        }).join("")}</ul></fieldset>
      <div class="ui-pad"><p>${hint}</p>${inputs}
        <p>Only checked tools will change. Each call will need this field.</p>
        <div>${button("Review limit", "data-primary")}</div></div>
    </form>`,
  });
}

function catalog(e: InputEditor): string {
  if (!e.products) return "";
  if (e.requested) {
    const app = e.current;
    if (!app) return callout("No eligible fields are currently available for this app. You can still review and remove your saved limits.", "warn");
    if (e.stale) return callout("The saved version no longer matches. Access to this app is blocked. Check all of its saved limits before continuing.", "warn") +
      (e.renewable ? `<form method="post" action="${path}">${fields(e, "renew", app.id, app.binding)}
        ${button("Review all limits for the new version")}</form>` :
      callout("Some rules cannot be matched to fields you can see. Review them with a workspace admin before removing them."));
    const nav = (n: number, label: string) => `<a href="${link(e, { app: app.id, page: String(n) })}">${label}</a>`;
    return e.groups.map((g, i) => groupForm(e, g, i)).join("") +
      (e.page > 1 || e.more ? `<div class="ui-form-row">${e.page > 1 ? nav(e.page - 1, "Previous fields") : ""}${e.more ? nav(e.page + 1, "More fields") : ""}</div>` : "");
  }
  return panel({
    id: "apps", label: "Choose an app", note: "Eligible changes",
    bodyHtml: `<div class="ui-pad"><p>Set a maximum or allow specific values. Other permissions may still block a tool.</p>
      ${e.products.length ? `<div class="ui-form-row">${e.products.map(a =>
        `<a class="ui-btn rounded-control" href="${link(e, { app: a.id })}">${esc(a.name)} · ${esc(a.id)}</a>`).join("")}</div>` :
        "<p>No eligible apps on this page.</p>"}
      ${e.next ? `<p><a href="${link(e, { after: e.next })}">More apps</a></p>` : ""}</div>`,
  });
}

function differences(e: InputEditor, review: InputReview) {
  const keyed = (rules: McpToolLimit[] = []) => new Map(rules.map(r => [JSON.stringify([r.tool, r.name]), r]));
  const before = keyed(e.previous?.rules), after = keyed(review.update?.rules);
  const renew = review.action === "renew";
  const unchanged: McpToolLimit[] = [];
  const changes = new Map<string, { field: string; from: string; to: string; tools: string[] }>();
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const old = before.get(key), next = after.get(key);
    const rule = (old ?? next)!;
    const from = display(review.app, old), to = display(review.app, next);
    if (!renew && from === to) {
      unchanged.push(rule);
      continue;
    }
    const tool = e.current?.tools.find(t => t.name === rule.tool);
    const argument = tool && mcpLimitFact(tool, rule.name)?.argument;
    const field = argument && argument !== rule.name ? argument + " · " + rule.name : rule.name;
    const group = JSON.stringify([field, rule.type, from, to]);
    const change = changes.get(group) ?? { field, from, to, tools: [] as string[] };
    change.tools.push(rule.tool);
    changes.set(group, change);
  }
  return [...changes.values()].map(({ field, from, to, tools }) => `<div class="ui-input-review">
    <h3>${esc(field)}</h3>
    ${renew ? "" : `<span class="ui-row-meta">Before · ${esc(from)}</span>`}
    <strong>${renew ? "Keep" : "After"} · ${esc(to)}</strong>
    <ul>${tools.map(t => `<li>${esc(t)}</li>`).join("")}</ul>
  </div>`).join("") + (unchanged.length ? `<details><summary>Unchanged limits · ${unchanged.length}</summary>
    <ul>${unchanged.map(r => `<li><span class="ui-row-main">${detail(review.app, r)}</span></li>`).join("")}</ul></details>` : "");
}

function versionInfo(e: InputEditor, review: InputReview) {
  const app = e.current;
  if (!app?.endpoint) return "";
  const renew = review.action === "renew";
  return `<details${renew ? " open" : ""}><summary>App version · ${esc(new URL(app.endpoint).origin)}</summary>
    ${renew && e.previous ? `<p>Saved <code>${esc(e.previous.binding)}</code></p>` : ""}
    <p>Current <code>${esc(app.binding)}</code></p>
    <p>The version covers the endpoint, protocol, scopes and tool declarations.</p></details>`;
}

function confirm(e: InputEditor, review: InputReview) {
  return panel({
    id: "review", label: "Review · " + review.app, note: "Not saved",
    bodyHtml: `<form method="post" action="${path}" class="ui-pad">
      ${identity(e)}${hidden("step", "apply")}${hidden("proof", review.proof)}${hidden("until", String(review.until))}
      ${review.fields.map(([key, v]) => hidden(key, v)).join("")}
      ${differences(e, review)}
      ${versionInfo(e, review)}
      ${review.action === "renew" ? callout("These rules will apply to the new app version. This may restore access to the entire app.", "warn") : ""}
      ${review.update ? `<p>${impact}</p><p>${version}</p>` : callout("Removing the last limit for this app can restore direct actions, credentials and access to new app versions.", "warn")}
      <small>Only this app’s input limits will change here. Other permissions still apply.</small>
      ${review.relax ? callout("More values or a different app version may be allowed, including after a pause. Other limits still apply.", "warn") +
        '<label class="ui-choice ui-consent rounded-control" data-control><input type="checkbox" name="resume" value="yes" required><span>I reviewed the saved permissions and want to allow this change.</span></label>' : ""}
      <p>Confirm before ${new Date(review.until * 1000).toISOString().slice(0, 19).replace("T", " ")} UTC.</p>
      <div class="ui-form-row">${button("Apply change", "data-primary")}<a href="${link(e)}">Cancel</a></div>
    </form>`,
  });
}

export function inputsPage(e: InputEditor, options: { review?: InputReview; saved?: boolean; error?: string; status?: number } = {}) {
  const { review, saved, error, status } = options;
  const query = new URLSearchParams({ org: e.org.slug, target: e.option.value });
  const title = "Change input limits";
  return page(title, view({
    title, answer: e.org.name + " · " + e.option.label + (e.current ? " · " + e.current.name : ""), stack: true, attrs: "data-input-limits",
    back: { href: "/mcp-permissions?" + query, label: "Review saved permissions" },
    bodyHtml: (error ? callout(esc(error), "bad") : saved ? notice("Input limits saved.") : "") +
      (e.parentInputs ? callout("Other levels have input limits. The smallest maximum and shared choices apply.") : "") +
      (review ? confirm(e, review) :
        (e.requested || !e.products ? `<p><a href="${link(e)}">All apps and limits</a></p>` : "") +
        (e.requested && e.previous ? savedRules(e) + catalog(e) : catalog(e) + savedRules(e)) +
        `<details><summary>How input limits affect this app</summary><p>${impact} ${version}</p></details>`),
  }), status, { layout: "console", localReview: true });
}
