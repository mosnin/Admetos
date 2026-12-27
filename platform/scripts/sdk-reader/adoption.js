function setupAdoption({ $, assets, el, set }) {
  const { trials } = JSON.parse(assets["evidence/adoption-node22.json"]);
  const labels = {
    "messaging-person": "Messaging · person",
    "messaging-read": "Messaging · agent with read access",
    "messaging-both": "Messaging · agent with read and send access",
    "research-none": "Research · no scopes",
    "research-read": "Research · read scope",
    "research-all": "Research · all declared scopes",
    drive: "Drive · build",
    cards: "Cards · build",
    candor: "Candor · build",
    jobdesk: "Job Desk · build",
    fieldnotes: "Field Notes · build",
  };
  const listing = $("catalog-source");
  for (const [key, label] of Object.entries(labels)) {
    const option = el("option", label);
    option.value = key;
    listing.append(option);
  }
  function show() {
    const { coverage, declared, listed, missingOutput, needs } = trials.find(t => t.name === listing.value);
    const view = coverage === "view";
    set("catalog-declared", declared);
    set("catalog-listed", listed);
    set("catalog-gap", view ? "Unobserved" : "Unlisted");
    set("catalog-remaining", declared - listed);
    set("catalog-outputs", listed - missingOutput);
    const parts = [];
    if (view && declared !== listed)
      parts.push("This caller cannot establish whether the remaining tools are present. Review a complete build.");
    if (view && declared === listed)
      parts.push("This caller saw every declared name. Other callers can see fewer.");
    if (needs.inputShape)
      parts.push("The visible inputs allow extra fields. Check existing calls before tightening them.");
    if (missingOutput)
      parts.push("No visible tool declares a success schema. Check the handler and older readers before adding one.");
    else if (listed)
      parts.push("Each visible tool declares its output and the error profile. Check access, conditions, keys and behavior separately.");
    set("catalog-explanation", parts.join(" "));
  }
  listing.addEventListener("change", show);
  show();
}
