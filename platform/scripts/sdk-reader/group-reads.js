// Compare observed decisions and elapsed times separately. No simulated queue or extrapolation.
function setupGroupedReads({ $, assets, set, count, el, bars }) {
  const data = (method, major) => JSON.parse(assets["evidence/group-"+method+"-node"+major+".json"]).rows;
  const examples = data("controlled",22).memory;
  for (const version of [22,24]) for (const list of Object.values(data("controlled",version))) {
    if (JSON.stringify(list)!==JSON.stringify(examples) || list.length!==67) throw Error("Read trial changed");
  }
  const changes = {
    edit:["Edited before capture","All six readers see the edited job."],
    deny:["Agent access withdrawn","The three people still receive the job. The three agents receive a refusal."],
    all:["All access withdrawn","All six readers are denied. The source job stays unread."],
    cancel:["One caller cancels","The first caller disconnects. The remaining five can share the load."],
    refresh:["Grant refreshed","The installation survives, but the old calls cannot observe the new revision."],
    replace:["Installation replaced","The first installation cannot read from its successor."],
    absent:["Missing job","All six callers were permitted. The source could not find the job."],
    binding:["Row for another job","The returned job does not match. No caller receives the row."],
    fail:["Transaction fails","The product was loaded. The owner failed the transaction before any reply was released."],
    denyFail:["Denial beside a failure","Three denied callers keep their refusal. Three permitted callers receive an error."],
    close:["Operator closes the queue","All six waiting calls are refused. No product observation starts."],
    queue:["Four waiting places","All twelve pass initial authorization. Four different jobs fill the queue. Eight calls are refused."],
    gate:["Four cell positions","Only four of twelve callers reach authorization. The upstream gate declines eight."],
  };
  const subject = {
    pair:"Two jobs at the same home", unique:"A different job each", skew:"Half for a single job", workspaces:"Two workspaces",
  };
  const select = $("gr-case"), size = $("gr-size");
  const option = (id,label) => {
    const o = el("option",label);
    o.value = id;
    return o;
  };
  const batches = new Map();
  for (const row of examples) {
    const control = row.queue ? "queue" : row.gate ? "gate" : row.change;
    const special = changes[control];
    const id = special ? control : row.pattern+"-"+row.n+"-"+row.step+"-"+row.change;
    if (!batches.has(id)) {
      const label = special ? special[0] : row.change==="later" ? "An edit between two waves" :
        row.pattern!=="one" ? "64 · "+subject[row.pattern] :
        row.step<row.n ? (row.n/row.step)+" waves of "+row.step : row.n===1 ? "1 call" : row.n+" calls for one job";
      select.append(option(id,label));
      batches.set(id,[]);
    }
    batches.get(id).push(row);
  }
  function bar(label, record, max) {
    const row = el("div",null,"bar-row");
    const picture = el("div",null,"gr-track");
    picture.setAttribute("aria-hidden","true");
    for (const x of [record.gets-record.loads,record.loads]) {
      const part = el("i");
      part.style.width = 100*x/max+"%";
      picture.append(part);
    }
    row.append(el("span",label,"bar-label"),picture,el("span",count(record.gets)+" gets","bar-value"));
    return row;
  }
  function showWork() {
    const cases = batches.get(select.value);
    const row = cases.find(c=>c.size===Number(size.value));
    const prior = cases.find(c=>!c.size);
    const max = Math.max(...cases.map(c=>c.gets));
    const graphs = $("gr-graph");
    graphs.replaceChildren();
    if (prior) graphs.append(bar("Direct",prior,max));
    graphs.append(bar("Grouped",row,max));
    for (const [id,value] of [
      ["transactions",row.transactions],["loads",row.loads],["bytes",row.sourceBytes],["ok",row.replies.ok ?? 0],
    ]) set("gr-"+id,count(value));
    if (prior) {
      const saved = prior.loads-row.loads;
      set("gr-finding",saved ? count(prior.loads)+" loads fell to "+count(row.loads)+
        ". Store gets fell by "+(100*(prior.gets-row.gets)/prior.gets).toFixed(1)+"%." :
        "No product loads saved. Every request needs a fresh observation.");
      set("gr-impact",count(row.authorizations)+" initial checks and "+count(row.permissions)+
        " product decisions still required "+count(row.gets-row.loads)+" store gets."+
        (row.change==="later" ? " The second wave observed the new version." : ""));
    } else {
      set("gr-finding",changes[select.value][1]);
      set("gr-impact",count(row.n)+" calls. "+count(row.authorizations)+" initial product checks and "+
        count(row.permissions)+" product checks at capture. All "+count(row.release)+" reservations returned.");
    }
  }
  function choose() {
    const cases = batches.get(select.value).filter(c=>c.size);
    const previous = Number(size.value) || 32;
    size.replaceChildren(...cases.map(c=>option(c.size,"Up to "+c.size)));
    size.disabled = cases.length===1;
    size.value = String(cases.some(c=>c.size===previous) ? previous : cases.at(-1).size);
    showWork();
  }
  select.addEventListener("change",choose);
  size.addEventListener("change",showWork);
  select.value = "one-128-128-none";
  choose();

  const measures={};
  const median = a => (a[4]+a[5])/2;
  function timing() {
    const [major,storage] = $("gt-system").value.split("-");
    const n = Number($("gt-n").value), padding = Number($("gt-width").value);
    const metric = $("gt-measure").value;
    measures[major] ??= data("elapsed",major);
    const chosen = measures[major][storage].filter(c => c.width===padding && c.n===n);
    const rows = [];
    for (const [limit,wait] of [[0,0],[32,0],[8,2],[32,2],[32,8]]) {
      const cells = chosen.filter(r => r.size===limit && r.wait===wait);
      if (cells.length!==10) throw Error("Incomplete elapsed observations");
      const series = cells.flatMap(row => metric==="loads" ? row.loads : metric==="tail" ? row.durations : row.micros)
        .sort((a,b)=>a-b);
      const value = metric==="tail" ? series[Math.ceil(series.length*.95)-1] : median(series);
      const text = metric==="loads" ? count(value) : (value/1000).toFixed(1)+" ms";
      const kind = limit===0 ? "Direct" : limit+(wait ? " · "+wait+" ms" : " · microtask");
      rows.push([kind,value,text]);
    }
    bars("gt-bars",rows);
    const below = rows.slice(1).filter(r=>r[1]<rows[0][1]).length;
    const detail = metric==="loads" ? "fewer median loads" : "a lower measured time";
    set("gt-finding",below===0 ? "No grouping setting showed "+detail+" than direct service." :
      count(below)+" of the four grouping settings showed "+detail+" than direct service.");
  }
  for (const name of ["system","n","width","measure"]) $("gt-"+name).addEventListener("change",timing);
  timing();
}
