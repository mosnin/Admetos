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
