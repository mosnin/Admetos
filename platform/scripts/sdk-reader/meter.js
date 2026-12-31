// Replay measured token-bucket schedules. This exercise never calls a service.
function setupMeter({ $, set, el, assets, count }) {
  const runs = v => JSON.parse(assets["evidence/meter-load-node"+v+".json"]).runs;
  const cases = runs(22);
  if (cases.length !== 28 || JSON.stringify(cases)!==JSON.stringify(runs(24))) throw Error("Meter schedules changed");
  const input = $("meter-jobs");
  const options = [
    ["one", "One app in one workspace"],
    ["shared", "Eight apps in one workspace"],
    ["skew", "Half in one workspace"],
    ["spread", "Even spread across workspaces"],
  ];
  for (const n of new Set(cases.map(r=>r.jobs))) {
    const option = el("option",count(n));
    option.value=String(n);
    input.append(option);
  }
  input.value="1000000";
  let selected="skew";
  const controls=options.map(([shape,label]) => {
    const button=el("button",null,"meter-line");
    button.type="button";
    button.dataset.shape=shape;
    const prefix=el("span",label);
    const now=el("span");
    const result=el("strong");
    const scale=el("span",null,"meter-scale");
    scale.setAttribute("aria-hidden","true");
    const bar=el("span");
    scale.append(bar);
    button.append(prefix,now,result,scale);
    button.addEventListener("click",()=>{selected=shape;display();});
    $("meter-rows").append(button);
    return {button,shape,now,result,bar,label};
  });
  function time(ms) {
    if (!ms) return "0 s";
    if (ms<1000) return count(ms)+" ms";
    const h=Math.floor(ms/3600000), m=Math.floor(ms/60000)%60;
    const s=(ms%60000)/1000;
    return [h && h+" h",m && m+" m",(s || (!h && !m)) && s+" s"].filter(Boolean).join(" ");
  }
  function display() {
    const jobs=Number(input.value), rows=cases.filter(r=>r.jobs===jobs);
    const ceiling=Math.max(...rows.map(r=>r.finish));
    for (const {button,shape,now,result,bar,label} of controls) {
      const r=rows.find(row=>row.shape===shape);
      const active=shape===selected;
      button.setAttribute("aria-pressed",String(active));
      now.textContent=count(r.burst);
      result.textContent=time(r.finish);
      button.setAttribute("aria-label",label+". "+now.textContent+" start now. Last admission after "+result.textContent+".");
      bar.style.width=(ceiling?100*r.finish/ceiling:0)+"%";
      if (active) {
        set("meter-orgs",count(r.keys-r.pairs));
        set("meter-apps",count(r.pairs));
        set("meter-waiting",count(jobs-r.burst));
        const mean=r.totalTime/jobs;
        const unit=mean>=60000 ? 1000 : 1;
        set("meter-delay",mean>0 && mean<1 ? "<1 ms" : time(Math.round(mean/unit)*unit));
        set("meter-reason",!r.finish ? "All these reads fit in the initial allowance. The service still has to do the work." :
          shape==="shared" ? "The workspace admits 600 reads together. Its shared allowance refills by one read every 100 ms." :
          shape==="skew" ? "The busiest app has about half the work. After 300 reads, its next slot opens every 200 ms." :
          "The app admits 300 reads together. Its allowance refills by one read every 200 ms.");
      }
    }
  }
  input.addEventListener("change",display);
  display();
}
