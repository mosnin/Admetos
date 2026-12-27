function setupProject({ $, set, el, assets, project }) {
  const id = $("project-id");
  const template = $("project-template");
  const pin = $("project-pin");
  const stats = JSON.parse(assets["evidence/summary.json"]).starters;
  const slug = new RegExp(project.pattern);
  function render() {
    const name = id.value;
    const app = template.value === "notes" ? "notes" : "read";
    const reserved = project.reserved.includes(name);
    const valid = !reserved && slug.test(name) && name.length <= project.max;
    const expected = pin.value;
    const pinned = /^sha256:[a-f0-9]{64}$/.test(expected);
    const ready = valid && (!expected || pinned);
    id.setAttribute("aria-invalid", String(!valid));
    pin.setAttribute("aria-invalid", String(Boolean(expected && !pinned)));
    $("project-copy").disabled = !ready;
    set("project-meaning", valid
      ? stats[app].portableFiles + " files in ../" + name + " · https://" + name + ".example.com"
      : reserved ? "That id belongs to a platform service. Choose a different id."
        : "Use 2 to " + project.max + " lowercase letters, digits and hyphens. Start with a letter and end with a letter or digit.");
    set("project-step", !valid ? "Check the app id" : !ready ? "Use sha256: and 64 lowercase hex digits"
      : pinned ? "Create the reviewed files" : "Preview the files");
    const command = "node create.mjs ../" + name + " --template " + app;
    const review = pinned ? " --expect " + expected : " --dry-run";
    // Keep flags intact on phones. Clipboard text still uses ordinary spaces.
    const words = ready ? (command + review + " --json").split(" ") : [];
    $("project-command").replaceChildren(...words.flatMap((word, i) =>
      i ? [" ", el("span", word)] : [el("span", word)]));
    $("project-command").hidden = !ready;
  }
  function reset() { pin.value = ""; render(); }
  id.addEventListener("input", reset);
  template.addEventListener("change", reset);
  pin.addEventListener("input", render);
  render();
}
