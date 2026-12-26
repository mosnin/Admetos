// The guide is local. Navigation state contains public sections or export names only.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const all = (sel, scope = document) => Array.from(scope.querySelectorAll(sel));
  const { assets, api } = JSON.parse($("materials").textContent);
  const examples = JSON.parse(assets["interop.json"]).placement;
  const census = JSON.parse(assets["evidence/geometry-crosscheck.json"]);
  const pages = all(".chapter"), nav = all("#chapters a");
  const mobile = matchMedia("(max-width:48rem)");
  const count = (n) => n.toLocaleString("en-US");
  const el = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text != null) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const smooth = (node) => {
    node.setAttribute("data-squircle", "");
    return node;
  };
  const link = (key, name) => {
    const a = smooth(el("a", name));
    a.href = "#" + key;
    return a;
  };
  const mark = (a, active, state = "page") =>
    active ? a.setAttribute("aria-current", state) : a.removeAttribute("aria-current");
  const set = (id, value) => { $(id).textContent = value; };
  const codeBlock = (caption, text, id) => {
    const figure = smooth(el("figure", null, "snippet"));
    const title = el("figcaption", caption);
    const button = smooth(el("button", "Copy", "copy"));
    button.dataset.copy = id;
    title.append(button);
    const pre = el("pre");
    pre.tabIndex = 0;
    const code = el("code", text);
    code.id = id;
    pre.append(code);
    figure.append(title, pre);
    return figure;
  };
  const fileLink = (key) => "data~" + key;
  const symbolLink = (path, name) => "api~" + path + "~" + name;

  // API reference. Types and value exports can differ between re-exports.
  const entries = Object.entries(api).flatMap(([path, rows]) => rows.map((s) => ({ ...s, path })));
  const paths = Object.keys(api);
  const rootPath = "@admetos/sdk/app";
  $("module").add(new Option("All " + paths.length + " paths", ""));
  paths.forEach((path) => $("module").add(new Option(path, path)));
  function describe(row) {
    $("signature").replaceChildren();
    if (!row) return;
    const { path, name, typed, docs, signature } = row;
    const line = "import " + (typed ? "type " : "") + "{ " + name + ' } from "' + path + '";';
    const sharing = entries.filter((entry) => entry.name === name && entry.path !== path);
    $("signature").append(el("h2", name), el("span", path + (typed ? "  /  Type only" : "  /  Value"), "fine"));
    if (docs) $("signature").append(el("p", docs));
    $("signature").append(codeBlock("Import", line, "public-import"), codeBlock("Declaration", signature, "public-type"));
    if (sharing.length) {
      const p = el("p", "Same name on ", "fine");
      sharing.forEach((item, i) => {
        if (i) p.append(", ");
        p.append(link(symbolLink(item.path, item.name), item.path));
      });
      $("signature").append(p);
    }
  }
  function showApi(target, direct = false) {
    const path = $("module").value, query = $("symbol").value.trim().toLowerCase();
    const matches = entries.filter((item) => (!path || item.path === path) && item.name.toLowerCase().includes(query));
    const pick = matches.find((row) => row === target) ??
      matches.find((row) => row.name.toLowerCase() === query) ?? matches[0];
    set("api-count", matches.length ? count(matches.length) + " of " + count(entries.length) +
      " exports across the three packages, counting re-exports." : "No matching export. Clear the name or change the package path.");
    const fragment = new DocumentFragment();
    let selected;
    for (const row of matches) {
      const a = link(symbolLink(row.path, row.name), row.name);
      if (!path) a.append(el("span", row.path));
      if (row === pick) { mark(a, true); selected = a; }
      fragment.append(a);
    }
    const list = $("symbols");
    const pos = direct ? list.scrollTop : 0;
    list.replaceChildren(fragment);
    list.scrollTop = pos;
    if (selected) {
      const range = list.getBoundingClientRect(), box = selected.getBoundingClientRect();
      if (box.top < range.top || box.bottom > range.bottom) list.scrollTop += box.top - range.top - list.clientHeight * 0.3;
    }
    describe(pick);
  }
  $("module").addEventListener("change", () => {
    showApi();
  });
  $("symbol").addEventListener("input", () => showApi());
  $("symbol").addEventListener("keydown", (e) => {
    if (e.key === "Enter" && $("symbols").childElementCount) $("symbols").querySelector("[aria-current]").click();
  });

  let blob;
  for (const [key, name] of [["schemas/", "Portable schemas"], ["", "Interfaces and wire examples"],
    ["evidence/", "Recorded evidence"], ["licenses/", "Licences"]]) {
    const group = el("optgroup");
    group.label = name;
    for (const file of Object.keys(assets)) {
      if (key ? file.startsWith(key) : !file.includes("/")) group.append(new Option(file.slice(key.length), file));
    }
    $("asset").append(group);
  }
  function showFile(path) {
    if (!Object.hasOwn(assets, path)) path = "evidence/summary.json";
    if (blob) URL.revokeObjectURL(blob);
    const plain = assets[path];
    $("asset").value = path;
    const data = new Blob([plain], { type: path.endsWith(".json") ? "application/json" : "text/plain" });
    $("download").href = blob = URL.createObjectURL(data);
    $("download").download = path.split("/").at(-1);
    set("contents", plain);
    set("size", count(data.size) + " bytes");
  }
  $("asset").addEventListener("change", () => { location.hash = fileLink($("asset").value); });

  // The actual packed geometry and survey APIs run with synthetic local inputs.
  const { geometry, homeName, homeOf, HOME_BITS, capacitySurvey } = Placement;
  for (const example of examples) {
    const cut = geometry({ geometryVersion: 1, revision: 1, depth: 12, splits: [] });
    const route = cut.route(example.orgId, example.subject);
    if (route.home !== example.home || homeName(route.home) !== example.name || route.cell !== example.cell) {
      throw new Error("Packed SDK disagrees with placement vectors");
    }
  }
  let layout, current;
  function address(change) {
    const org = $("org").value, subject = $("urn").value;
    if (!change) {
      layout = geometry({ geometryVersion: 1, revision: 1, depth: Number($("depth").value), splits: [] });
      current = undefined;
    }
    $("org").removeAttribute("aria-invalid");
    $("urn").removeAttribute("aria-invalid");
    try {
      const before = current;
      if (change === "split") layout = layout.split(before.cell);
      if (change === "merge") layout = layout.merge(before.cell.slice(0, -1));
      current = layout.route(org, subject);
      if (change && before.home !== current.home) throw new Error("Home changed unexpectedly");
      const bits = current.home.toString(2).padStart(HOME_BITS, "0");
      set("address-error", "");
      $("address-result").hidden = false;
      set("home", homeName(current.home));
      set("groups", count(layout.cellCount));
      set("prefix", current.cell.length + " bits");
      set("revision", count(current.revision));
      $("bits").replaceChildren(...[...bits].map((bit, i) => el("span", bit, i < current.cell.length ? "lead" : "")));
      set("route", (change ? "Home unchanged. " : "") + "Group " + (current.cell || "root") + " covers " +
        count(2 ** (HOME_BITS - current.cell.length)) + (current.cell.length === HOME_BITS ? " home." : " homes.") +
        (change ? " Previously " + (before.cell || "root") + "." : ""));
      $("split").disabled = current.cell.length === HOME_BITS;
      $("merge").disabled = current.cell.length === layout.layout.depth;
    } catch (error) {
      set("address-error", error.message.includes("workspace") ?
        "Enter a workspace id without control characters." : "Enter a record name such as urn:admetos:demo:profile:0.");
      $(error.message.includes("workspace") ? "org" : "urn").setAttribute("aria-invalid", "true");
      $("address-result").hidden = $("split").disabled = $("merge").disabled = true;
    }
  }
  for (const id of ["org", "urn", "depth"]) $(id).addEventListener("input", () => address());
  for (const name of ["split", "merge"]) $(name).addEventListener("click", () => address(name));
  function vector(n) {
    $("org").value = examples[n].orgId;
    $("urn").value = examples[n].subject;
    address();
  }
  $("reset").addEventListener("click", () => { $("depth").value = "12"; vector(0); });
  all("[data-vector]").forEach((node) => node.addEventListener("click", () => vector(Number(node.dataset.vector))));
  function bars(target, rows) {
    const max = Math.max(...rows.map((r) => r[1]));
    $(target).replaceChildren(...rows.map(([label, value, text]) => {
      const row = el("div", null, "bar-row"), track = el("span", null, "track"), fill = el("i");
      fill.style.width = (value * 100 / max) + "%";
      track.append(fill);
      row.append(el("span", label, "bar-label"), track, el("span", text ?? count(value), "bar-value"));
      return row;
    }));
  }
  function survey() {
    const mode = $("workload").value, limit = $("capacity").valueAsNumber;
    if (!$("capacity").checkValidity() || !Number.isSafeInteger(limit)) {
      set("survey-stats", "Choose a whole number from 1 to 1,000,000,000.");
      $("bars").replaceChildren();
      set("workload-caption", "");
      return;
    }
    const total = mode === "5" ? 5 : 4096;
    const loads = new Map();
    let units = 0;
    for (let i = 0; i < total; i++) {
      const home = homeOf("org_example1", "urn:admetos:demo:profile:" + (mode === "hot" ? 0 : i));
      const weight = mode === "weighted" && i < 16 ? 128 : 1;
      loads.set(home, (loads.get(home) ?? 0) + weight);
      units += weight;
    }
    const test = capacitySurvey(geometry(), { capacity: limit, expectedHomes: loads.size, expectedUnits: units, maxNewSplits: 4096 });
    for (const [home, demand] of [...loads].sort((a, b) => a[0] - b[0])) test.add(home, demand);
    const plan = test.finish();
    const heading = plan.kind === "hold" ? (plan.reason === "overloaded_home"
      ? "Hold. At least one home alone exceeds the limit." : "Hold. This change exceeds the review limit.")
      : plan.kind === "fits" ? "Fits in one group." :
        "Review a change to " + count(plan.proposed.cellCount) + " groups.";
    set("survey-stats", heading);
    $("survey-stats").classList.toggle("reason", plan.kind === "hold");
    const rows = [["Ceiling", limit], ["Current peak", plan.stats.peakBefore]];
    if (plan.kind === "review") rows.push(["New peak", plan.stats.peakAfter]);
    bars("bars", rows);
    set("workload-caption", count(units) + " units across " + count(loads.size) + (loads.size === 1 ? " home." : " homes.") +
      (mode === "weighted" ? " The first 16 profiles carry 128 units each. The rest carry one each." : "") +
      (plan.kind === "review" ? " The minimum refinement requires " + count(plan.stats.requiredSplits) +
        (plan.stats.requiredSplits === 1 ? " split." : " splits.") : ""));
  }
  function recount() {
    const row = census.concentration.find((r) => r.depth === Number($("level").value));
    const equal = row.uniformPeakShare * row.groups, skew = row.popularPeakShare * row.groups;
    const format = (n) => n.toFixed(n < 10 ? 3 : 1) + "×";
    set("census-summary", count(row.groups) + (row.groups === 1 ? " group. " : " groups. ") +
      "Busiest by population, " + count(row.maxUsers) + " profiles. Busiest by demand, " + count(row.maxWeight) + " units.");
    bars("census-bars", [["Mean", 1, "1×"], ["Equal peak", equal, format(equal)], ["Weighted peak", skew, format(skew)]]);
  }
  census.concentration.forEach((r) => $("level").add(new Option(r.depth + " bits", String(r.depth))));
  $("level").value = "12";
  $("level").addEventListener("change", recount);
  $("workload").addEventListener("change", survey);
  $("capacity").addEventListener("input", survey);
  address();
  survey();
  recount();

  // Collect public, static search terms once. Never index the form inputs.
  const sections = [];
  for (const page of pages) {
    let currentSection;
    for (const node of page.children) {
      if (node.matches("h1,h2,h3")) {
        currentSection = {
          key: node.id === page.id + "-title" ? page.id : node.id, title: node.textContent,
          context: page.dataset.title, body: "",
        };
        sections.push(currentSection);
      } else if (currentSection && !node.matches(".pager,.examples,.screen")) {
        currentSection.body += " " + node.textContent.replace(/\s+/g, " ").trim();
      }
    }
  }
  const searchIndex = [
    ...sections,
    ...entries.map((row) => ({ key: symbolLink(row.path, row.name), title: row.name, context: row.path, body: "" })),
    ...Object.keys(assets).map((key) => ({ key: fileLink(key), title: key, context: "Local file", body: "" })),
  ];
  function search() {
    const q = $("query").value.toLowerCase().trim();
    const hits = q ? searchIndex.map((item) => {
      const name = item.title.toLowerCase();
      const rank = name === q ? 0 : name.startsWith(q) ? 1 : name.includes(q) ? 2 : item.context.toLowerCase().includes(q) ?
        3 : item.body.toLowerCase().includes(q) ? 4 : 5;
      return { item, rank };
    }).filter((v) => v.rank < 5).sort((a, b) => a.rank - b.rank).map(({ item }) => item)
      : sections.filter((s) => !s.key.includes("--"));
    set("search-status", q ? (hits.length ? (hits.length > 40 ? "First 40 of " : "") + count(hits.length) +
      (hits.length === 1 ? " match" : " matches") : "No matches. Try an export, record or chapter name.") : "Chapters");
    $("matches").replaceChildren(...hits.slice(0, 40).map((hit) => {
      const a = link(hit.key, hit.title);
      const pos = q ? hit.body.toLowerCase().indexOf(q) : -1;
      const snippet = pos >= 0 ? "  /  " + (pos > 40 ? "…" : "") + hit.body.slice(Math.max(0, pos - 36), pos + 80) : "";
      a.append(el("span", hit.context + snippet));
      return a;
    }));
    $("matches").scrollTop = 0;
  }

  function openMenu(open, refocus = true) {
    document.body.classList.toggle("nav-open", open);
    $("menu").setAttribute("aria-expanded", String(open));
    $("view").inert = open;
    if (open) $("rail").querySelector("[data-close-nav]").focus();
    else if (refocus && mobile.matches) $("menu").focus();
  }
  function find() {
    openMenu(false, false);
    $("find").showModal();
    $("query").value = "";
    $("query").focus();
    search();
  }
  $("query").addEventListener("input", search);
  all("[data-find]").forEach((b) => b.addEventListener("click", find));
  $("menu").addEventListener("click", (e) => { e.stopPropagation(); openMenu(true); });
  all("[data-close-nav]").forEach((b) => b.addEventListener("click", () => openMenu(false)));
  mobile.addEventListener("change", () => openMenu(false, false));
  $("print").addEventListener("click", () => window.print());
  $("find").querySelector("[data-close]").addEventListener("click", () => $("find").close());
  $("find").addEventListener("click", (e) => {
    if (e.target === $("find") && (e.clientY < $("find").getBoundingClientRect().top || e.clientX < $("find").getBoundingClientRect().left ||
      e.clientY > $("find").getBoundingClientRect().bottom || e.clientX > $("find").getBoundingClientRect().right)) $("find").close();
  });
  document.addEventListener("keydown", (e) => {
    if ($("find").open) {
      if (e.key === "Enter" && e.target === $("query")) $("matches").querySelector("a")?.click();
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        const items = [$("query"), ...all("#matches a")];
        const index = items.indexOf(document.activeElement);
        e.preventDefault();
        items[(index + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length].focus();
      }
    } else if (e.key === "Escape" && document.body.classList.contains("nav-open")) openMenu(false);
    else if (e.key === "/" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.target.closest("input,select,textarea,[contenteditable]")) {
      e.preventDefault();
      find();
    }
  });
  function contents(page) {
    const headings = all("h2[id],h3[id]", page);
    $("toc").replaceChildren();
    if (headings.length === 0) return;
    $("toc").append(el("h2", "On this page"));
    for (const heading of headings) {
      const a = link(heading.id, heading.textContent.replace(/^\d+\. /, ""));
      if (heading.tagName === "H3") a.className = "sub";
      $("toc").append(a);
    }
  }
  function highlight() {
    const list = all("#toc a");
    const line = $("columns").getBoundingClientRect().top + window.scrollY + 48;
    const current = list.filter((a) => $(a.hash.slice(1)).getBoundingClientRect().top <= line).at(-1);
    list.forEach((a) => mark(a, a === current, "location"));
  }
  let queued = false, previousPage = null;
  window.addEventListener("scroll", () => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { highlight(); queued = false; });
  }, { passive: true });
  function route(focus = true) {
    let key;
    try { key = decodeURIComponent(location.hash.slice(1)); } catch { key = ""; }
    const [anchor, path, symbol] = key.split("~");
    const page = pages.find((item) => item.id === anchor.split("--")[0]) ?? $("overview");
    if (key === "main") { $("main").focus(); return; }
    const section = $(anchor);
    const same = previousPage === page;
    openMenu(false, false);
    pages.forEach((p) => p.classList.toggle("current", page === p));
    nav.forEach((a) => mark(a, a.hash === "#" + page.id));
    set("label", page.dataset.title);
    set("group", page.dataset.group);
    document.title = page.dataset.title + " · Admetos SDK";
    if (page.id === "data") showFile(path);
    if (page.id === "api") {
      const entry = entries.find((r) => r.path === path && r.name === symbol);
      const matches = $("symbols").querySelectorAll("a");
      const already = entry && same && Array.from(matches).some((a) => a.hash.slice(1) === key);
      if (!already) {
        $("module").value = entry?.path ?? rootPath;
        $("symbol").value = "";
      }
      showApi(entry ?? entries.find((r) => r.path === rootPath && r.name === "defineApp"), already);
    }
    contents(page);
    if (focus && (!same || !["api", "data"].includes(page.id))) {
      const target = section && page.contains(section) && section.matches("h2,h3") ? section : page.querySelector("h1");
      target.focus({ preventScroll: true });
      if (target.tagName === "H1") window.scrollTo(0, 0);
      else target.scrollIntoView({ block: "start" });
    } else if (!focus && section && page.contains(section) && section.matches("h2,h3")) {
      section.scrollIntoView({ block: "start" });
    } else if (same && page.id === "api" && focus) {
      const heading = $("signature").querySelector("h2");
      heading?.setAttribute("tabindex", "-1");
      heading?.focus({ preventScroll: true });
      if (mobile.matches) $("signature").scrollIntoView({ block: "start" });
    }
    previousPage = page;
    highlight();
  }
  async function copy(button) {
    const node = $(button.dataset.copy);
    let success = false;
    try {
      await navigator.clipboard.writeText(node.textContent);
      success = true;
    } catch {
      const range = document.createRange();
      range.selectNodeContents(node);
      const sel = window.getSelection();
      sel.removeAllRanges();
      sel.addRange(range);
      try { success = document.execCommand("copy"); } catch { /* Leave the text selected. */ }
      if (success) sel.removeAllRanges();
    }
    button.textContent = success ? "Copied" : "Text selected";
    set("announce", success ? "Copied to clipboard" : "Use the copy shortcut to copy the selected text");
    setTimeout(() => { button.textContent = "Copy"; }, 1800);
  }
  document.addEventListener("click", (e) => {
    if (e.defaultPrevented) return;
    if (document.body.classList.contains("nav-open") && !$("rail").contains(e.target)) {
      openMenu(false);
      return;
    }
    const button = e.target.closest("[data-copy]");
    if (button) { copy(button); return; }
    const a = e.target.closest('a[href^="#"]');
    if (!a || e.altKey || e.metaKey || e.ctrlKey || e.shiftKey) return;
    if ($("find").open) $("find").close();
    e.preventDefault();
    const hash = a.getAttribute("href");
    if (hash !== location.hash) {
      try { history.pushState(null, "", hash); }
      catch { location.hash = hash; return; }
    }
    route();
  });
  window.addEventListener("hashchange", () => route());
  document.body.classList.add("active");
  route(false);
})();
