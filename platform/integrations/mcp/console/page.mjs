import "./no-jit.mjs";
import { localGuideControls } from "./private.mjs";
import { startReceiptReview } from "./receipts.mjs";
import { startReadBuilder } from "./read-list.mjs";
import { startHealth } from "./health.mjs";
import { startReview } from "./review.mjs";
import { startSquircles } from "../../../apps/web/src/lib/squircles.ts";
import { products, target } from "../render.mjs";
import { artifact, clients } from "./archive.mjs";

const byId = id => document.getElementById(id);
const data = JSON.parse(byId("source").textContent);
const element = (tag, text, cls) => {
  const e = document.createElement(tag);
  if (text) e.textContent = text;
  if (cls) e.className = cls;
  return e;
};
// Let long canonical names wrap at separators. Copy and selection keep
// the exact identifier without extra spaces or invisible characters.
function toolName(tag, name) {
  const label = element(tag);
  for (const segment of name.split(/(?<=[._-])/)) {
    if (label.hasChildNodes()) label.append(element("wbr"));
    label.append(segment);
  }
  return label;
}
const capitalize = s => s[0].toUpperCase() + s.slice(1);
const selected = id => byId(id).value;
const fill = (id, text) => { byId(id).textContent = text; };
const searchable = (row, q) => Object.values(row).join(" ").toLowerCase().includes(selected(q).trim().toLowerCase());
const options = (id, records) => {
  for (const [value, label] of records) byId(id).add(new Option(label, value));
};
byId("logo").src = "data:image/png;base64," + data.assets["./assets/icon.png"];
const links = [...document.querySelectorAll("nav a")];
// Avoid building hidden result lists on every launch. Keep each
// section's current filters and open rows when switching tabs.
const initialLists = new Map();
function navigate(focus) {
  const route = links.find(link => link.hash === location.hash) ?? links[0];
  for (const link of links) {
    if (link === route) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
    byId(link.hash.slice(1)).hidden = link !== route;
  }
  const section = route.hash.slice(1);
  initialLists.get(section)?.();
  initialLists.delete(section);
  if (focus) {
    byId(route.hash.slice(1)).querySelector("h1").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }
}
window.addEventListener("hashchange", () => navigate(true));

