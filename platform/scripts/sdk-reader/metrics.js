// Evaluate the same actions as checks/sdk-pressure.mjs with the bundled SDK.
function setupPressure({ $, all, el, set }) {
  const org = "org_example1", keys = [];
  for (let i = 0; keys.filter(Boolean).length < 2; i++) {
    const key = "urn:admetos:demo:profile:" + i;
    keys[Placement.homeOf(org, key) >>> 23] ??= key;
  }
  const cut = Placement.geometry().split("");
  const select = $("pressure-order");
  const buttons = all("#pressure-lab [data-step]");
  const presets = Array.from(select.options).filter(opt => !opt.disabled).map(opt => opt.value);
  let word = "ABa";
  function draw() {
    const raw = Placement.admission({ total: 3, perWorkspace: 3, perCell: 1 }, cut);
    const view = Pressure.measureAdmission(raw, 1);
    select.value = presets.includes(word) ? word : "custom";
    const held = [null, null], labels = [], times = [], symbols = [];
    for (const action of word) {
      if (action === "?") {
        view.prepare().release();
        labels.push("Unplaced");
        symbols.push("?");
      } else {
        const key = action.toUpperCase();
        const i = key === "A" ? 0 : 1;
        if (key !== action) {
          held[i].release();
          held[i] = null;
          symbols.push(key + "−");
          labels.push("End " + key);
        } else {
          const slot = view.prepare();
          slot.identify(org);
          const ticket = slot.enter(keys[i]);
          if (ticket.ok) {
            held[i] = slot;
            symbols.push(key + "+");
            labels.push("Start " + key);
          } else {
            slot.release();
            symbols.push(key + "×");
            labels.push(key + " busy");
          }
        }
      }
      times.push(view.snapshot().cells.map(c => c.active));
    }
    const diagram = $("pressure-sequence");
    diagram.replaceChildren();
    for (const [i, caption] of ["Step", "A", "B"].entries()) {
      diagram.append(el("span", caption, "pressure-label"));
      for (let k = 0; k < 7; k++) {
        const mark = i === 0 ? symbols[k] ?? "" : times[k]?.[i - 1] ? "1" : times[k] ? "0" : "";
        const css = i === 0 ? (mark.endsWith("×") ? "pressure-denied" : "") :
          mark === "1" ? "pressure-active" : "pressure-clear";
        diagram.append(el("span", mark, css));
      }
    }
    const root = view.snapshot(0), cells = view.snapshot().cells, top = root.cells[0];
    set("pressure-now", top.active);
    set("pressure-peak", top.peak);
    set("pressure-high", root.peak);
    set("pressure-busy", top.refused);
    set("pressure-history", labels.length ? labels.join(" · ") : "No requests yet.");
    const two = cells.every(c => c.peak > 0);
    const overlap = top.peak === 2 ? "A and B overlapped." :
      two ? "A and B ran at separate times." : "Try starting A and B in different orders.";
    set("pressure-reading", "Cell peaks " + cells[0].peak + " and " + cells[1].peak + ". " + overlap +
      (top.peak < root.peak ? " Another request briefly needed a reservation." : "") +
      (word.length === 7 ? " Undo a step to continue." : ""));
    for (const button of buttons) {
      const step = button.dataset.step;
      button.disabled = step === "back" ? word === "" : word.length >= 7 ||
        (step === "a" && !held[0]) || (step === "b" && !held[1]);
    }
    for (const slot of held) slot?.release();
    if (raw.stats().active !== 0) throw Error("Unreleased reservation");
  }
  select.addEventListener("change", () => { word = select.value; draw(); });
  for (const button of buttons) button.addEventListener("click", () => {
    const next = button.dataset.step;
    word = next === "back" ? word.slice(0, -1) : word + next;
    draw();
  });
  draw();
}
