// Read archived measurements. No SQLite binding, live writes or private file names.
function setupReturn({ $, all, el, set, count, assets }) {
  const {steps,prices,files} = JSON.parse(assets["evidence/contraction-plan-node22.json"]).outcomes.contraction;
  const max = $("join-limit"), budget = $("join-budget"), refresh = $("join-horizon"), later = $("join-undo");
  const moves = steps.map((step,i)=>({ ...step, span:prices.spans[i] }));
  const initial = Array.from({length:8},(_,i)=>[i,i+1]);
  const label = (a,b) => a+"-"+b;
  const full = files.bytesCopied;
  // The measured sequence prices every pair below either four-writer half.
  // Capacity filtering is valid here because key counts also increase in order.
  if (moves.some(({records},i)=>i>0 && records<moves[i-1].records) || full!==Number(budget.max)) {
    throw Error("Unrecognized consolidation experiment");
  }
  function replay(available,keys,undo) {
    const active = new Map(initial.map(([a,b])=>[label(a,b),[a,b]]));
    const retired = new Set();
    let cost=0, reverse=0, copies=0, next=null;
    for (const {span:[a,m,b],targetBytes,sourceBytes,records} of moves) {
      if (records>keys) break;
      if (cost+targetBytes>available) { next=cost+targetBytes-available; break; }
      for (const id of [label(a,m),label(m,b)]) {
        if (!active.delete(id)) throw Error("Unavailable writer pair");
        retired.add(id);
      }
      active.set(label(a,b),[a,b]);
      cost+=targetBytes;
      reverse+=sourceBytes;
      copies+=records;
    }
    const saved = prices.refresh*(8-active.size);
    const expense = cost+(undo ? reverse : 0);
    return { active, retired, cost, copies, next, expense, saved, wait:saved?Math.ceil(expense/saved):null };
  }
  for (const c of prices.cases) {
    for (const revert of [false,true]) {
      const r = replay(c.budget,c.maxUnits,revert);
      if (r.cost!==c.copiedBytes || r.active.size!==c.after || r.copies!==c.recordCopies ||
          r.saved!==c.avoidedPerRefresh || r.wait!==(revert ? c.withReturn : c.recoverAfter)) {
        throw Error("Consolidation replay differs from the installed planner");
      }
    }
  }
  function paint() {
    const allowed=Number(budget.value), limit=Number(max.value), n=Number(refresh.value);
    const {active,retired,cost,copies,next,expense,saved,wait}=replay(allowed,limit,later.value==="reverse");
    set("join-budget-label",count(allowed)+" B");
    set("join-horizon-label",count(n));
    budget.setAttribute("aria-valuetext",count(allowed)+" bytes");
    set("join-live",count(active.size));
    set("join-paid",count(cost));
    set("join-records",count(copies));
    set("join-wait",wait===null ? "—" : count(wait));
    const boxes = [];
    for (let w=1;w<=8;w*=2) {
      for (let i=0;i<8;i+=w) {
        const id=label(i,i+w);
        const box=el("div",String(13*w),active.has(id) ? "live" : retired.has(id) ? "past" : "future");
        box.style.gridColumn="span "+w;
        boxes.push(box);
      }
    }
    $("join-layout").replaceChildren(...boxes);
    const groups = [...active.values()].sort(([a],[b])=>a-b).map(([a,b])=>13*(b-a));
    set("join-description",groups.join(" + ") + (groups.length>1?" = 104 keys":" keys in one writer"));
    const stop = active.size===1 ? "All keys fit one fresh writer."
      : next!==null ? "The next join needs "+count(next)+" more "+(next===1?"byte.":"bytes.")
      : "The "+limit+"-key ceiling prevents another join.";
    const net = saved*n-expense;
    const impact = !saved ? "All eight writers stay active."
      : net===0 ? "The avoided updates exactly cover the copies."
      : "At "+count(n)+" refreshes, this layout writes "+count(Math.abs(net))+" bytes "+
        (net>0 ? "less" : "more")+" than keeping eight writers.";
    set("join-result",stop+" "+impact);
  }
  all("#join-lab input, #join-lab select").forEach(control=>control.addEventListener("input",paint));
  all("[data-return]").forEach(button=>button.addEventListener("click",()=>{
    budget.value=button.dataset.return;
    max.value="104";
    later.value="hold";
    paint();
  }));
  paint();
}
