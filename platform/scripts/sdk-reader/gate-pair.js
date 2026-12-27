function setupPair({ $, assets, set, el, count }) {
  const { population } = JSON.parse(assets["evidence/workload-ranges.json"]);
  const rows = population.map((n,i) => ({orgId:"org_example1", home:i<<11, count:n}));
  const expected = {rows:8192, total:1e9, identified:1e9, placed:1e9, leftOnly:0, rightOnly:0, running:0};
  const spare = $("pair-spare"), target = $("pair-target"), chart = $("pair-chart");
  const results = new Map();
  function pool(depth, copies, perCell) {
    return {layout:{geometryVersion:1,revision:1,depth,splits:[]},copies,limits:{total:1e6,perWorkspace:1e6,perCell}};
  }
  function solve(x,y) {
    const key = [x,y].join("/");
    if (!results.has(key)) {
      const input = {left:pool(12,x,240),right:pool(13,y,121),expected};
      const plan = GateDemand.planGatePair(input,rows);
      if (plan.kind==="shortfall") {
        if (!GateDemand.verifyGateConflict(input,rows,plan.conflict)) throw Error("Invalid shortfall proof");
        results.set(key,{gap:plan.conflict.minimum-plan.conflict.maximum});
      } else results.set(key,{low:plan.minLeft,high:plan.maxLeft});
    }
    return results.get(key);
  }
  const pct = n => (n-480000000)/150000+"%";
  function render() {
    chart.replaceChildren();
    const ready = target.validity.valid && Number.isSafeInteger(target.valueAsNumber);
    target.setAttribute("aria-invalid",String(!ready));
    if (!ready) {
      set("pair-outcome","Enter a whole number between 480,000,000 and 495,000,000.");
      set("pair-change","");
      return;
    }
    const left = 500+Number(["left","both"].includes(spare.value));
    const right = 520+Number(["right","both"].includes(spare.value));
    const n = target.valueAsNumber;
    const states = [
      ["Intact",left,right],["Lose left",left-1,right],["Lose right",left,right-1],["Fixed rows",left-1,right-1],
    ];
    const fits = states.map(([label,a,b]) => {
      const {low,high,gap} = solve(a,b);
      const ok = !gap && low<=n && n<=high;
      const row = el("div",null,"pair-row");
      const track = el("div",null,"track");
      track.setAttribute("aria-hidden","true");
      const tick = el("b");
      tick.style.left = pct(n);
      if (!gap) {
        const span = el("i");
        span.style.marginLeft = pct(low);
        span.style.width = (high-low)/150000+"%";
        track.append(span);
      }
      track.append(tick);
      const note = gap ? "Gap of "+count(gap) : count(low)+" – "+count(high);
      row.append(el("span",label+" · "+a+" + "+b),track,el("span",note),el("strong",ok?"Fits":"Hold",ok?"":"reason"));
      chart.append(row);
      return ok;
    });
    const safe = fits.slice(0,3).every(Boolean);
    set("pair-outcome", !safe ? "This target cannot survive every single loss." :
      fits[3] ? "The same rows can stay on each side after either loss." :
      "The total fits either loss if unsent units can change sides.");
    const trial = JSON.parse(assets["evidence/gate-pair-node22.json"]).population;
    const observed = trial.headroom.find(r=>r.spare===spare.value);
    const summary = n===trial.selected && observed
      ? "At this target the closest pair of plans differs by "+count(observed.stable.changed)+" units. The two independent proposals differ by "+count(observed.difference)+"."
      : "A gap means the limits conflict at every target. A hold beside a range means the target falls outside that range.";
    set("pair-change",summary);
  }
  target.addEventListener("input",render);
  spare.addEventListener("change",render);
  return render;
}
