function setupInterruptions({ $, el, set, assets }) {
  const { order, observations } = JSON.parse(assets["evidence/interruptions-node22.json"]);
  const point = $("save-step"), fault = $("save-fault");
  const stages = {
    command: "Submit to gateway", directory: "Find installation", exchange: "Get app grant",
    list: "List tools", save: "Run the save", receipt: "Find receipt",
    grant: "Get publisher grant", event: "Publish event",
  };
  const events = {
    ok: "No interruption", lost: "Lost reply", "503": "HTTP 503",
    slow: "3 seconds late", duplicate: "Twice", down: "Unavailable", late: "Still in flight",
  };
  const option = (list, value, title) => {
    const item = el("option", title);
    item.value = value;
    list.append(item);
  };
  for (const name of order) option(point, name, stages[name]);
  function show() {
    const r = observations.find(row => row.point === point.value && row.fault === fault.value);
    const changed = r.final === "match";
    set("save-sends", r.called[order.indexOf("command")]);
    set("save-versions", Number(changed));
    set("save-accepted", r.accepted);
    set("save-fanouts", r.fanouts);
    const initial = r.first === "result" ? "The caller received a matching save receipt." :
      r.first === "tool_error" ? "Listing stopped before the save. The caller received a tool error." :
      r.evidence === "match" ? "The save reply was lost. A receipt read confirmed the change." :
      r.evidence === "missing" ? "The first receipt read found nothing. The caller kept the save open." :
      "The save reply was lost and the first receipt read failed. The outcome remained open.";
    set("save-initial", initial);
    set("save-later", r.fault === "late" ?
      "The original request then reached the product. A new client confirmed the change without resending it." :
      changed ? (r.executed[order.indexOf("save")] > 1 ?
        "The app received the save twice. Both deliveries shared one operation and one committed version." :
        "A new client confirmed version 1 under the original identity and operation.") :
        "The later check found no receipt. In this test the service also recorded no change.");
    set("save-delivery", !changed ? "There was no event to publish." :
      r.accepted === 2 ? (r.pending ?
        "Events accepted the notice before the reply was lost. The retry used the same identity. One fan-out was queued." :
        "Events accepted both copies with one identity. It queued one fan-out.") :
      r.pending ? "The notice stayed pending. A scheduled retry reached Events and queued one fan-out." :
        "Events accepted one notice and queued one fan-out.");
  }
  function choose() {
    const previous = fault.value;
    fault.replaceChildren();
    for (const row of observations) {
      if (row.point === point.value) option(fault, row.fault, events[row.fault]);
    }
    fault.value = [...fault.options].some(o => o.value === previous) ? previous : "lost";
    show();
  }
  point.addEventListener("change", choose);
  fault.addEventListener("change", show);
  choose();
  fault.value = "late";
  show();
}
