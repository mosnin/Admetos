// The reader uses recorded outcomes only. The installed replay signs and verifies the fixture messages.
function setupWeb({ $, assets, el, set }) {
  const replay = JSON.parse(assets["evidence/web-flow.json"]);
  const messages = {
    active: "Every browser has an unexpired grant. A and B share an Accounts sign-in but have separate local handles.",
    local: "A lost its own handle. B still has a handle under the same sign-in. C has a separate sign-in.",
    delivered: "One stored notice blocks A and B. C can still open the page because the owner checks the exact sign-in.",
    repeated: "After restart the owner sees the same end marker. Repeating the notice leaves the other sign-in alone.",
    early: "The notice ended A and prevented B from completing its callback. C still has its own sign-in.",
    missed: "The product cannot observe an undelivered logout. Local policy and the short lifetime still apply.",
    expired: "The owner checked the clock before any cleanup. Even a missed notice cannot extend the local lifetime.",
    withdrawn: "The product denied access on the next read. This check runs even while the tokens are still current.",
  };
  const selector = $("web-event");
  const cells = replay.sessions.map((session, index) => {
    const block = el("div");
    const decision = el("strong");
    block.append(el("b", "Browser " + "ABC"[index]), el("span", "Sign-in " + session.split("-").at(-1)), decision);
    $("web-browsers").append(block);
    return decision;
  });
  set("web-home", replay.home);
  function show() {
    const event = selector.value;
    const current = replay.outcomes[event];
    const n = current.filter(Boolean).length;
    current.forEach((active, i) => {
      cells[i].textContent = active ? "Allowed" : "Closed";
      cells[i].className = active ? "web-open" : "";
    });
    set("web-count", n + " of 3 allowed.");
    set("web-explanation", messages[event]);
  }
  selector.addEventListener("change", show);
  show();
}
