function setupTurnReplay({ $, assets, set, el }) {
  const selector = $("turn-stop");
  const load = name => JSON.parse(assets["evidence/resident-" + name + "-handshake.json"]);
  const rows = load("after").concat(load("transport"));
  const controls = load("before");
  const points = new Map([
    ["model", [0, "During the model call",
      "The model returned after recovery. Its reply produced no further work and no locally recorded charge."]],
    ["claim", [1, "After claiming the effect",
      "The marker was already stored. The live check stopped the request before handoff. The successor could only see a pending effect."]],
    ["transport", [2, "After handoff",
      "The authorized request was already in transit. It reached the product after recovery. The host kept the result out of the next model call."]],
    ["reply", [3, "Awaiting the reply",
      "The product read the job. The answer arrived after the new host had closed the turn. The new host could only see the pending attempt."]],
    ["two successors", [3, "Two hosts, one reply",
      "Both successors tried to take over. Only one counted the recorded usage and closed the turn. The product had already read the job."]],
    ["recorded", [4, "After saving the result",
      "The ledger already held the result. Recovery preserved it, closed the interrupted turn and withheld the late reply from the model."]],
  ]);
  for (const [name, [, title]] of points) {
    const option = el("option", title);
    option.value = name;
    selector.append(option);
  }
  function show() {
    const row = rows.find(x => x.stop === selector.value);
    const before = controls.find(x => x.stop === row.stop);
    const [step, , message] = points.get(row.stop);
    for (const [index, item] of Array.from($("turn-steps").children).entries()) {
      item.classList.toggle("passed", index < step);
      if (index === step) item.setAttribute("aria-current", "step");
      else item.removeAttribute("aria-current");
    }
    set("turn-reads", row.reads);
    set("turn-effect", row.effects[0] || "absent");
    set("turn-count", row.turns);
    set("turn-shown", row.modelResults);
    set("turn-late", message);
    set("turn-control", before ?
      "The earlier host counted " + before.turns + " turns and requested " + before.releases +
      " releases. The revised host requested one release." :
      "This timing was tested on the revised host only. It requested one release.");
  }
  selector.value = "two successors";
  selector.addEventListener("change", show);
  show();
}
