"use strict";

// Resolve the two handbook tables against the checked dependency plan.
// Read labels, source links and review notes directly from their rows.
// With scripting disabled, the same tables remain available in full.
function createBoundaryMaps({ $, select, node, link, option, match, files }) {
  const plan = JSON.parse(files["rust/inventory/layers-1.27.json"]);
  const parts = [...plan.groups, ...plan.isolated];
  const byName = new Map(parts.map(g => [g.id, g]));
  const rows = new Map(select("tr[data-layer]").map(row => [row.dataset.layer, row]));
  const entries = [];
  const sources = new Map();
  const roots = new Map(plan.groups.flatMap(g => g.modules.map(name => [name, g.id])));
  const paths = new Map();

  const field = (parent, name, id, tag = "select") => {
    const label = node("label", name);
    const control = node(tag);
    control.id = id;
    label.htmlFor = id;
    label.append(control);
    parent.append(label);
    return control;
  };
  function output(parent, id) {
    const region = node("div", undefined, "map-result");
    region.id = id;
    region.setAttribute("aria-live", "polite");
    region.setAttribute("aria-atomic", "true");
    parent.append(region);
    return region;
  }
  function columns(label, refs) {
    const block = node("div", undefined, "map-row");
    const items = node("div", undefined, "map-items");
    if (refs.length) items.append(...refs);
    else items.append(node("span", "None", "fine"));
    block.append(node("strong", label), items);
    return block;
  }

  // Follow all allowed paths, preserving the reviewed compilation order.
  const allowed = new Map();
  for (const part of parts) {
    const names = new Set();
    for (const id of part.requires) {
      names.add(id);
      for (const next of allowed.get(id)) names.add(next);
    }
    allowed.set(part.id, names);
    for (const source of select("a", rows.get(part.id).cells[1])) {
      sources.set(source.getAttribute("href"), part.id);
    }
    entries.push({ title:part.id, hint:"Rust boundary", dest:"layers/" + part.id,
      text:part.modules.join(" ") + " " + part.role });
  }
  const map = $("layers");
  map.append(node("strong", "Trace a build dependency", "map-title"),
    node("p", "Follow a permitted dependency or open the check for this boundary. The build plan includes distinct checks for the ledger and owner inside their parent modules.", "fine"));
  const picker = field(map, "Compilation boundary", "layer-pick");
  for (const part of parts) {
    const kind = plan.isolated.includes(part) ? " · isolated check" : "";
    option(picker, part.id + kind, part.id);
  }
  const summary = output(map, "layer-summary");
  const groupLink = g => link("layers/" + g.id, g.id);
  const linkTo = g => columns("Review", [
    link("files/rust/" + g.exercise, "Open test or example"),
    link("layers/" + g.id, "Link to this boundary")
  ]);

  function layer(key) {
    const chosen = byName.get(key) || byName.get("application");
    picker.value = chosen.id;
    const tr = rows.get(chosen.id);
    const permitted = allowed.get(chosen.id);
    const direct = chosen.requires.map(key => groupLink(byName.get(key)));
    const inherited = parts.filter(g => permitted.has(g.id) && !chosen.requires.includes(g.id));
    const dependents = parts.filter(g => g.requires.includes(chosen.id));
    const modules = select("a", tr.cells[1]).map(a => a.cloneNode(true));
    const parent = plan.groups.find(g => chosen.modules.some(name => g.modules.includes(name.split("/")[0])));
    const narrower = plan.isolated.filter(g => g.modules.some(name => chosen.modules.includes(name.split("/")[0])));
    const relate = node("div", undefined, "map-sides");
    relate.append(columns("Requires directly", direct), columns("Required directly by", dependents.map(groupLink)));
    summary.replaceChildren(node("p", chosen.role, "map-role"), relate,
      columns("Through prerequisites", inherited.map(groupLink)), columns("Modules", modules),
      columns("Crates declared here", chosen.crates.map(name => node("code", name))));
    if (parent && parent !== chosen) summary.append(columns("Within", [groupLink(parent)]));
    if (narrower.length) summary.append(columns("Isolated check", narrower.map(groupLink)));
    summary.append(linkTo(chosen));
  }
  picker.onchange = () => layer(picker.value);
  layer("application");

  for (const tr of select("tr[data-import]")) {
    const name = tr.dataset.import;
    const [, status, start, notes] = tr.cells;
    const hint = status.textContent;
    const text = start.textContent + " " + notes.textContent;
    const source = start.querySelector("a")?.getAttribute("href");
    const root = source?.match(/^#files\/rust\/sdk\/src\/([a-z_]+)\//)?.[1];
    const group = sources.get(source) || roots.get(root);
    const geometry = source?.startsWith("#files/rust/geometry/src/");
    paths.set(name, { hint, text, start, notes, group, geometry });
    entries.push({ title:name, hint, dest:"imports/" + name, text });
  }
  const imports = $("imports");
  imports.append(node("strong", "Find an import", "map-title"));
  const filters = node("div", undefined, "map-filters");
  imports.append(filters);
  const query = field(filters, "Path or operation", "import-filter", "input");
  query.type = "search";
  query.placeholder = "auth, delivery, approvals…";
  query.autocomplete = "off";
  query.maxLength = 160;
  query.spellcheck = false;
  const status = field(filters, "Responsibility", "import-status");
  option(status, "All responsibilities", "");
  for (const role of new Set([...paths.values()].map(row => row.hint))) option(status, role, role);
  const list = field(imports, "TypeScript or Python path", "import-pick");
  const detail = output(imports, "import-summary");
  function explain() {
    const name = list.value;
    const row = paths.get(name);
    if (!row) {
      detail.replaceChildren(node("p", "No matching imports. Clear the filter or choose a different responsibility."));
      return;
    }
    const header = node("div", undefined, "map-current");
    header.append(node("b", row.hint), node("code", name));
    const refs = [link("imports/" + name, "Link to this import")];
    if (row.group) refs.unshift(link("layers/" + row.group, "Explore " + row.group));
    if (row.geometry) header.append(node("span", "Standalone geometry library", "fine"));
    if (row.geometry) refs.unshift(link("files/rust/geometry/tests/placement.rs", "Geometry tests"),
      link("placement", "Explore placement"));
    detail.replaceChildren(header, node("p", row.notes.textContent),
      columns("Starting point", [...row.start.childNodes].map(n => n.cloneNode(true))),
      columns("Review", refs));
  }
  function filter(choice) {
    list.replaceChildren();
    for (const [name, row] of paths) {
      if ((!status.value || row.hint === status.value) && match(query.value, name + " " + row.text)) {
        option(list, name, name);
        if (choice === name) list.value = name;
      }
    }
    list.disabled = list.length === 0;
    explain();
  }
  function importPath(name) {
    query.value = status.value = "";
    filter(paths.has(name) ? name : "@admetos/sdk/auth");
  }
  query.oninput = () => filter(list.value);
  status.onchange = () => filter(list.value);
  list.onchange = explain;
  importPath("");
  return { entries, layer, importPath };
}
