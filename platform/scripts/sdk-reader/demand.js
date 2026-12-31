// A local rehearsal. The planner can inspect just one surviving copy.
function setupDemand({ $, el, set, count, homeOf }) {
  const select = $("demand-case"), available = $("demand-available");
  const row = (orgId, home, count, label) => ({ orgId, home, count, label });
  function show() {
    const choice = select.value, big = choice === "compressed", five = choice === "five";
    const a = "org_example1", b = choice === "tenant" ? a : "org_example2";
    const right = choice === "cell" ? 0 : 1 << 23;
    const pieces = big ? Array.from({length:100}, (_, i) => {
      const org = "org_test" + String(i).padStart(6, "0");
      return row(org, homeOf(org, "urn:admetos:demo:profile:" + i), 10_000_000);
    }) : five ? [row(a,0,5,"A")] : [
      row(a,0,2,"A0"), row(a,right,2,right ? "A1" : "A0"), row(b,0,2,b === a ? "A0" : "B0"),
    ];
    const total = pieces.reduce((n,p) => n+p.count,0);
    const [slots, org, cell] = big ? [1e6, 1e4, 1e5] : five ? [8,8,8] : [3,2,2];
    const copies = big ? 1024 : 3;
    const description = {
      copies, unavailable: copies - Number(available.value),
      layout: { geometryVersion:1, revision:1, depth: big ? 12 : five ? 0 : 1, splits:[] },
      expected: { rows:pieces.length, total, identified:total, placed:total },
      limits: { total:slots, perWorkspace:org, perCell:cell },
    };
    const plan = GateDemand.planGateBatch(description, pieces.map(({label, ...entry}) => entry));
    set("demand-limits", "Each gate allows " + count(slots) + " total, " + count(org) +
      " per workspace and " + count(cell) + " per cell.");
    set("demand-total", count(plan.required.total));
    set("demand-org", count(plan.required.perWorkspace));
    set("demand-cell", count(plan.required.perCell));
    set("demand-min", count(plan.minimum));
    const target = $("demand-shares");
    target.replaceChildren();
    if (plan.kind === "shortfall") {
      const diff = plan.minimum - plan.available;
      set("demand-result", "Short by " + count(diff) + (diff === 1 ? " gate." : " gates.") +
          " No distribution fits these limits.");
      return;
    }
    const inspected = big ? [plan.gate(0), plan.gate(plan.available - 1)] : [...plan.assignments()];
    set("demand-result", "Fits on " + count(plan.available) + (plan.available === 1 ? " gate." : " gates.") +
      (big ? " Showing the first and last." : ""));
    for (const allocation of inspected) {
      const line = el("div");
      line.append(el("b", "Gate " + count(allocation.index + 1)));
      if (big) line.append(el("span", count(allocation.total) + " units in " + count(allocation.rows.length) + " rows"));
      else for (const { row, count: units } of allocation.rows) {
        for (let i=0; i<units; i++) line.append(el("span", pieces[row].label));
      }
      target.append(line);
    }
  }
  function change() {
    const large = select.value === "compressed";
    available.replaceChildren();
    for (const n of large ? [0, 999, 1000, 1024] : [0,1,2,3]) {
      const option = el("option", count(n));
      option.value = String(n);
      available.append(option);
    }
    available.value = large ? "1000" : select.value === "five" ? "1" : "2";
    show();
  }
  select.addEventListener("change",change);
  available.addEventListener("change",show);
  change();
}
