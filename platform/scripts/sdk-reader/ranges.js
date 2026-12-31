// Only the small example runs in the browser. The large comparisons below
// use the retained decisions, checked against a separate SDK installation.
function setupIntervals({ $, all, el, set, count, assets }) {
  const evidence = name => JSON.parse(assets["evidence/" + name + ".json"]).outcomes;
  const top = evidence("ranges-billion-independent").mostPopulated;
  const physical = evidence("growth-move-node22");
  const root = { appId: "demo", prefix: top.home.toString(2).padStart(24,"0") };
  const points = top.ids.map(id => Placement.address("org_example1", "urn:admetos:demo:profile:" + id));
  const n = points.length;
  if (n !== 104 || top.home !== physical.home || points.some(p => p.home !== top.home)) throw Error("Wrong home sample");
  const writers = $("interval-writers"), activity = $("interval-workload"), cap = $("interval-slots");
  const budget = $("interval-budget"), select = $("interval-inspect");
  const line = $("interval-at");
  function solve(existing, maxPositions, maxAffectedRecords, mode) {
    const rows = points.map((p, rank) => {
      let units = 1;
      if (mode === "busy" && rank >= 35 && rank <= 40) units = 12;
      if (mode === "one" && rank === 37) units = 64;
      return { ...p, units };
    });
    const units = rows.reduce((s,r) => s + r.units, 0);
    const sample = { ...root, domain: "profiles", snapshot: "guide-" + mode, records: n, units };
    // Start with equally sized contiguous intervals. Points are in the
    // exact order recovered by the independent census.
    const width = n / existing;
    const occupancy = Array.from({length:existing}, (_,i) => ({
      records: width,
      units: rows.slice(i*width,(i+1)*width).reduce((s,r) => s + r.units, 0),
    }));
    const current = { ...root, rangeVersion: 1,
      boundaries: points.filter((_,i) => i && i % width === 0) };
    const index = Intervals.indexRangeLoads(sample, rows.map(r => ({ records: 1, weight: r.units })));
    const plan = index.planGrowth({ current, occupancy, maxPositions, maxAffectedRecords });
    const result = plan.bind(sample, plan.boundaries.map(({rank,unitsBefore}) => ({
      rank, unitsBefore, previous: rows[rank-1], next: rows[rank],
    })));
    const old = Intervals.rangeDirectory(current), next = Intervals.rangeDirectory(result.partition);
    const positions = rows.map(p => next.locate(p));
    const assigned = plan.loads.map(() => 0);
    for (const [rank,pos] of positions.entries()) {
      if (plan.loads[pos].position !== old.locate(rows[rank])) throw Error("Crossed old interval");
      assigned[pos] += rows[rank].units;
    }
    if (assigned.some((w,i) => plan.loads[i].units !== w)) throw Error("Misrouted activity");
    const peak = Math.max(...occupancy.map(r => r.units));
    const survey = Intervals.rangeSurvey(sample,maxPositions,[{home:top.home,records:n,units}]);
    const aim = survey.refine(sample, survey.detail.length ? rows : []);
    const free = index.minimizePeak(maxPositions);
    return { occupancy, rows, peak, positions, plan, free, aim, decision: result.steps };
  }
  const control = solve(1,8,104,"equal");
  if (control.plan.recordCopies !== physical.growth.recordCopies ||
      control.decision.length !== physical.decisions ||
      control.plan.loads.some((row,i) => row.records !== top.sizes[i])) throw Error("Wrong copy schedule");
  let trial;
  function draw(id, loads, prior) {
    const chart = $(id);
    let left = 0;
    chart.replaceChildren(...loads.map(load => {
      const block = document.createElementNS("http://www.w3.org/2000/svg", "rect");
      const height = 94 * load.units / trial.peak;
      block.setAttribute("x", left * 10);
      block.setAttribute("width", load.records * 10);
      block.setAttribute("y", prior ? 96 - height : 106);
      block.setAttribute("height", height);
      block.dataset.start = left;
      block.dataset.end = (left += load.records);
      return block;
    }));
  }
  function inspect() {
    const { occupancy, rows, positions, plan } = trial;
    const rank = Number(select.value)-1, pos = positions[rank];
    const load = plan.loads[pos], before = occupancy[load.position];
    const label = "Profile " + top.ids[rank] + " · " + rows[rank].units +
      (rows[rank].units === 1 ? " unit." : " units.") +
      " Current writer " + (load.position+1) + " holds " + before.records + " keys" +
      ". Proposed writer " + (pos+1) + " holds " + load.records +
      (load.records === 1 ? " key" : " keys") + " with " + load.units + (load.units === 1 ? " unit in total." : " units in total.");
    set("interval-number", (rank + 1) + " of " + n);
    set("interval-selection", label);
    select.setAttribute("aria-valuetext", (rank+1) + " of " + n + ". " + label);
    for (const item of all("#interval-plot rect")) {
      item.classList.toggle("picked", rank >= +item.dataset.start && rank < +item.dataset.end);
    }
    for (const key of ["x1","x2"]) line.setAttribute(key, rank * 10 + 5);
  }
  function render() {
    cap.min = writers.value;
    if (+cap.value < +writers.value) cap.value = writers.value;
    trial = solve(+writers.value, +cap.value, +budget.value, activity.value);
    const { peak, plan, free, aim } = trial;
    set("interval-ceiling", cap.value);
    set("interval-movement", budget.value);
    set("interval-peak", peak + " → " + plan.peak);
    set("interval-used", plan.loads.length);
    set("interval-moved", plan.affectedRecords);
    set("interval-copies", count(+plan.recordCopies));
    set("interval-prior", "Peak " + peak);
    set("interval-after", "Peak " + plan.peak);
    draw("interval-then",trial.occupancy,true);
    draw("interval-next",plan.loads,false);
    inspect();
    const reason = {
      record: "A single key exceeds that limit.",
      positions: "It would need more writers.",
      movement: "It would affect at least " + plan.rejected.affectedRecords + " records.",
    };
    set("interval-result", (plan.affectedRecords ? "Use " + plan.loads.length + " writers." : "Keep the existing writers.") +
      " A peak of " + plan.rejected.limit + " is infeasible. " + reason[plan.rejected.reason] +
      " Without the old boundaries or movement cap, equal-share targets peak at " + aim.peak +
      " and the lowest possible peak is " + free.peak + ".");
  }
  for (const input of [cap,budget,writers,activity]) input.addEventListener("input", render);
  for (const button of all("[data-split]")) button.addEventListener("click", () => {
    const [original,limit,records,mode] = button.dataset.split.split(",");
    writers.value = cap.min = original;
    cap.value = limit;
    budget.value = records;
    select.value = "38";
    activity.value = mode;
    render();
  });
  select.addEventListener("input",inspect);
  $("interval-plot").addEventListener("click",e => {
    const box = e.currentTarget.getBoundingClientRect();
    select.value = String(1 + Math.floor(n*(e.clientX-box.left)/box.width));
    inspect();
  });
  render();

  // Independent file plus two SDK archives. Compare decisions, never timing.
  const windows = label => {
    const source = label + "-billion-";
    const rows = evidence(source + "independent").windows;
    for (const v of [22,24]) {
      const other = evidence(source + "node" + v).windows;
      if (rows.length !== other.length || rows.some((row,i) =>
        Object.keys(row).some(k => row[k] !== other[i][k]))) throw Error("Wrong migration archive");
    }
    return rows.filter(row => row.maxAffectedRecords !== undefined);
  };
  const demand = windows("growth"), dense = windows("dense");
  const series = $("move-series"), limit = $("move-limit"), step = $("move-index");
  let active;
  function record() {
    const r = active[+step.value];
    const cost = r.maxAffectedRecords;
    const total = 1e9;
    set("move-max", count(cost));
    step.setAttribute("aria-valuetext",count(cost) + " affected records allowed");
    set("move-peak",count(r.peak));
    set("move-used",count(r.positions));
    set("move-replaced",count(r.affectedPositions));
    const chart = $("move-chart");
    chart.replaceChildren(...[["Keys touched",r.affectedRecords],["Renumbered",r.byOrderedPosition]].map(([title,n]) => {
      const container = el("div",null,"bar-row");
      const bar = el("div",null,"track"), fill = el("i");
      fill.hidden = n === 0;
      fill.style.width = 100*n/total + "%";
      bar.append(fill);
      container.append(el("span",title,"bar-label"), bar, el("span",count(n),"bar-value"));
      return container;
    }));
    const best = active.at(-1);
    const improvement = active[0].peak - r.peak;
    set("move-summary", (improvement ? "Peak falls by " + count(improvement) + " units." : "The peak is unchanged.") +
      " The lowest peak with up to " + count(r.maxPositions) + " writers is " + count(best.peak) +
      ". Reaching it requires permission to touch at least " + count(best.affectedRecords) + " records.");
  }
  function choose(keep) {
    const choice = keep ? +limit.value : 4608;
    const many = series.value === "dense";
    const rows = many ? dense : demand.filter(r => r.weighted === (series.value === "sparse"));
    $("move-report").href = "#data~evidence/" + (many ? "dense" : "growth") + "-billion-independent.json";
    const sizes = [...new Set(rows.map(r => r.maxPositions))];
    limit.replaceChildren(...sizes.map(k => new Option(count(k), String(k))));
    limit.value = String(sizes.includes(choice) ? choice : 4608);
    active = rows.filter(r => r.maxPositions === +limit.value);
    step.max = String(active.length-1);
    step.value = String(active.findIndex(r => r.peak === active.at(-1).peak));
    record();
  }
  series.addEventListener("change", () => choose(true));
  limit.addEventListener("change", () => choose(true));
  step.addEventListener("input",record);
  choose(false);
}
