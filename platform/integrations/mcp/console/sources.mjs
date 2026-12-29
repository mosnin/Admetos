import { compareMcpSources, MCP_SOURCE_BYTES } from "../../../packages/conformance/src/mcp-sources.ts";
import { distinctJson } from "../../../packages/conformance/src/mcp-json.ts";
import { download, encode, readBytes } from "./files.mjs";

const pageSize = 20;
const kind = { added: "Added", removed: "Removed", modified: "Modified" };
const describe = c => [kind[c.kind], c.from && c.to && c.from !== c.to ? c.from + " → " + c.to : c.from || c.to,
  c.fields?.join(", ")].filter(Boolean).join(" · ");

/** Separate from the editable worksheet. Never use a source change
 * report as an input to a permission decision or a candidate export. */
export function startSourceCheck({ byId, fill, element, start }) {
  const panel = byId("source-comparison");
  const status = byId("source-status");
  const filter = byId("source-filter");
  const rows = byId("source-rows");
  const run = byId("source-run");
  const buttons = ["back", "more", "save", "start"].map(id => byId("source-" + id));
  const [back, more, save, fresh] = buttons;
  const fields = byId("source-fields");
  const inputs = [...fields.querySelectorAll("input, textarea")];
  let generation = 0, first = 0, current;

  function forget() {
    generation++;
    current = undefined;
    run.disabled = false;
    panel.removeAttribute("aria-busy");
    byId("source-report").hidden = true;
    status.textContent = filter.value = "";
    delete status.dataset.result;
    for (const button of buttons) button.disabled = true;
    for (const id of ["source-counts", "source-summary", "source-page", "source-rows"]) byId(id).replaceChildren();
  }
  function clear() {
    forget();
    for (const input of inputs) input.value = "";
  }
  function showPage(offset) {
    if (!current) return;
    first = offset;
    const query = filter.value.trim().toLowerCase();
    const changes = current.report.changes.filter(c => !query || (c.tool + " " + describe(c)).toLowerCase().includes(query));
    const end = Math.min(first + pageSize, changes.length);
    back.disabled = first === 0;
    more.disabled = end === changes.length;
    fill("source-page", changes.length ? (first + 1) + "–" + end + " of " + changes.length : "No matching changes");
    rows.replaceChildren(...changes.slice(first, end).map(c => {
      const li = element("li");
      li.append(element("span", c.tool), element("span", describe(c)));
      return li;
    }));
  }
  function show(report) {
    const s = report.summary;
    status.textContent = report.app + " · Both sources verified. " +
      (s.identical ? "Canonical manifests match." : "The manifest changed.");
    status.dataset.result = "verified";
    const totals = [["Added", s.added], ["Removed", s.removed], ["Modified", s.modified], ["Unchanged", s.unchanged]];
    const counts = byId("source-counts");
    for (const [label, number] of totals) {
      const cell = element("div");
      cell.append(element("strong", String(number)), element("span", label));
      counts.append(cell);
    }
    const summary = byId("source-summary");
    function line(title, text) {
      const item = element("div");
      item.append(element("dt", title), element("dd", text));
      summary.append(item);
    }
    line("Declared tools", s.before + " → " + s.after);
    line("Missing access decisions", s.undecidedBefore + " → " + s.undecidedAfter);
    for (const [name, scopes] of [["App", report.scopes], ["Agent", report.agentScopes]]) {
      if (scopes.added.length) line(name + " scopes added", scopes.added.join(", "));
      if (scopes.removed.length) line(name + " scopes removed", scopes.removed.join(", "));
    }
    const fields = [
      [s.registrationChanged, "Registration"], [s.authChanged, "Authorization"],
      [s.destinationChanged, "Destination"], [s.protocolChanged, "Protocol"],
      [s.mcpExtensionsChanged, "MCP extensions"], [s.retainedOrderChanged, "Tool order"],
    ].filter(([changed]) => changed).map(([, name]) => name);
    if (fields.length) line("Other changes", fields.join(" · "));
    byId("source-tools").hidden = report.changes.length === 0;
    showPage(0);
    save.disabled = fresh.disabled = false;
    byId("source-report").hidden = false;
  }
  function pair(time) {
    const file = byId(time + "-manifest").files[0];
    const expected = byId(time + "-pin").value.trim();
    if (!file || !/^sha256:[a-f0-9]{64}$/.test(expected)) throw Error();
    return { file, expected };
  }
  run.addEventListener("click", async () => {
    forget();
    const check = generation;
    run.disabled = true;
    status.textContent = "Comparing…";
    panel.setAttribute("aria-busy", "true");
    try {
      const previous = pair("earlier"), later = pair("later");
      const [a, b] = await Promise.all([previous, later].map(item => readBytes(item.file, MCP_SOURCE_BYTES)));
      if (generation !== check) return;
      const result = await compareMcpSources(
        { bytes: a, expected: previous.expected }, { bytes: b, expected: later.expected });
      if (generation !== check) return;
      if (!result.ok) throw Error();
      // Keep only the verified later bytes for the optional fresh worksheet.
      current = { report: result.report, bytes: b };
      show(result.report);
    } catch {
      if (generation !== check) return;
      forget();
      status.dataset.result = "failed";
      status.textContent = "Check both files and source digests. Use complete manifests for the same application.";
      status.focus();
      return;
    } finally {
      if (generation === check) {
        run.disabled = false;
        panel.removeAttribute("aria-busy");
        status.focus();
      }
    }
  });
  for (const event of ["input", "change"]) fields.addEventListener(event, forget);
  filter.addEventListener("input", () => showPage(0));
  back.addEventListener("click", () => showPage(first - pageSize));
  more.addEventListener("click", () => showPage(first + pageSize));
  save.addEventListener("click", () => {
    if (current) download(current.report.app + ".source-comparison.json", encode(current.report));
  });
  fresh.addEventListener("click", () => {
    if (current) start(distinctJson(current.bytes));
  });
  byId("source-clear").addEventListener("click", () => {
    clear();
    byId("earlier-manifest").focus();
  });
  panel.addEventListener("toggle", () => { if (!panel.open) clear(); });
  function leave() {
    clear();
    panel.open = false;
  }
  window.addEventListener("pagehide", leave);
  window.addEventListener("hashchange", () => { if (byId("onboard").hidden) leave(); });
  clear();
  return hidden => {
    clear();
    panel.open = false;
    panel.hidden = hidden;
  };
}
