function setupWriter({ $, assets, set, count, el, bars }) {
  const read = (name,node) => JSON.parse(assets["evidence/transfer-"+name+"-node"+node+".json"]);
  const exercise = read("process",22);
  const other = read("process",24);
  if (JSON.stringify(exercise.deaths)!==JSON.stringify(other.deaths) || exercise.deaths.length!==19 ||
      exercise.activationRefusalsWithoutSource!==2 || exercise.canceledPromises!==2) {
    throw Error("Review process recovery evidence");
  }
  const moments = [
    ["1 · Before commitment", "Stopped", "Sealed", "Sealed", "Neither destination can open",
      "Both files have promised their data. The source still has authority to cancel. A seal proves the copy was complete for that attempt."],
    ["1 · Cancellation reply lost", "Active", "Sealed", "Sealed", "Keep the original parent",
      "The original file confirms the cancellation. Quarantine both old copies. Their receipts survive but cannot release the files."],
    ["2 · Pre-copy resumed", "Active", "Seeded", "Seeded", "Only the source serves",
      "A replacement response was lost. Its cursor survived. Two more notes were saved after the pre-copy, one on each side."],
    ["2 · Stop reply lost", "Stopped", "Seeded", "Seeded", "Recover the exact stop",
      "The source recorded a new attempt. Recover it from the original file. Check both full intervals again, including the open tail."],
    ["2 · Both seals recorded", "Stopped", "Sealed", "Sealed", "Read the original source",
      "The original file still says stopped. Repeat commitment for this attempt or explicitly cancel it. The two old promises cannot substitute for these new ones."],
    ["2 · Commitment reply lost", "Committed", "Sealed", "Sealed", "Continue forward",
      "The source retained the split and its exact stop. A retry returned the original decision. Cancellation was refused. Check the decision at each destination before opening."],
    ["2 · Source offline", "Unreachable", "Sealed", "Sealed", "Leave both files closed",
      "Both opening attempts failed without a source read. A prior reply at the coordinator cannot replace the original file. Wait for authoritative recovery."],
    ["2 · Right file open", "Committed", "Sealed", "Open", "Recover the left side separately",
      "The right file recovered a lost activation reply. The left file still refused a product handle. Never send its keys to the right writer."],
    ["2 · Both files open", "Committed", "Open", "Open", "Verify the new inventory",
      count(exercise.originalReceipts.agent)+" agent and "+count(exercise.originalReceipts.person)+" person receipts matched. All "+
      count(exercise.preservedEvents)+" event ids reached the recording bus. The original parent stayed retired."],
  ];
  const stage = $("writer-stage"), back = $("writer-back"), forward = $("writer-forward");
  for (const [index,moment] of moments.entries()) {
    const entry = el("option", moment[0]);
    entry.value = String(index);
    stage.append(entry);
  }
  function show(i) {
    stage.value = String(i);
    const [,source,left,right,next,explanation] = moments[i];
    for (const [name,status] of [["source",source],["left",left],["right",right]]) {
      const target = $("writer-"+name);
      target.textContent = status;
      target.dataset.active = String(status==="Open" || status==="Active");
    }
    set("writer-next",next);
    set("writer-explain",explanation);
    set("writer-step",(i+1)+" of "+moments.length);
    back.disabled = i===0;
    forward.disabled = i===moments.length-1;
  }
  stage.addEventListener("change",() => show(stage.selectedIndex));
  back.addEventListener("click",() => {
    show(stage.selectedIndex-1);
    if (back.disabled) forward.focus({preventScroll:true});
  });
  forward.addEventListener("click",() => {
    show(stage.selectedIndex+1);
    if (forward.disabled) back.focus({preventScroll:true});
  });
  show(0);

  const prices = new Map();
  function totals({ wires }) {
    const { left, right } = wires;
    return { left:left.calls, right:right.calls, bytes:left.request+left.reply+right.request+right.reply };
  }
  for (const sample of ["grouped-peak","peak","grouped","small"]) {
    const current = read(sample,22).outcomes;
    if (JSON.stringify(current)!==JSON.stringify(read(sample,24).outcomes)) throw Error("Writer trials differ");
    for (const row of current) {
      const key = row.profiles+"-"+row.trace;
      const options = prices.get(key) ?? [];
      const policy = row.seed ? row.strategy ?? "compare" : "cold";
      const name = { reuse:"Reuse rows", compare:"Compare windows", cold:"Cold copy", replace:"Replace after seed" }[policy];
      options.push({
        id:policy+"-"+row.width, title:name+" · "+count(row.width),
        before:row.seed ? totals(row.costs.seed).bytes : 0, ...totals(row.costs.copy),
        sent:row.final.left.sentRows+row.final.right.sentRows,
        reused:row.final.left.reusedRows+row.final.right.reusedRows,
      });
      prices.set(key,options);
    }
  }
  const sample = $("wc-case"), method = $("wc-method"), delay = $("wc-delay"), links = $("wc-links");
  for (const [key,title] of [
    ["245818-spread","245,818 · Every 64th edited"],["5-quiet","5 · No changes"],
    ["4096-quiet","4,096 · No changes"],["4096-cluster","4,096 · First 64 edited"],
    ["4096-spread","4,096 · Every 64th edited"],["4096-replace","4,096 · 64 keys replaced"],
    ["4096-tail","4,096 · Last half removed"],["4096-all","4,096 · All edited"],
  ]) {
    const opt = el("option",title);
    opt.value = key;
    sample.append(opt);
  }
  function render() {
    const choices = prices.get(sample.value), row = choices[method.selectedIndex];
    bars("wc-bars", [["Before stop",row.before,count(row.before)+" B"],["During stop",row.bytes,count(row.bytes)+" B"]],
      Math.max(...choices.map(r => Math.max(r.before,r.bytes))));
    set("wc-total",count(row.before+row.bytes));
    set("wc-sent",count(row.sent));
    set("wc-left",count(row.left));
    set("wc-right",count(row.right));
    set("wc-result", count(row.reused)+" rows reused during the stopped pass. "+
      count(row.left+row.right)+" calls exchanged "+count(row.bytes)+" bytes.");
    const ms = delay.valueAsNumber;
    const valid = delay.validity.valid && Number.isSafeInteger(ms);
    delay.setAttribute("aria-invalid",String(!valid));
    const waits = links.value==="parallel" ? Math.max(row.left,row.right) : row.left+row.right;
    const seconds = (waits*ms/1000).toLocaleString("en-US",{ maximumFractionDigits:3 });
    set("wc-scenario",valid ? "Waiting alone would take "+seconds+" s for "+count(waits)+" round trips in sequence." :
      "Enter a whole number from 0 to 5,000 milliseconds.");
  }
  function change() {
    const prior = method.value, choices = prices.get(sample.value);
    method.replaceChildren(...choices.map(row => {
      const opt = el("option",row.title);
      opt.value = row.id;
      return opt;
    }));
    if (choices.some(row => row.id===prior)) method.value = prior;
    else if (choices.some(row => row.id==="reuse-512")) method.value = "reuse-512";
    render();
  }
  sample.addEventListener("change", change);
  method.addEventListener("change", render);
  delay.addEventListener("input", render);
  links.addEventListener("change", render);
  change();
}