options("client", [...clients].map(([id, [label]]) => [id, label]));
const slug = byId("workspace");
const button = byId("download");
const guideInputs = products.map(id => {
  const tools = data.tools.filter(t => t.name.startsWith(id + "_"));
  const label = element("label", "", "radio rounded-control");
  const input = element("input");
  input.type = "checkbox";
  input.value = id;
  const copy = element("span");
  copy.append(element("strong", tools[0].app), element("span", tools.length + (tools.length === 1 ? " tool" : " tools")));
  label.append(input, copy);
  byId("guide-choices").append(label);
  return input;
});
byId("guide-reset").addEventListener("click", () => {
  if (pending) return;
  guideInputs.forEach(node => { node.checked = false; });
  refresh();
  guideInputs[0].focus();
});
const settings = () => {
  const surface = document.querySelector('input[name="surface"]:checked')?.value;
  const ticketed = surface === "ticketed";
  return {
    ...data.settings, workspace: slug.value,
    product: ticketed ? [] : guideInputs.filter(node => node.checked).map(node => node.value),
    profile: ticketed ? "ticketed" : "standard", surface: ticketed ? "core" : surface ?? "",
  };
};
const verifyButton = byId("package-verify");
const packageInput = byId("package-input");
let pending = "";
const privateGuides = localGuideControls({ byId, fill, settings, refresh });
function refresh() {
  const [client, note] = clients.get(selected("client"));
  const options = settings();
  const { workspace, issuer, product, profile } = options;
  const ticketed = profile === "ticketed";
  byId("ticket-requirements").hidden = !ticketed;
  byId("product-guides").hidden = byId("private-guides").hidden = ticketed;
  if (ticketed) {
    // Invalidate even a pending file read. Browser form restoration can
    // also change a selection without firing the normal input events.
    guideInputs.forEach(node => { node.checked = false; });
    privateGuides.discard();
  }
  fill("guide-total", product.length ? "· " + product.length + " selected" : "· Optional");
  byId("guide-reset").disabled = !!pending || !product.length;
  fill("issuer", issuer);
  fill("client-name", ticketed ? client + " · Admetos Tickets" : client);
  fill("installation", ticketed ? note + " Check that admetos-tickets offers only search, describe, read and read group. Stop if a read can omit its matching guard." : note);
  fill("receipt", "");
  fill("package-match", "");
  delete byId("package-match").dataset.result;
  let address;
  if (workspace) {
    try { address = target(options); } catch { /* explain below */ }
  }
  slug.setAttribute("aria-invalid", String(!!workspace && !address));
  fill("slug-help", workspace && !address
    ? "Use 2 to 40 lowercase letters, digits or hyphens. Start with a letter and end with a letter or digit."
    : "Use the slug from your workspace address. Never enter a token or key.");
  const empty = "Enter a valid workspace slug";
  fill("endpoint", address?.url ?? data.settings.base + "/{workspace}" + (options.surface === "all" ? "/all" : ""));
  fill("permission-url", address ? issuer + "/mcp-permissions?org=" + workspace : empty);
  fill("metadata-url", address?.metadata ?? empty);
  const needsReview = privateGuides.sync(!!pending || ticketed, address);
  button.disabled = verifyButton.disabled = !!pending || !address || needsReview;
  verifyButton.textContent = pending === "compare" ? "Comparing ZIP" : "Choose ZIP to verify";
  button.textContent = pending === "build" ? "Preparing ZIP" : "Download " + (selected("client") === "kit" ? "complete kit" : client) + " ZIP";
}
byId("packages").addEventListener("input", refresh);
button.addEventListener("click", () => buildPackage());
verifyButton.addEventListener("click", () => {
  fill("package-match", "");
  packageInput.click();
});
packageInput.addEventListener("change", () => {
  const file = packageInput.files?.[0];
  packageInput.value = "";
  if (file) buildPackage(file);
});
async function buildPackage(file) {
  if (pending || button.disabled) return;
  refresh();
  if (button.disabled) return;
  const guides = privateGuides.current();
  const options = settings(), client = selected("client");
  const current = () => guides === privateGuides.current() && selected("client") === client &&
    JSON.stringify(settings()) === JSON.stringify(options);
  const inputs = [...document.querySelectorAll("#packages input, #packages select, #packages textarea")];
  pending = file ? "compare" : "build";
  refresh();
  inputs.forEach(node => { node.disabled = true; });
  let status;
  let matches = false;
  try {
    const zip = await artifact(globalThis.JSZip, data.assets, options, client, guides);
    if (!current()) return;
    if (file) {
      // Never parse an input archive or let it specify its own settings.
      if (file.size === zip.bytes.length) {
        const received = new Uint8Array(await file.arrayBuffer());
        matches = received.length === zip.bytes.length && zip.bytes.every((b, i) => b === received[i]);
      }
      status = matches ? "Matches this build and the selected settings. SHA-256 " + zip.digest :
        "Does not match. Do not install this file. Check the release and settings with the administrator.";
      return;
    }
    const link = element("a");
    link.href = URL.createObjectURL(new Blob([zip.bytes], { type: "application/zip" }));
    link.download = zip.filename;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
    status = "Prepared " + zip.filename + ". SHA-256 " + zip.digest;
  } catch {
    status = file ? "Could not verify this file. Use a trusted copy or the command line." :
      "This browser could not build the ZIP. Open the trusted file in an up-to-date browser or use the command line.";
  } finally {
    inputs.forEach(node => { node.disabled = false; });
    pending = "";
    refresh();
    if (status && current()) {
      if (file) byId("package-match").dataset.result = matches ? "matched" : "failed";
      fill(file ? "package-match" : "receipt", status);
    }
    if (!byId("packages").hidden) (file ? verifyButton : button).focus({ preventScroll: true });
  }
}

