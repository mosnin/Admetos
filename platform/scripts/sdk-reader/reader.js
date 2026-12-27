// The guide is local. Navigation state contains public sections or export names only.
(() => {
  "use strict";
  const $ = (id) => document.getElementById(id);
  const all = (sel, scope = document) => Array.from(scope.querySelectorAll(sel));
  const { assets, api, project } = JSON.parse($("materials").textContent);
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
    const line = row.python ? "from " + path + " import " + name :
      "import " + (typed ? "type " : "") + "{ " + name + ' } from "' + path + '";';
    const sharing = entries.filter((entry) => entry.name === name && entry.path !== path);
    const kind = row.python ? "Python" : typed ? "Type only" : "Value";
    $("signature").append(el("h2", name), el("span", path + "  /  " + kind, "fine"));
    if (row.python) {
      const intro = el("p", path.endsWith(".https") ? "Install the gateway extra. " : "");
      intro.append(link("python", "Use the Python caller →"));
      $("signature").append(intro);
    }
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
      " exports across TypeScript and Python, counting re-exports." : "No matching export. Clear the name or change the package path.");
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
  function bars(target, rows, max = Math.max(...rows.map((r) => r[1]))) {
    $(target).replaceChildren(...rows.map(([label, value, text]) => {
      const row = el("div", null, "bar-row"), track = el("span", null, "track"), fill = el("i");
      fill.style.width = (value * 100 / max) + "%";
      if (!value) fill.style.display = "none";
      track.append(fill);
      row.append(el("span", label, "bar-label"), track, el("span", text ?? count(value), "bar-value"));
      return row;
    }));
  }
  // The bars use retained observations. No service, credentials or request
  // timings are needed to compare the costs of two query strategies.
  function preparePullReview() {
    const variants = JSON.parse(assets["evidence/pull-node22.json"]).variants;
    const cases = {
      exact: "Ten matching events", app: "App prefix", entity: "Entity prefix",
      cross: "Any app, same verb", anyVerb: "Any app or verb", absent: "No matching type",
      later: "Five remaining", empty: "Empty queue", large: "One large item",
      ten: "Ten large items", hundred: "100 large items", stalled: "All large items delayed",
      expired: "250 final attempts", capped: "Over 10,000 waiting", delayed: "500 delayed",
      full: "1,000 outstanding", middle: "4,000 remaining", hot: "One subject",
      blocked: "One blocked subject", hidden: "Hidden events", mixed: "Mixed subjects",
      back: "500 replays", waiting: "12,000 replays", oneDense: "One dense type",
      four: "Four dense types", five: "Five dense types", six: "Six dense types",
      sixteen: "16 dense types", seventeen: "17 dense types", broad: "130 unrelated types",
    };
    for (const [value, label] of Object.entries(cases)) $("pull-case").add(new Option(label, value));
    function compare() {
      const name = $("pull-case").value, metric = $("pull-metric").value;
      const [first, second] = $("pull-pair").value.split(" ").map(v => variants[v].report.find(row => row.name === name));
      const a = first[metric], b = second[metric];
      bars("pull-bars", [["First", a], ["Second", b]], Math.max(1, a, b));
      const difference = !a || !b ? "" : " (" + (100 * Math.abs(b - a) / a).toLocaleString("en-US", { maximumFractionDigits: 2 }) + "%)";
      const change = a === b ? "Equal for this measure" :
        count(Math.abs(b - a)) + (b > a ? " more" : " fewer") + difference + " in the second case";
      set("pull-result", change + ". Both issued " + count(first.grants) + (first.grants === 1 ? " lease" : " leases") +
        " and created " + count(first.receipts) + (first.receipts === 1 ? " receipt." : " receipts."));
    }
    for (const id of ["pull-case", "pull-pair", "pull-metric"]) $(id).addEventListener("change", compare);
    compare();
  }
  preparePullReview();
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

  // Independent two-level recount of the archived histograms. Only these
  // measurements are known here. Never infer how a child divides again.
  const ranges = JSON.parse(assets["evidence/workload-ranges.json"]);
  const archived = JSON.parse(assets["evidence/workload-joint.json"]).plans;
  const limits = {
    joint: [244300, 2500000, 8991], equal: [244300, 2500000, 1],
    activity: [250000, 2500000, 8991], room: [250000, 3000000, 8991],
    deep: [123000, 1300000, 8991],
  };
  const inputs = ["profile-cap", "activity-cap", "busy-weight"].map($);
  const mapIndex = $("map-index"), mapGrid = $("map-grid");
  const plate = el("canvas");
  plate.width = plate.height = mapGrid.width;
  const cellSize = plate.width / 64;
  const darkMode = matchMedia("(prefers-color-scheme:dark)");
  const groupTypes = ["Within limits", "Profiles only", "Activity only", "Both exceeded"];
  const typeButtons = all("#map-totals button");
  const at = (n) => n.toString(2).padStart(12, "0");
  const point = (i) => [(i % 64) * cellSize, Math.floor(i / 64) * cellSize];
  let view;
  function review(people, activity, weight) {
    const parents = [], buckets = [[], [], [], []], splits = [];
    let unresolved = 0, peakPeople = 0, peakActivity = 0;
    const mark = (profiles, busy) => {
      const units = profiles + (weight - 1) * busy;
      const kind = (profiles > people ? 1 : 0) + (units > activity ? 2 : 0);
      return { profiles, busy, units, kind };
    };
    const child = (j) => mark(ranges.population[j], ranges.popular[j]);
    for (let i = 0; i < 4096; i++) {
      const a = child(2*i), b = child(2*i+1), parent = mark(a.profiles + b.profiles, a.busy + b.busy);
      buckets[parent.kind].push(i);
      parents.push({ parent, a, b });
      if (parent.kind) splits.push(at(i));
      for (const row of parent.kind ? [a, b] : [parent]) {
        if (row.kind) unresolved++;
        peakPeople = Math.max(peakPeople, row.profiles);
        peakActivity = Math.max(peakActivity, row.units);
      }
    }
    const cut = geometry({ geometryVersion: 1, revision: 3, depth: 12, splits });
    return { parents, buckets, unresolved, peakPeople, peakActivity, cut };
  }
  function paint() {
    const ctx = plate.getContext("2d");
    ctx.clearRect(0, 0, plate.width, plate.height);
    const palette = ["--ok", "--pop", "--act", "--both"].map((name) =>
      getComputedStyle($("map-result")).getPropertyValue(name).trim());
    for (const [i, { parent }] of view.parents.entries()) {
      const [x, y] = point(i);
      ctx.fillStyle = palette[parent.kind];
      const pad = parent.kind === 3 ? 0 : 1;
      ctx.fillRect(x+pad, y+pad, cellSize-2*pad, cellSize-2*pad);
      if (parent.kind === 1) ctx.clearRect(x+5, y+2, 6, 4);
      if (parent.kind === 2) ctx.clearRect(x+2, y+5, 4, 6);
    }
  }
  function inspect(next = +mapIndex.value) {
    const i = Math.min(4095, Math.max(0, next));
    mapIndex.value = String(i);
    const ctx = mapGrid.getContext("2d");
    ctx.clearRect(0, 0, mapGrid.width, mapGrid.height);
    ctx.drawImage(plate, 0, 0);
    const [x, y] = point(i);
    // A contrasting reticle remains visible at a densely packed corner.
    for (const [color, size] of [["#15151b", 9], ["#fff", 4]]) {
      ctx.strokeStyle = color;
      ctx.lineWidth = size;
      ctx.beginPath();
      for (const dir of [-1, 1]) {
        ctx.moveTo(x+8+dir*24, y+8);
        ctx.lineTo(x+8+dir*70, y+8);
        ctx.moveTo(x+8, y+8+dir*24);
        ctx.lineTo(x+8, y+8+dir*70);
      }
      ctx.stroke();
      ctx.strokeRect(x-6, y-6, 28, 28);
    }
    const { parent, a, b } = view.parents[i];
    const number = "Group " + count(i);
    mapIndex.setAttribute("aria-valuetext", number + " of 0 through 4,095. " + groupTypes[parent.kind]);
    set("group-number", number + " · " + at(i));
    const action = !parent.kind ? "Keep this group." : a.kind || b.kind ?
      "A child still exceeds a limit." : "Both children fit.";
    set("group-detail", groupTypes[parent.kind] + ". " + action);
    const stats = [["Parent", parent], ["Child 0", a], ["Child 1", b]];
    $("group-loads").replaceChildren(...stats.map(([label, row]) => {
      const node = el("div");
      node.append(el("dt", label), el("dd", count(row.profiles) + " profiles · " + count(row.units) + " units",
        row.kind ? "reason" : ""));
      return node;
    }));
  }
  function joint() {
    const valid = inputs.every((n) => n.checkValidity() && Number.isSafeInteger(n.valueAsNumber));
    $("map-result").hidden = !valid;
    $("map-outcome").classList.toggle("reason", !valid);
    if (!valid) {
      set("map-outcome", "Enter positive whole numbers up to one billion profiles, ten trillion units and one million units per busy profile.");
      return;
    }
    view = review(...inputs.map((n) => n.valueAsNumber));
    const groups = view.cut.cellCount;
    if (view.unresolved) {
      $("map-outcome").classList.add("reason");
      const minimum = groups + view.unresolved;
      set("map-outcome", "Hold. " + count(view.unresolved) + (view.unresolved === 1 ? " child needs" : " children need") +
        " deeper counts. Any feasible refinement needs at least " + count(minimum) + " groups." +
        (minimum > 8192 ? " This exceeds the split budget." : ""));
    } else {
      set("map-outcome", (groups === 4096 ? "Keep " : "Review ") + count(groups) + " groups. The peaks are " +
        count(view.peakPeople) + " profiles and " + count(view.peakActivity) + " units.");
    }
    typeButtons.forEach((button, k) => {
      const size = view.buckets[k].length;
      button.querySelector("b").textContent = count(size);
      button.setAttribute("aria-label", groupTypes[k] + ", " + count(size) + " groups. Select next match");
      button.disabled = size === 0;
    });
    paint();
    inspect();
  }
  inputs.forEach((input) => input.addEventListener("input", joint));
  all("[data-limits]").forEach((button) => button.addEventListener("click", () => {
    inputs.forEach((input, i) => { input.value = String(limits[button.dataset.limits][i]); });
    joint();
  }));
  typeButtons.forEach((button, k) => button.addEventListener("click", () => {
    const matches = view.buckets[k];
    inspect(matches.find((i) => i > +mapIndex.value) ?? matches[0]);
  }));
  mapGrid.addEventListener("click", (e) => {
    const rect = mapGrid.getBoundingClientRect();
    const atAxis = (n, span) => Math.min(63, Math.max(0, Math.floor(n*64/span)));
    inspect(atAxis(e.clientX-rect.left, rect.width) + 64*atAxis(e.clientY-rect.top, rect.height));
  });
  mapIndex.addEventListener("input", () => inspect());
  mapIndex.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      inspect(+mapIndex.value + (e.key === "ArrowDown" ? 64 : -64));
    }
  });
  darkMode.addEventListener("change", () => { if (view) { paint(); inspect(); } });
  joint();
  // Compare the result for the recorded inputs even on a browser that
  // restores different form values after a reload.
  const reference = review(...limits.joint), expected = archived.find((a) => a.name === "joint");
  if (reference.unresolved || reference.cut.cellCount !== expected.groups ||
      reference.peakPeople !== expected.peaks[0] || reference.peakActivity !== expected.peaks[1]) {
    throw Error("The joint counts differ from the installed SDK review.");
  }

  setupHistory({ $, all, set, count, assets, ranges });
  setupIntervals({ $, all, el, set, count, assets });
  setupReturn({ $, all, el, set, count, assets });
  setupWeb({ $, assets, el, set });
  setupProject({ $, set, el, project });
  setupRegistration({ $, assets, count, bars, set, el });
  setupWriter({ $, assets, count, bars, set, el });
  setupWebhookReview({ $, assets, count, bars, set, el });
  setupSlotReview({ $, assets, count, bars, set, el });
  setupTurnReplay({ $, assets, el, set });
  setupFirstRead({ $, assets, el, set, homeOf, count });
  setupGroupedReads({ $, assets, set, count, el, bars });
  setupAttachment({ $, assets, set, count, el });
  setupMeter({ $, assets, set, count, el });
  setupAdoption({ $, assets, el, set });
  setupDirectory({ $, assets, set, count, bars });
  setupInterruptions({ $, assets, el, set });
  setupDemand({ $, el, set, count, homeOf });
  const showGatePair = setupPair({ $, assets, set, el, count });
  setupPressure({ $, all, el, set });
  setupTransfer({ $, el, set, count, assets, homeOf, HOME_BITS });

  // A two-pool illustration of the retained experiment. Evaluate a
  // single snapshot on paper and compare its extrema with the SDK run.
  const fleet = JSON.parse(assets["evidence/fleet-node22.json"]);
  const reports = new Map(fleet.rows.map(row => [row.name, row.review.rolling]));
  const poolSize = 2048, threshold = 6144;
  const eastInput = $("roll-east"), westInput = $("roll-west"), strategy = $("roll-mode");
  const uniform = 4096 - fleet.groups[0] - fleet.groups[1];
  function snapshot(mode, east, west) {
    const active = 4096 + (mode === "overlap" ? east + west : 0);
    const old = k => mode === "second" ? 0 : mode === "overlap" ? poolSize : poolSize - k;
    const fresh = k => mode === "first" ? 0 : k;
    const values = [active + old(east) + fresh(west), active + old(west) + fresh(east), active];
    const excess = values.reduce((sum, load, i) => sum + (load > threshold ? (fleet.groups[i] ?? uniform) : 0), 0);
    return { active, values, excess };
  }
  for (const mode of ["exclusive", "overlap", "first", "second"]) {
    const corners = [0, poolSize].flatMap(a => [0, poolSize].map(b => snapshot(mode, a, b)));
    const expected = reports.get(mode);
    if (Math.max(...corners.flatMap(s => s.values)) !== expected.perCell ||
        Math.max(...corners.map(s => s.active)) * 128 !== expected.total ||
        Math.max(...corners.map(s => s.active)) * 32 !== expected.perWorkspace ||
        threshold !== reports.get("first").perCell ||
        fleet.groups[0] !== reference.cut.layout.splits.filter(p => p.startsWith("0")).length ||
        uniform !== reference.buckets[0].length) throw Error("Fleet controls disagree with the replay");
  }
  function rollout() {
    const east = +eastInput.value, west = +westInput.value, mode = strategy.value;
    const { active, values, excess } = snapshot(mode, east, west);
    set("east-count", count(east) + " / 2,048");
    set("west-count", count(west) + " / 2,048");
    set("roll-active", count(active));
    set("roll-excess", count(excess));
    bars("rolling-meters", ["Left half", "Right half", "Uniform"].map((name, i) => [name, values[i]]), 2 * threshold);
    all("#rolling-meters .bar-row").forEach((row, i) => {
      row.classList.toggle("reason", values[i] > threshold);
    });
    const now = Math.max(...values);
    const worst = reports.get(mode).perCell;
    set("roll-status", "Current peak " + count(now) + " · " + count(excess) + " groups over limit");
    $("roll-status").classList.toggle("reason", excess > 0);
    const risk = worst > threshold
      ? "Even a safe instant cannot clear this rollout."
      : "This stage fits if the barrier is enforced.";
    const other = active > 4096 ? " Total and workspace bounds also exceed their budgets." : "";
    set("roll-summary", "Across all timings the peak can reach " + count(worst) + ". " + risk + other);
  }
  for (const control of [eastInput, westInput, strategy]) control.addEventListener("input", rollout);
  all("[data-ramp]").forEach(button => button.addEventListener("click", () => {
    [eastInput.value, westInput.value] = button.dataset.ramp.split(",");
    rollout();
  }));
  rollout();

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
    if (page.id === "gate-pair") showGatePair();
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
