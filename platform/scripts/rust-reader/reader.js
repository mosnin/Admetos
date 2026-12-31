(() => {
  "use strict";
  const data = JSON.parse(document.querySelector("#catalog").textContent);
  const $ = id => document.getElementById(id);
  const select = (q, root = document) => [...root.querySelectorAll(q)];
  const articles = select("article");
  const title = document.title;
  const files = Object.keys(data.files);
  const lookup = new Map(data.api.map(a => [a.crate + "::" + a.path, a]));
  const chapter = new Map(articles.map(page => [page.id, page]));
  const count = n => n.toLocaleString("en-US");
  const stat = (id, message) => { $(id).textContent = message; };
  function node(tag, text, cls = "") {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text !== undefined) el.textContent = text;
    return el;
  }
  function link(target, text) {
    const el = node("a", text);
    el.setAttribute("href", "#" + target);
    return el;
  }
  function option(list, text, value) {
    const element = node("option", text);
    element.value = value;
    list.append(element);
  }
  function match(query, text) {
    const haystack = text.toLowerCase();
    return query.trim().toLowerCase().split(/\s+/).every(part => haystack.includes(part));
  }
  function copy(text, label) {
    const btn = node("button", label, "copy");
    btn.type = "button";
    btn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(text);
        stat("changes", "Copied to clipboard");
        btn.textContent = "Copied";
      } catch {
        stat("changes", "Clipboard unavailable. Select the text and copy it manually.");
        btn.textContent = "Select text to copy";
      }
      setTimeout(() => { btn.textContent = label; }, 2200);
    });
    return btn;
  }
  function codeBlock(value) {
    const box = node("pre");
    box.append(node("code", value));
    return box;
  }
  const searchRows = [];
  for (const page of articles) {
    const group = page.dataset.title;
    searchRows.push({ dest: page.id, title: group, hint: "Chapter", text: page.querySelector("h1").textContent });
    for (const h of select("h2[id],h3[id]", page)) {
      let body = "";
      for (let part = h.nextElementSibling; part && !part.matches("h2,h3"); part = part.nextElementSibling) {
        body += " " + part.textContent;
      }
      searchRows.push({ dest: h.id, title: h.textContent, hint: group, text: body });
    }
  }
  const maps = createBoundaryMaps({ $, select, node, link, option, match, files: data.files });
  searchRows.push(...maps.entries);
  for (const [key, item] of lookup) {
    searchRows.push({ dest: "api/" + key, title: item.path, hint: item.crate, text: item.associated.join(" ") });
  }
  for (const file of files) searchRows.push({ dest: "files/" + file, title: file, hint: "Source", text: "" });
  function search() {
    const value = $("query").value.trim();
    const direct = [], related = [];
    for (const row of searchRows) {
      if (!value && row.hint !== "Chapter") continue;
      if (match(value, row.title)) direct.push(row);
      else if (match(value, row.title + " " + row.hint + " " + row.text)) related.push(row);
    }
    const rows = direct.concat(related);
    const total = rows.length;
    $("hits").replaceChildren(...rows.slice(0, 60).map(r => {
      const li = node("li");
      const a = link(r.dest, r.title);
      a.append(node("span", r.hint));
      li.append(a);
      return li;
    }));
    stat("found", !total ? "No matches. Try fewer words." :
      (total > 60 ? "First 60 of " : "") + total + (total === 1 ? " result" : " results"));
    $("hits").scrollTop = 0;
  }
  function openSearch() {
    menu(false);
    $("finder").showModal();
    $("query").focus();
    $("query").select();
    search();
  }
  $("search").onclick = openSearch;
  $("end-search").onclick = () => $("finder").close();
  $("query").oninput = search;
  $("finder").addEventListener("keydown", e => {
    if (e.key === "Escape") {
      e.preventDefault();
      $("finder").close();
      return;
    }
    const hits = select("a", $("hits"));
    if (e.key === "Enter" && e.target === $("query")) {
      e.preventDefault();
      hits[0]?.click();
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const next = hits.indexOf(e.target) + (e.key === "ArrowDown" ? 1 : -1);
      (next < 0 ? $("query") : hits[Math.min(hits.length - 1, next)])?.focus();
    }
  });
  function menu(show) {
    $("open-menu").setAttribute("aria-expanded", String(show));
    $("chapters").classList.toggle("open", show);
  }
  $("open-menu").onclick = e => menu(e.currentTarget.getAttribute("aria-expanded") !== "true");
  document.addEventListener("keydown", e => {
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || $("finder").open) return;
    if (e.key === "Escape" && $("chapters").classList.contains("open")) {
      menu(false);
      $("open-menu").focus();
    }
    if (e.key === "/" && !e.target.matches("input,select,textarea,[contenteditable]")) {
      e.preventDefault();
      openSearch();
    }
  });
  $("print").onclick = () => window.print();

  function showFile(name, line) {
    const output = $("source");
    output.replaceChildren();
    if (!Object.hasOwn(data.files, name)) return;
    const text = data.files[name];
    const code = codeBlock(text);
    code.className = "source-code";
    code.tabIndex = 0;
    code.setAttribute("aria-label", name);
    code.setAttribute("role", "region");
    if (Number.isSafeInteger(line) && line >= 1) {
      const parts = text.split("\n");
      if (line <= parts.length) {
        const marked = node("mark", parts[line - 1]);
        code.firstChild.replaceChildren(parts.slice(0, line - 1).join("\n") + (line > 1 ? "\n" : ""),
          marked, (line === parts.length ? "" : "\n") + parts.slice(line).join("\n"));
      }
    }
    const label = node("div", undefined, "copy-line");
    label.append(link("files/" + name, name), copy(text, "Copy file"));
    output.append(label, code, node("p", "SHA-256  " + data.hashes[name], "digest"));
    if (code.querySelector("mark")) {
      requestAnimationFrame(() => {
        const box = code.getBoundingClientRect();
        code.scrollTop = code.querySelector("mark").getBoundingClientRect().top - box.top - box.height / 3;
      });
    }
  }
  function listFiles(name, line) {
    const selected = files.filter(f => match($("file-filter").value, f));
    const picker = $("file-pick");
    picker.replaceChildren();
    stat("file-count", selected.length === 0 ? "No files found" : "File · " + selected.length + " paths");
    picker.disabled = !selected.length;
    for (const key of selected) option(picker, key, key);
    if (selected.includes(name)) picker.value = name;
    showFile(picker.value, line);
  }
  function showItem(key) {
    const item = lookup.get(key);
    const result = $("description");
    result.replaceChildren();
    if (!item) return;
    const header = node("div", undefined, "copy-line");
    header.append(link("api/" + key, key), copy(key, "Copy path"));
    result.append(header);
    if (item.change !== "same") {
      result.append(node("p", item.change === "new" ? "New in preview 2" : "Extended in preview 2", "revision"));
    }
    if (item.notes) result.append(node("p", item.notes, "doc-string"));
    if (item.previous) {
      const old = item.previous;
      const changes = node("details");
      changes.append(node("summary", "Compare with preview 1"));
      if (old.signature !== item.signature) {
        changes.append(node("p", "Previous declaration"), codeBlock(old.signature));
      }
      for (const group of ["associated", "implementations"]) {
        const added = item[group].filter(value => !old[group].includes(value));
        if (added.length) changes.append(node("p", "Added in preview 2"), codeBlock(added.join("\n\n")));
      }
      result.append(changes);
    }
    result.append(codeBlock(item.signature));
    for (const [title, values] of [
      ["Associated declarations", item.associated], ["Implementations", item.implementations]]) {
      if (!values.length) continue;
      result.append(node("h2", title), codeBlock(values.join("\n\n")));
    }
    result.append(link("files/" + item.file + "@" + item.line, "Go to source · " + item.file + " · line " + item.line));
  }
  function listItems(key) {
    const picker = $("api-pick");
    picker.replaceChildren();
    for (const [name, item] of lookup) {
      if ($("api-change").value && item.change !== $("api-change").value) continue;
      if ($("crate").value && item.crate !== $("crate").value) continue;
      if (match($("item-filter").value, [name, item.signature, ...item.associated].join(" "))) {
        option(picker, name, name);
      }
    }
    const total = picker.options.length;
    stat("api-count", total ? "Item · " + total + " paths" : "No items found");
    picker.disabled = !total;
    if (select("option", picker).some(element => element.value === key)) picker.value = key;
    showItem(picker.value);
  }
  $("api-pick").onchange = () => showItem($("api-pick").value);
  $("file-pick").onchange = () => showFile($("file-pick").value);
  $("file-filter").oninput = () => listFiles();
  $("item-filter").oninput = () => listItems();
  $("crate").onchange = () => listItems();
  $("api-change").onchange = () => listItems();
  const calls = [
    [4, "The owner recognizes this person. The read returns only the state, version and record URN."],
    [2, "The host has no matching agent enrollment. A signed identity alone cannot open the record."],
    [4, "A current enrollment covers this agent and the exact record. This is the second read."],
    [1, "The owner withdrew access. The previously enrolled agent can no longer read."],
    [1, "Access is still withdrawn. The person also receives no record."],
  ];
  function trace() {
    const [granted, reason] = calls[$("scenario").selectedIndex];
    const success = ["Verified", "Current", "Approved", "Read"];
    select("#read-track li").forEach((el, i) => {
      el.className = i < granted ? "pass" : i === granted ? "stop" : "off";
      el.querySelector("span").textContent = i < granted ? success[i] : i === granted ? "Closed" : "Skipped";
    });
    stat("answer", granted === 4 ? "Running · v14" : "Read refused");
    stat("explain", reason);
  }
  $("scenario").onchange = trace;
  trace();
  // Display instrumented observations. Never predict a result in the browser.
  const cases = data.files["rust/inventory/reads-1.27.jsonl"].trimEnd().split("\n").map(line => JSON.parse(line));
  const dimensions = ["actor", "transport", "limit", "load", "condition", "present"];
  const replies = {
    returned: ["Running · version 14", "Ok(Some(status))", "200 · structuredContent"],
    absent: ["Authorized absence", "Ok(None)", "200 · not_found"],
    refused: ["Read refused", "Err(ReadError::Refused)", "200 · forbidden"],
    uncertain: ["Outcome withheld", "Err(ReadError::Uncertain)", "503 · empty body"],
    capacity: ["Record at capacity", "Err(ReadError::Capacity)", "200 · capacity_exhausted"],
  };
  function reason(row) {
    if (row.decision === "capacity") {
      return "Another read holds this job’s only slot. No owner transaction opened or examined access.";
    }
    if (!row.opened) {
      return "This job was already full. The closing time check failed, so the caller receives no capacity decision either.";
    }
    if (row.condition === "late") {
      return "The transaction finished, but the closing time check failed. The host must discard the answer.";
    }
    if (row.condition === "unenrolled") return "The owner could not confirm this caller’s independent enrollment.";
    if (row.condition === "withdrawn") return "Access was withdrawn before the lookup. The record stays private.";
    if (row.condition === "key_required") return "This job requires a private attempt key. Both example requests are unkeyed.";
    if (row.condition === "withdraw_during") return "The owner checked again after the lookup and saw the withdrawal. Nothing leaves.";
    if (row.condition === "finish_failed") return "The owner could not confirm finalization. The host cannot release the result.";
    if (!row.present) return "The caller was authorized, the lookup found no job and finalization succeeded.";
    return (row.load === "neighbor" && row.limit ? "The other job has its own slot. " : "") +
      "Authority stayed current. Only the approved job URN, state and version may leave.";
  }
  function displayRead(number) {
    if (number !== undefined) {
      const selected = cases[number - 1] || cases[0];
      for (const key of dimensions) $("case-" + key).value = String(selected[key]);
    }
    const matches = row => dimensions.every(key => String(row[key]) === $("case-" + key).value);
    const index = cases.findIndex(matches);
    const row = cases[index];
    const other = cases.findIndex(r => r.transport !== row.transport &&
      dimensions.every(k => k === "transport" || r[k] === row[k]));
    const shown = row.decision === "returned" || row.decision === "absent";
    const steps = [
      [row.opened ? "Opened" : "Skipped", row.opened ? "pass" : "stop"],
      [row.loaded ? (row.present ? "Found" : "Empty") : "Skipped", row.loaded ? "pass" : "off"],
      [row.finished ? "Finished" : row.discarded ? "Discarded" : "Skipped",
        row.finished ? "pass" : row.discarded ? "stop" : "off"],
      [shown ? (row.present ? "Status" : "Absence") : "Withheld", shown ? "pass" : "stop"],
    ];
    select("#case-track li").forEach((li, i) => {
      li.querySelector("span").textContent = steps[i][0];
      li.className = steps[i][1];
    });
    const [title, rust, mcp] = replies[row.decision];
    stat("case-title", title);
    stat("case-detail", reason(row));
    stat("rust-reply", rust);
    stat("mcp-reply", mcp);
    for (const transport of ["rust", "mcp"]) {
      const active = row.transport === transport;
      $("via-" + transport).classList.toggle("chosen", active);
      $("via-" + transport).querySelector("dt").textContent =
        (transport === "rust" ? "Rust result" : "MCP response") + (active ? " · selected" : "");
    }
    $("case-source").setAttribute("href", "#files/rust/inventory/reads-1.27.jsonl@" + (index+1));
    stat("case-source", "Observation " + (index+1) + " of " + cases.length);
    $("case-other").setAttribute("href", "#reads/" + (other+1));
    stat("case-other", row.transport === "rust" ? "View the MCP call" : "View the Rust call");
  }
  for (const field of dimensions) $("case-" + field).onchange = () => displayRead();
  $("case-reset").onclick = () => displayRead(1);
  const fixtures = path => JSON.parse(data.files["rust/geometry/tests/fixtures/" + path + ".json"]);
  const addresses = fixtures("geometry-v1");
  const peaks = fixtures("geometry-crosscheck").concentration;
  const binary = item => item.home.toString(2).padStart(24, "0");
  for (const [i, point] of addresses.entries()) {
    option($("record-key"), point.orgId + " / " + point.subject, String(i));
  }
  function address() {
    const point = addresses[$("record-key").selectedIndex];
    const bits = binary(point);
    const level = $("depth").valueAsNumber;
    const selected = bits.slice(0, level);
    const siblings = addresses.filter(a => a !== point && binary(a).startsWith(selected));
    const shared = siblings.find(a => a.home === point.home);
    const stage = $("key-summary").querySelector(".bits");
    stage.replaceChildren(...[...bits].map((b, i) => node("span", b, i < level ? "fixed" : "free")));
    stat("level", level + (level === 1 ? " bit" : " bits"));
    stat("home", point.name);
    stat("prefix", selected || "root");
    stat("cells", count(2 ** level));
    stat("key-detail", shared ? shared.subject + " shares this home. Preserve both complete keys."
      : siblings.length === 0 ? "This example is alone in its cell among the eight addresses."
      : (siblings.length + 1) + " of the eight examples are in this cell.");
  }
  $("record-key").onchange = address;
  $("depth").oninput = address;
  $("collision").onclick = () => {
    $("record-key").selectedIndex = addresses.findIndex(a => a.subject.endsWith(":3642"));
    $("depth").value = "24";
    address();
  };
  address();
  const ratio = x => x.toFixed(3) + "×";
  function demand() {
    const peak = peaks[$("population-depth").selectedIndex];
    const equal = peak.uniformPeakShare * peak.groups;
    const typical = peak.popularPeakShare * peak.groups;
    $("uniform-bar").value = equal;
    $("skew-bar").value = typical;
    stat("uniform", ratio(equal));
    stat("skew", ratio(typical));
    stat("peak-detail", "At depth " + peak.depth + " the largest population is " + count(peak.maxUsers) +
      " profiles. The busiest cell carries " + count(peak.maxWeight) + " weighted units.");
  }
  const peakTable = node("table");
  const head = peakTable.createTHead().insertRow();
  for (const label of ["Depth", "Cells", "Peak profiles", "Equal peak", "Popular peak"]) {
    const title = node("th", label);
    title.scope = "col";
    head.append(title);
  }
  const values = peakTable.createTBody();
  for (const p of peaks) {
    option($("population-depth"), count(p.groups) + (p.groups === 1 ? " cell" : " cells"), p.depth);
    const row = values.insertRow();
    for (const v of [p.depth, count(p.groups), count(p.maxUsers),
      ratio(p.uniformPeakShare * p.groups), ratio(p.popularPeakShare * p.groups)]) row.insertCell().textContent = v;
  }
  $("census-print").append(peakTable);
  $("population-depth").value = "12";
  $("population-depth").onchange = demand;
  demand();
  const namespaces = new Map();
  for (const item of data.api) {
    const core = item.path.split("::");
    const name = item.crate + (core.length === 2 ? "::" + core[0] : "");
    if (!namespaces.has(name)) namespaces.set(name, []);
    namespaces.get(name).push(core.at(-1));
  }
  for (const [name, items] of namespaces) {
    const entry = node("div", undefined, "namespace");
    entry.append(node("strong", name), node("p", items.join(", ")));
    $("api-print").append(entry);
  }
  for (const block of select("article pre > code")) {
    const parent = block.parentElement;
    const ribbon = node("div", undefined, "snippet");
    const lang = block.className.replace(/^language-/, "");
    ribbon.append(node("span", lang || "Example"), copy(block.textContent, "Copy"));
    parent.before(ribbon);
  }

  // Only a table wider than the reading column needs a keyboard stop.
  // Recheck on resize, chapter changes and font loading.
  function tableAccess(box) {
    const scrolls = box.clientWidth > 0 && box.scrollWidth > box.clientWidth;
    if (!scrolls) {
      for (const key of ["tabindex", "role", "aria-label"]) box.removeAttribute(key);
      return;
    }
    let heading = box.previousElementSibling;
    while (heading && !heading.matches("h1,h2,h3,h4")) heading = heading.previousElementSibling;
    const name = heading?.textContent || box.closest("article").dataset.title;
    box.tabIndex = 0;
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", name + " · Scroll table with the left and right arrows");
  }
  const tableObserver = new ResizeObserver(entries => {
    for (const {target} of entries) tableAccess(target.closest(".table-wrap"));
  });
  for (const box of select(".table-wrap")) {
    tableObserver.observe(box);
    tableObserver.observe(box.querySelector("table"));
  }

  function show(focus) {
    let raw = "";
    try { raw = decodeURIComponent(location.hash.slice(1)); } catch { /* Unrecognized links go home. */ }
    if (raw === "handbook" && document.querySelector("article.current")) {
      $("handbook").focus({preventScroll:true});
      window.scrollTo(0, 0);
      return;
    }
    let [key, ...parts] = raw.split("/");
    const target = $(key);
    if (target?.closest("article")) key = target.closest("article").id;
    if (!chapter.has(key)) key = "welcome";
    const current = chapter.get(key);
    const path = parts.join("/");
    if (target === $("layers")) maps.layer(path);
    if (target === $("imports")) maps.importPath(path);
    if (key === "reads" && (!target || target === current)) {
      const id = parts.join("/");
      displayRead(/^[1-9][0-9]{0,2}$/.test(id) ? Number(id) : 1);
    }
    if (key === "files") {
      const value = parts.join("/");
      const [file, n] = value.split("@");
      $("file-filter").value = "";
      listFiles(files.includes(file) ? file : "rust/README.md", Number(n));
    }
    if (key === "api") {
      $("item-filter").value = "";
      $("crate").value = "";
      $("api-change").value = "";
      const name = parts.join("/");
      listItems(lookup.has(name) ? name : "admetos_job_desk::Backend");
    }
    for (const page of articles) page.classList.toggle("current", page === current);
    document.documentElement.classList.add("enhanced");
    for (const box of select(".table-wrap", current)) tableAccess(box);
    menu(false);
    for (const a of select("#chapters .nav-group a")) {
      if (a.hash === "#" + key) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    }
    const active = document.querySelector("#chapters [aria-current]");
    const limits = $("chapters").getBoundingClientRect();
    const rect = active.getBoundingClientRect();
    if (rect.bottom > limits.bottom || rect.top < limits.top) {
      $("chapters").scrollTop += rect.top - limits.top - limits.height / 2;
    }
    document.title = key === "welcome" ? title : current.dataset.title + " · " + title;
    if (focus) (target?.matches(".inspector") ? target : current).focus({preventScroll: true});
    if (target && target.closest("article") === current && target !== current) {
      target.scrollIntoView({block:"start"});
    } else {
      window.scrollTo(0, 0);
    }
  }
  document.addEventListener("click", event => {
    const a = event.target.closest("a");
    if (!a || event.ctrlKey || event.altKey || event.shiftKey || event.metaKey) return;
    if ($("finder").open) $("finder").close();
    if (a.hash === location.hash) {
      event.preventDefault();
      show(true);
    }
  });
  window.addEventListener("hashchange", () => show(true));
  show(false);
})();