startReadBuilder({ byId, element, fill, toolName, tools: data.tools });
startReceiptReview({ byId, element, fill });
const distinct = key => [...new Set(data.tools.map(t => t[key]))].sort().map(v => [v, capitalize(v)]);
options("app", distinct("app"));
options("effect", distinct("effect"));
const audienceNames = new Intl.ListFormat("en");
function inventory() {
  const rows = data.tools.filter(t => searchable(t, "term") &&
    (!selected("app") || t.app === selected("app")) &&
    (!selected("effect") || t.effect === selected("effect")) && (!selected("actor") || t.audiences.includes(selected("actor"))));
  fill("matches", rows.length + " of " + data.tools.length + " product tools");
  const results = rows.map(t => {
    const details = element("details");
    const summary = element("summary");
    const content = element("span", "", "tool-row");
    const identity = element("span");
    identity.append(toolName("code", t.name), element("span", t.scopes.join(" + "), "small"));
    content.append(identity, element("span", capitalize(t.effect), "effect " + t.effect));
    summary.append(content);
    const meta = element("div", "", "description");
    meta.append(element("p", "Eligible callers include " + audienceNames.format(t.audiences.map(a => a + "s")) + "."));
    meta.append(element("p", "Output is " + t.output + "." + (t.extra ? " Special handling includes " + t.extra + "." : "")));
    details.append(summary, meta);
    return details;
  });
  byId("inventory").replaceChildren(...(results.length ? results : [element("p", "No tools match these filters.", "empty")]));
}
const areas = new Map([
  ["0079", "Transport and discovery"], ["0080", "Authorization"], ["0081", "Execution and recovery"],
  ["0082", "Scaling discovery"], ["0083", "Existing products"], ["0084", "Directory and runtime"], ["0085", "Scheduled access"], ["0086", "Lost replies"], ["0087", "Metadata reuse"],
  ["0088", "Managing connections"], ["0089", "Current identity"], ["0090", "Team limits"], ["0091", "Product review"],
  ["0092", "Product discovery"], ["0093", "Connection selection"], ["0094", "Discovery memory"],
  ["0095", "Account downloads"], ["0096", "Product changes"], ["0097", "Live definitions"],
  ["0098", "Inspect search results"],
  ["0099", "Installation lookups"],
  ["0100", "Workspace clients"],
  ["0101", "Product permissions"],
  ["0102", "Read-only pilot"],
  ["0103", "Operational privacy"],
  ["0104", "Product reads"],
  ["0105", "Deployment registry"],
  ["0106", "Personal key enrollment"],
  ["0107", "Narrow directory reads"],
  ["0108", "Key use under load"],
  ["0109", "Read lists"],
  ["0110", "Runtime bindings"],
  ["0111", "Current authorization"],
  ["0112", "Package verification"],
  ["0113", "Read handlers"],
  ["0114", "Product upgrades"],
  ["0115", "Tool declarations"],
  ["0116", "Exchange snapshot"],
  ["0117", "Permission receipts"],
  ["0118", "Native tool pages"],
  ["0119", "Compare permission changes"],
  ["0120", "Database readiness"],
  ["0121", "Directory views"],
  ["0122", "Directory workspace"],
  ["0123", "Signed pilot reads"],
  ["0124", "Agent guides and prompts"],
  ["0125", "Current connection access"],
  ["0126", "Skills over MCP"],
  ["0127", "Search display"],
  ["0128", "Graph request binding"],
  ["0129", "Graph permissions"],
  ["0130", "OAuth scope selection"],
  ["0131", "Sender proofs"],
  ["0132", "OAuth hosts"],
  ["0133", "Key redemption"],
  ["0134", "Product access"],
  ["0135", "Product guides"],
  ["0136", "Verify product changes"],
  ["0137", "Read scope coverage"],
  ["0138", "Live issuer keys"],
  ["0139", "Product command stores"],
  ["0140", "Python products"],
  ["0141", "Access key redaction"],
  ["0142", "Signed tool selections"],
  ["0143", "Grouped issuer work"],
  ["0144", "Guide release checks"],
  ["0145", "Exact search filters"],
  ["0146", "Offline practice"],
  ["0147", "Build evidence"],
  ["0148", "Sample sizing"],
  ["0149", "Rank across groups"],
  ["0150", "Deployment targets"],
  ["0151", "Minimum scopes"],
  ["0152", "Fixed read keys"],
  ["0153", "Exact read checks"],
  ["0154", "Read workflows"],
  ["0155", "Selected discovery"],
  ["0156", "Conditional reads"],
  ["0157", "Read plans"],
  ["0158", "Pilot isolation"],
  ["0159", "Target materials"],
  ["0160", "Release evidence"],
  ["0161", "Persistent quota"],
  ["0162", "Guarded read groups"],
  ["0163", "Product account and record checks"],
  ["0164", "Select reviewed reads"],
  ["0165", "Compare read group costs"],
  ["0166", "Private read resolution"],
  ["0167", "Lifetime read grants"],
  ["0168", "Review a single receipt"],
  ["0169", "Fixed read arguments"],
  ["0170", "OAuth read selection"],
  ["0171", "Metadata query encoding"],
  ["0172", "OAuth approval checks"],
  ["0173", "Reversible safety limits"],
  ["0174", "Product bindings"],
  ["0175", "Single-use reads"],
  ["0176", "Read scheduling"],
  ["0177", "Read plan execution"],
  ["0178", "Read scheduling costs"],
  ["0179", "Read concurrency"],
  ["0180", "Reviewed product actions"],
  ["0181", "Reviewed changes"],
  ["0182", "Private action reviews"],
  ["0183", "Required change previews"],
  ["0184", "Approval evidence"],
  ["0185", "Independent approval requirements"],
  ["0186", "Private approval checks"],
  ["0187", "Private read grants"],
  ["0188", "Minimum policy and vetoes"],
  ["0189", "Mandate evidence"],
  ["0190", "Policy service acceptance"],
  ["0191", "Mandate spending histories"],
  ["0192", "Change input limits"],
  ["0193", "Input limit editor"],
  ["0194", "Search requirements"],
  ["0195", "Govern agent reads"],
  ["0196", "Workspace agent rules"],
  ["0197", "Decision browser"],
  ["0198", "One ticket per read"],
  ["0199", "Agent credential rules"],
  ["0200", "Agent receipt pairs"],
  ["0201", "Product read tickets"],
  ["0202", "Python read tickets"],
  ["0203", "Per-tool key tickets"],
  ["0204", "One-time OAuth reads"],
  ["0205", "Workspace ticket rules"],
  ["0206", "OAuth disconnection"],
  ["0207", "Read ticket availability"],
  ["0208", "Combining ticket and schema checks"],
  ["0209", "Reserve every group ticket"],
  ["0210", "Recheck pooled key access at debit"],
  ["0211", "Mixed workspace rehearsal"],
  ["0212", "Private read Worker"],
  ["0213", "Record lookup and delivery"],
  ["0214", "Compose private services"],
  ["0215", "Private record targets"],
  ["0216", "Independent services"],
  ["0217", "Independent Worker trial"],
  ["0218", "Fixed read output labels"],
  ["0219", "Streaming registration inputs"],
  ["0220", "Full workspace rehearsals"],
  ["0221", "Private service handoff"],
  ["0222", "Ticketed read plans"],
  ["0223", "Required ticket groups"],
  ["0224", "Bounded schema checks"],
  ["0225", "Private product guides"],
  ["0226", "One inspection for a ticket plan"],
  ["0227", "Ticket plan verification"],
  ["0228", "Ticket check display"],
  ["0229", "Concurrent ticket checks"],
  ["0230", "Local skill verification"],
  ["0231", "Guarded personal ticket tools"],
  ["0232", "Personal ticket clients"],
  ["0233", "Ticketed desktop OAuth"],
  ["0234", "Application calls by role"],
  ["0235", "Private directory transfer"],
  ["0236", "Product-scoped metadata reuse"],
  ["0237", "Signed catalog capacity"],
  ["0238", "Catalog page processing"],
  ["0239", "Live product inventory"],
  ["0240", "Compare visible tools"],
  ["0241", "Product source changes"],
  ["0242", "Manifest comparison in the toolkit"],
  ["0243", "Python product accounts"],
  ["0244", "PostgreSQL and Python"],
  ["0245", "SQLite claims"],
  ["0246", "Permission review cost"],
  ["0247", "Record access"],
  ["0248", "PostgreSQL products"],
  ["0249", "Record snapshots"],
  ["0250", "Ticket ownership"],
]);
const decisionPageSize = 24;
let decisionText;
let matches = [];
const picker = byId("decision-page");
function decisions() {
  if (!decisionText) {
    options("area", areas);
    decisionText = data.decisions.map(d => Object.values(d).join(" ").toLowerCase());
  }
  const area = selected("area");
  const query = selected("query").trim().toLowerCase();
  const id = /^d([0-9]+)$/.exec(query);
  // build.mjs enforces exactly D01 through DN in numeric order.
  // Index by number so D1, D01 and d001 all reach the first entry.
  const subset = id ? [data.decisions[Number(id[1]) - 1]].filter(Boolean) : data.decisions;
  matches = subset.filter((d, i) => (!area || area === d.adr) && (id || !query || decisionText[i].includes(query)));
  const pages = Math.ceil(matches.length / decisionPageSize);
  picker.replaceChildren(...Array.from({ length: pages }, (_, i) => new Option("Page " + (i + 1) + " of " + pages, i)));
  byId("decision-pages").hidden = byId("decision-foot").hidden = pages <= 1;
  turnPage(0);
}
function turnPage(index) {
  if (index < 0 || (index && index >= picker.length)) return;
  const offset = index * decisionPageSize;
  const rows = matches.slice(offset, offset + decisionPageSize);
  const end = offset + rows.length;
  picker.selectedIndex = matches.length ? index : -1;
  byId("decision-prev").disabled = index === 0;
  byId("decision-next").disabled = byId("decision-more").hidden = end === matches.length;
  const range = matches.length > decisionPageSize ? (offset + 1) + "–" + end + " of " : "";
  fill("records", range + matches.length + (matches.length === 1 ? " decision" : " decisions"));
  const results = rows.map(d => {
    const item = element("details");
    const summary = element("summary");
    const content = element("span", "", "decision-row");
    content.append(element("code", d.id), element("span", d.choice));
    summary.append(content);
    const reason = element("div", "", "description");
    reason.append(element("p", d.reason), element("p", "ADR " + d.adr + " / " + areas.get(d.adr), "small"));
    item.append(summary, reason);
    return item;
  });
  byId("choices").replaceChildren(...(results.length ? results : [element("p", "No decisions match these filters.", "empty")]));
}
picker.addEventListener("change", () => turnPage(picker.selectedIndex));
for (const direction of [-1, 1]) {
  const button = byId(direction === 1 ? "decision-next" : "decision-prev");
  button.addEventListener("click", () => {
    turnPage(picker.selectedIndex + direction);
    if (button.disabled) picker.focus({ preventScroll: true });
  });
}
byId("decision-more").addEventListener("click", () => {
  if (byId("decision-more").hidden) return;
  turnPage(picker.selectedIndex + 1);
  byId("choices").querySelector("summary")?.focus();
  byId("decision-pages").scrollIntoView({ block: "center" });
});
byId("decision-filter").addEventListener("click", () => {
  byId("query").focus();
  byId("query").scrollIntoView({ block: "center" });
});
for (const [page, clear, render] of [["tools", "clear", inventory], ["decisions", "clear-decisions", decisions]]) {
  const section = byId(page);
  section.querySelector(".filters").addEventListener("input", render);
  byId(clear).addEventListener("click", () => {
    for (const node of section.querySelectorAll(".filters input, .filters select")) node.value = "";
    render();
    section.querySelector(".filters input").focus();
  });
  initialLists.set(page, render);
}

