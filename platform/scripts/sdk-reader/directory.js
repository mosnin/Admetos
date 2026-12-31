// Compare recorded assignments and local service calls. No SDK connection leaves the guide.
function setupDirectory({ $, assets, set, count, bars }) {
  const report = name => JSON.parse(assets["evidence/" + name + ".json"]);
  function compare() {
    const source = "locality-" + $("contacts-size").value + "-independent";
    const { profiles, assignments } = report(source);
    const plan = assignments.find(row => row.depth === Number($("contacts-depth").value));
    const reads = profiles * 2;
    set("contacts-count", count(reads));
    set("contacts-percent", (plan.optimum * 100 / reads).toLocaleString("en-US", { maximumFractionDigits:4 }) + "%");
    set("contacts-moved", count(plan.moved));
    set("contacts-steps", count(plan.steps));
    bars("contacts-bars", [["Same prefix", plan.identity],["Greedy", plan.greedy],["Best pairing", plan.optimum]]);
    const saved = plan.optimum - plan.identity;
    set("contacts-summary", reads === plan.identity
      ? "All checks already run on one machine. There is nothing to move."
      : `The best pairing keeps ${count(saved)} more reads local. ${count(reads - plan.optimum)} still cross a machine boundary.`);
    $("contacts-evidence").href = "#data~evidence/" + source + ".json";
  }
  const samples = [22,24].flatMap(v => report("directory-batches-node" + v).measurements.map(row => ({ ...row, runtime:v })));
  function median(xs) {
    if (xs.length !== 12) throw Error("Incomplete transport comparison");
    const s = xs.slice().sort((a, b) => a - b);
    return (s[5] + s[6]) / 2;
  }
  function replay() {
    const delay = Number($("grouping-delay").value);
    const key = $("grouping-measure").value;
    const cases = samples.filter(t => t.injectedMs === delay && t.actors + "-" + t.depth === $("grouping-case").value);
    const fields = {
      envelopes: t => t.envelopes, bytes: t => t.bytesOut + t.bytesBack,
      tail: t => t.callMs.p95, group: t => t.groupMs.mean, wait: t => t.connectionMs.mean, elapsedMs: t => t.elapsedMs,
    };
    const metric = fields[key];
    const choices = [["Individual", "single"], ["Microtask", "microtask"], ["2 ms timer", "timer"]];
    const ms = !["envelopes","bytes"].includes(key);
    const rows = choices.map(([label,mode]) => {
      const center = median(cases.filter(t => t.mode === mode).map(metric));
      const amount = center.toLocaleString("en-US", { maximumFractionDigits:ms ? 3 : 1 });
      return [label,center,amount + (ms ? " ms" : "")];
    });
    bars("grouping-bars", rows, Math.max(0.001, ...rows.map(r => r[1])));
    const { total, approved, denied, ideal } = cases[0];
    const paired = cases.filter(t => t.mode === "timer");
    const wins = paired.filter(t => t.elapsedMs < cases.find(x => x.mode === "single" &&
      x.repeat === t.repeat && x.storage === t.storage && x.runtime === t.runtime).elapsedMs).length;
    set("grouping-summary", `Each run checked all ${total} questions, allowed ${approved} and denied ${denied}. ` +
      `The minimum was ${ideal} private ${ideal === 1 ? "request" : "requests"}. ` +
      `The timer finished sooner than individual requests in ${wins} of 12 paired trials.`);
  }
  for (const id of ["contacts-size","contacts-depth"]) $(id).addEventListener("change",compare);
  for (const id of ["grouping-delay","grouping-case","grouping-measure"]) $(id).addEventListener("change",replay);
  compare();
  replay();
}
