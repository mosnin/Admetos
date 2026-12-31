function setupRegistration({ $, assets, count, bars, set, el }) {
  function measured(name) {
    const read = node => JSON.parse(assets["evidence/registration-" + name + "-node" + node + ".json"]);
    const a = read(22), b = read(24);
    delete a.node;
    delete b.node;
    if (JSON.stringify(a) !== JSON.stringify(b)) throw Error("Registration evidence differs by runtime");
    return a;
  }
  const current = measured("current"), costs = measured("cost");
  const immediate = new Map(current.legacy.map(r => [r.timing, r]));
  const staged = new Map(current.staged.map(r => [r.kind, r]));
  const meaning = {
    reply: "The host saw no activation response. Inspection found the binding active. A signed event had already committed. Repeating activation kept the same subscription.",
    request: "The host saw no activation response. Inspection found a preparation. Activating that same binding allowed the first delivery.",
    lost_initial: "The host received no key. The preparation stayed outside delivery and will expire. Do not assume the key can be read from a list.",
    expired: "The server clock reached the end of the offer. Both activation and inspection reported absence. Review a fresh setup.",
    retired: "The host retired the binding before activation. A later request could not recreate it. No work reached the app.",
    local: "The local lifetime changed. The SDK stopped activation before sending it and the host retired the preparation.",
    reinstall: "The Accounts generation changed. The service refused activation with the old credential. Start the new installation with a fresh key.",
    narrow: "The current grant no longer covered the filter. The service refused activation. Review the reduced permission.",
    normal: "The key became readable before activation. A repeated activation kept one live row, and one event committed before retirement.",
    before: "The app refused the first delivery because it had no key yet. The host saved the key, then explicitly requested redelivery. That request succeeded.",
    lost: "The service created a live row. The host never received the key. The app refused the event and cannot recover the secret through a list.",
    after: "The host happened to save the key before the first POST. This order works. The immediate route cannot require that order.",
  };
  function show() {
    const key = $("setup-case").value, row = staged.get(key) ?? immediate.get(key);
    set("setup-route", staged.has(key) ? "Staged" : "Immediate");
    set("setup-observed", row.observed ?? "—");
    set("setup-answers", (row.replies ?? row.answers).join(" → ") || "None");
    set("setup-commits", count(row.committed));
    set("setup-meaning", meaning[key]);
  }
  function options(id, values) {
    const pick = $(id);
    for (const value of values) {
      const option = el("option", count(value));
      option.value = String(value);
      pick.append(option);
    }
    pick.value = String(values.at(-1));
  }
  options("key-case", current.overlap.map(row => row.n));
  function overlap() {
    const row = current.overlap.find(r => r.n === Number($("key-case").value));
    bars("key-bars", [
      ["First key", row.legacyVerified, count(row.legacyVerified)],
      ["Selected key", row.verified, count(row.verified)],
    ], row.n);
    set("key-reads", count(row.reads));
    set("key-tx", count(row.transactions));
    set("key-work", count(row.committed));
    set("key-summary", row.n === 1
      ? "The only key works. A single registration does not reveal a problem with overlapping filters."
      : "Each subscription signed the same event with its own key. The receiver verified all " + count(row.verified) +
        " deliveries and recognized " + count(row.verified - row.newWork) + " as duplicates.");
  }
  options("replace-count", costs.replacements.filter(r => !r.history).map(r => r.replacing));
  function replace() {
    const group = Number($("replace-count").value), history = Number($("replace-history").value);
    const row = costs.replacements.find(r => r.history === history && r.replacing === group);
    set("replace-state", row.state);
    set("replace-live", count(row.live));
    set("replace-reads", count(row.promotion.read));
    set("replace-writes", count(row.promotion.written));
    set("replace-summary", row.pending
      ? "All 50 positions already belong to the current generation. The registration remains prepared. No keys were erased."
      : "The transaction retired " + count(row.erased) + (row.erased === 1 ? " earlier key" : " earlier keys") +
        " and activated one new binding. The disabled history stayed outside the live index.");
  }
  for (const [id, update] of [["setup-case", show], ["key-case", overlap], ["replace-count", replace], ["replace-history", replace]]) {
    $(id).addEventListener("change", update);
  }
  show();
  overlap();
  replace();
}
