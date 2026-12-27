function setupWebhookReview({ $, assets, count, bars, set, el }) {
  const versions = [["before", "Original"], ["fallback", "No new index"], ["rolling", "Active only"], ["current", "Both indexes"]];
  const stages = versions.map(([name, label]) => {
    const raw = JSON.parse(assets["evidence/webhooks-" + name + "-d1-node22.json"]);
    return {label, rows:new Map(raw.rows.map(row => [row.name, row]))};
  });
  const samples = {
    "sparse": ["1 match in 4,097", "Filtering in SQL returns just one row. The active index also skips unrelated work in the database."],
    "only target": ["1 match in 1", "For a single subscriber the indexed query has more work to do. The same endpoint receives the event."],
    "dozens": ["1 match in 33", "With dozens of unrelated subscriptions the number of targeted reads is the same as in the larger single-match sample."],
    "mixed": ["Overlapping filters", "Six endpoints receive work. The paused endpoint waits. Two subscriptions lose access."],
    "empty": ["Empty workspace", "An empty database result still has a two-byte JSON representation."],
    "only other": ["No match in 1", "The only subscription is for another type. A single-row lookup would be cheaper here."],
    "none": ["No match in 4,096", "The index rules out every subscription before any grant lookup."],
    "broadcast": ["All 32 match", "Every subscription needs its own queue entry. Four apps hold the 32 subscriptions."],
    "private": ["Restricted type", "Two filters match. The restricted event is visible to one permitted application and stays off the workspace channel."],
    "final": ["Removal notice", "Two final notices and one ordinary delivery go to the queue. The worker excludes a subscription disabled before removal."],
    "other history": ["Other apps removed", "The disabled history belongs to other applications. Only one active subscription remains relevant."],
    "unrelated history": ["Other event types", "One app has many disabled subscriptions to other types. The final index skips them."],
    "matching history": ["Matching history", "All 4,097 rows match. The removed grant and time of disablement leave only one final delivery."],
    "unavailable": ["Directory unavailable", "Grant resolution failed. The worker sent no messages and requested a retry after 30 seconds."],
    "gone": ["Event no longer stored", "The event was absent. No subscription query ran."],
    "approval": ["Approval requested", "The bus queues one webhook and an independent notice to Accounts."],
    "old shape": ["Older stored type", "The type has four segments. The original forward test selects two endpoints from the active rows."],
  };
  const pick = $("hook-case");
  for (const [key, [label]] of Object.entries(samples)) {
    const option = el("option",label);
    option.value = key;
    pick.append(option);
  }
  function render() {
    const metric = $("hook-cost").value;
    const key = pick.value;
    const row = stages.at(-1).rows.get(key);
    const chart = stages.map(({label, rows}) => {
      const result = rows.get(key);
      const value = result[metric] ?? (metric==="attempts" && result.rowsRead !== null ? 1 : 0);
      return [label, value, metric==="rowsRead" && result.rowsRead===null ? "No query" : count(value)];
    });
    bars("hook-bars", chart, Math.max(1, ...chart.map(c=>c[1])));
    set("hook-total", count(row.subscriptions));
    set("hook-grants", count(row.granted));
    set("hook-sent", count(row.queued));
    set("hook-timers", count(row.timers));
    set("hook-summary", samples[key][1] + (metric==="attempts" && chart[1][1]===2
      ? " With a required index missing, the worker retries selection once." : ""));
  }
  pick.addEventListener("change",render);
  $("hook-cost").addEventListener("change",render);
  render();
}

function setupSlotReview({ $, assets, count, bars, set, el }) {
  const snapshots = [["before","Original"],["upgrade","Schema first"],["current","New Worker"]]
    .map(([part,label]) => [label,JSON.parse(assets["evidence/slots-"+part+"-d1-node22.json"]).rows]);
  const notes = {
    replay: ["Repeat A in flight", "The first A keeps its place. B waits. Repeating A twice no longer produces two more sends."],
    competing: ["Two copies at once", "Both copies ask for the same place at the same time. Only one is sent."],
    last: ["One place left", "Two distinct events arrive at 9,999 waiting. The old service took both. The new service records one overflow."],
    full: ["Full and paused", "The arriving event becomes a dead letter. The new worker can read the stored count."],
    order: ["D, A, C, D, B", "D and A take the two slots. When D finishes, C gets its turn. The second D never creates a new row."],
    many: ["100 events", "One endpoint takes the first events in arrival order. The waiting count adds writes."],
    paused: ["Pause and resume", "Two offers of one event wait as one row. A manual resume sends it once."],
    completed: ["Repeat after success", "A completed event can be sent again. Keep a durable receipt at the application."],
    decline: ["First send refused", "The queue rejected the first send. The five destinations are retried without leaving any slots stuck."],
    ambiguous: ["Queue reply lost", "The new batch may already have reached all five destinations. Repeating the offer can repeat transport messages."],
    reclaimed: ["Late failure", "A later send has taken the first slot at the same millisecond. The earlier failure can now return only its own remaining slot."],
    mixed: ["32 mixed", "Eight empty, eight paused, eight at the limit and eight with waiting work. The full queues retain their previous occupants."],
  };
  const rows = snapshots.at(-1)[1];
  const pick = $("slot-case"), cost = $("slot-cost");
  for (const [i,r] of rows.entries()) {
    const suffix = r.kind === "mixed" || r.kind === "many" ? " · cap " + r.cap : "";
    const label = r.kind==="broadcast" ? (r.n===1 ? "1 destination" : count(r.n)+" destinations") : notes[r.kind][0]+suffix;
    const option = el("option",label);
    option.value = String(i);
    pick.append(option);
  }
  pick.value = String(rows.findIndex(r=>r.n===1024));
  const summary = r => {
    const final = r.states.at(-1);
    return {...r.metrics,active:final.active,waiting:final.waiting,dead:final.errors.length};
  };
  function render() {
    const index = Number(pick.value);
    const values = snapshots.map(([label,items])=>[label,summary(items[index])[cost.value]]);
    bars("slot-bars",values,Math.max(1,...values.map(([,v])=>v)));
    const r = rows[index], result = summary(r);
    for (const key of ["active","waiting","sends","dead"]) set("slot-"+key,count(result[key]));
    const message = r.kind!=="broadcast" ? notes[r.kind][1] : r.n===0
      ? "The subscription lookup found no destinations. Admission has no work."
      : "Each destination gets one delivery. The new worker groups up to 96 empty destinations in a send.";
    set("slot-summary",message);
  }
  pick.addEventListener("change",render);
  cost.addEventListener("change",render);
  render();
}
