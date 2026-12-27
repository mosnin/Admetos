// Calculate from the same exported SDK as the installed app and the retained census.
// The provider-facing guide does not need the schema or credential runtimes.
function setupHistory({ $, all, set, count, assets, ranges }) {
  const saved = JSON.parse(assets["evidence/history-node22.json"]);
  const choice = $("series-choice"), slider = $("price-index");
  const controls = ["rent-price", "open-price", "retire-price"].map($);
  const buttons = all("[data-curve]");
  const layout = (depth, splits = []) => ({ geometryVersion: 1, revision: 1, depth, splits });
  const prefixes = Array.from({ length: 4096 }, (_, i) => i.toString(2).padStart(12, "0"));
  const profiles = prefixes.map((_, i) => ranges.population[2*i] + ranges.population[2*i+1]);
  const active = prefixes.map((_, i) => ranges.popular[2*i] + ranges.popular[2*i+1]);
  function measured(shift, weight) {
    return layout(12, prefixes.filter((_, i) =>
      profiles[i] > 244300 || profiles[i] + weight * active[(i+shift) % 4096] > 2500000));
  }
  const hot = measured(0, 8990), quiet = measured(0, 0), single = layout(0);
  const intervalMs = saved.intervalMs, scope = { appId: "demo", domain: "simulation" };
  const samples = new Map();
  function history(key) {
    if (!samples.has(key)) {
      const windows = Array.from({ length: 96 }, (_, i) => {
        let required = hot;
        if (key === "rotating") required = measured(257*i, 8990);
        if ((key === "alternating" && i % 2) || (key === "short" && i !== 3) ||
            (key === "gap" && i % 9)) required = quiet;
        if (key === "expansion" && (i < 8 || i >= 72)) required = single;
        return { ...scope, snapshot: "data-" + i, start: i * intervalMs, end: (i+1) * intervalMs, required };
      });
      samples.set(key, { ...scope, start: 0, end: 96 * intervalMs, intervalMs,
        initial: key === "expansion" ? single : layout(12), windows });
    }
    return samples.get(key);
  }
  let key = "delayed", result;
  const clock = i => String(Math.floor(i/4)).padStart(2, "0") + ":" + ["00", "15", "30", "45"][i % 4];
  function inspect() {
    const i = +slider.value, minimum = result.immediate.steps[i].cells;
    const { cells, splits, merges } = result[key].steps[i];
    const time = clock(i);
    set("price-time", time);
    set("price-required", count(minimum));
    set("price-live", count(cells));
    set("price-changes", count(splits + merges));
    $("price-here").setAttribute("x", i * 10);
    slider.setAttribute("aria-valuetext", time + ", " + count(minimum) + " required, " + count(cells) +
      " active, " + count(splits) + " splits and " + count(merges) + " merges");
    set("price-detail", "Solid line for active cells, dashed for required cells. At " + time + " this strategy has " +
      count(cells - minimum) + " spare, with " + count(splits) + " splits and " + count(merges) + " merges.");
  }
  function paint() {
    const peak = Math.max(...buttons.map(button => result[button.dataset.curve].peakCells));
    set("price-peak", count(peak));
    const line = steps => steps.map(({ cells }, i) => (i ? "V" : "M0 ") +
      (196 - 191 * cells / peak).toFixed(2) + "H" + (i+1)*10).join("");
    $("price-steps").setAttribute("d", line(result[key].steps) + "V200H0Z");
    $("price-minimum").setAttribute("d", line(result.immediate.steps));
    for (const button of buttons) {
      const name = button.dataset.curve;
      const item = result[name], label = button.firstElementChild.textContent;
      const changes = count(item.splits + item.merges), cost = count(item.totalCost);
      button.children[1].textContent = changes;
      button.children[2].textContent = cost;
      button.setAttribute("aria-pressed", String(key === name));
      button.setAttribute("aria-label", label + ", " + changes + " changes, " + cost + " cost units");
    }
    inspect();
  }
  function compare() {
    const ok = controls.every(input => input.checkValidity() && Number.isSafeInteger(input.valueAsNumber));
    set("price-error", ok ? "" : "Use whole prices from 1 through 9,999.");
    $("price-output").hidden = !ok;
    if (!ok) return;
    const [cell, split, merge] = controls.map(s => s.valueAsNumber);
    result = Placement.reviewLayoutHistory({ ...history(choice.value), prices: { cell, split, merge } });
    if (cell === saved.prices.cell && split === saved.prices.split && merge === saved.prices.merge) {
      for (const button of buttons) {
        const policy = button.dataset.curve;
        const reference = saved.replays[choice.value].policies[policy];
        for (const field of ["totalCost", "extraCellIntervals", "splits", "merges", "peakCells", "peakChanges"]) {
          if (result[policy][field] !== reference[field]) throw Error("History and recorded costs differ");
        }
      }
    }
    const grace = Math.floor((split + merge - 1) / cell);
    const diff = result.delayed.totalCost - result.immediate.totalCost;
    const comparison = diff === 0 ? "Immediate and delayed retirement cost the same." :
      "Delayed retirement costs " + count(Math.abs(diff)) + (diff > 0 ? " more" : " fewer") + " units than immediate tracking.";
    set("price-summary", comparison + " The delayed rule keeps an unused split for up to " + count(grace) +
      (grace === 1 ? " interval." : " intervals."));
    paint();
  }
  $("price-index").addEventListener("input", inspect);
  $("price-plot").addEventListener("click", (event) => {
    const bounds = event.currentTarget.getBoundingClientRect();
    slider.value = Math.floor((event.clientX - bounds.left) / bounds.width * 96);
    inspect();
  });
  buttons.forEach(button => button.addEventListener("click", () => { key = button.dataset.curve; paint(); }));
  controls.forEach(input => input.addEventListener("input", compare));
  choice.addEventListener("change", compare);
  $("price-default").addEventListener("click", () => {
    controls.forEach(input => { input.value = input.defaultValue; });
    compare();
  });
  compare();
}