const checks = [
  ["Confirm deployment ownership", "Verify the tenant, host, issuer, policy service, callback registrations and every approved product destination."],
  ["Review the rendered configuration", "Replace placeholders. Check secret bindings in the deployment system, browser origins, service routes and the complete preflight result."],
  ["Test state and recovery", "Back up the target stores. Rehearse migrations and compare actual ledgers and definitions. Verify command retention, approvals and duplicate handling with test data."],
  ["Review each installation", "Compare the manifest, combined listing, scopes, principals and effects. Require the current protocol and a verified product handler."],
  ["Verify authorization", "Use a test workspace and a dedicated connection. Choose one read at sign-in, verify isolation, then withdraw that scope. Reapprove it on a new grant. Verify the old token cannot regain it."],
  ["Check each host", "Verify the package checksum, OAuth flow, refresh and tool confirmations in the target client. Keep credentials in the host secret store."],
  ["Control production rollout", "Approve one canary, observe request latency and errors, verify audit records and document who can suspend routes or revoke access."],
];
for (const [title, description] of checks) {
  const row = element("label", "", "check");
  const box = element("input");
  box.type = "checkbox";
  box.autocomplete = "off";
  const words = element("span");
  words.append(element("strong", title), element("span", description));
  row.append(box, words);
  byId("checks").append(row);
}
const progress = () => fill("progress", document.querySelectorAll("#checks :checked").length + " of " + checks.length + " checks reviewed");
byId("checks").addEventListener("change", progress);
for (const t of data.measurements) {
  const row = element("tr");
  row.append(element("td", t.name), element("td", t.p50), element("td", t.p95));
  byId("timings").append(row);
}
fill("notices", data.notices);
progress();
refresh();
navigate(false);
startReview({ byId, element, fill });
startHealth({ byId, element, fill });
startSquircles();
