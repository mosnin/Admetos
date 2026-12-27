// Restore the exact service observation in each measured case. No file picker or requests.
function setupAttachment({ $, assets, set, count, el }) {
  const sample = n => JSON.parse(assets["evidence/attachment-node"+n+".json"]);
  const { sources, runs, max, width } = sample(22);
  if (runs.length !== 32 || JSON.stringify(sample(24).runs)!==JSON.stringify(runs)) throw Error("Attachment trial changed");
  const source = $("att-source"), trial = $("att-case");
  const labels = { none:"No parts", all:"All parts", first:"First missing", last:"Last missing", alternate:"Odd parts only" };
  function size(n) {
    if (n===1) return "1 byte";
    if (n>=2**30 && n%(2**29)===0) return count(n/2**30)+" GiB";
    if (n && n%(2**20)===0) return count(n/2**20)+" MiB";
    return count(n)+" bytes";
  }
  function option(label, id) {
    const item = el("option", label);
    item.value = String(id);
    return item;
  }
  for (const s of sources) {
    const remainder = s.bytes % width;
    const label = remainder===width-1 ? size(width)+" − 1 byte" :
      remainder>0 && s.bytes>width ? size(s.bytes-remainder)+" + "+size(remainder) : size(s.bytes);
    source.append(option(label,s.bytes));
  }
  source.value=String(max);
  function display() {
    const row = runs[Number(trial.value)];
    const {prior,loss,metrics,counts,n,bytes,held,calls} = row;
    const status = [];
    for (let i=1;i<=n;i++) {
      const gap = prior==="none" || (prior==="first" && i===1) || (prior==="last" && i===n) ||
        (prior==="alternate" && !(i%2));
      status.push(el("i",null,gap ? "att-gap" : "att-held"));
    }
    const map = $("att-map");
    map.setAttribute("aria-label",labels[prior]+". "+held+" of "+n+" already on Drive.");
    map.replaceChildren(...status);
    set("att-parts",counts.parts+" / "+n);
    set("att-calls",count(calls));
    set("att-requests",count(Object.values(counts).reduce((x,y)=>x+y,0)));
    set("att-checks",count(metrics.checks));
    set("att-finding","Send "+size(metrics.input)+". "+(held ?
      "Skip "+size(bytes-metrics.input)+" already on Drive." :
      bytes===0 ? "Send one empty part to complete this file." : "Every part is sent once."));
    const note = loss==="part" ? "The first part reply went missing. Status confirms acceptance before any new part." :
      loss==="completion" ? "The completion reply went missing. The ticket confirms the version without a second completion." :
      counts.parts===0 ? "The client still checks status, completes and verifies the version." :
      "Each advance sends up to "+row.window+(row.window===1 ? " part." : " parts.");
    set("att-detail",note+" The client received "+size(metrics.replies)+" of JSON replies.");
  }
  function choose() {
    const prior = trial.value==="" ? null : runs[Number(trial.value)].prior;
    trial.replaceChildren();
    let selected;
    runs.forEach((row,id) => {
      if (row.bytes!==Number(source.value)) return;
      const label = row.window===16 ? labels[row.prior]+" · up to 16" :
        (row.loss==="part" ? "Lost part reply" : row.loss==="completion" ? "Lost final reply" : "No parts")+" · "+row.window+" per call";
      const item = option(label,id);
      if (row.prior===(prior || "first") && row.window===16) selected=item;
      trial.append(item);
    });
    if (selected) selected.selected=true;
    trial.disabled=trial.options.length===1;
    display();
  }
  source.addEventListener("change",choose);
  trial.addEventListener("change",display);
  choose();
}
