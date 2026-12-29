import { MemberRole, SCOPES, MCP_TOOL_SCOPES_META } from "../../../packages/contracts/src/index.ts";
import { download, encode, readJson } from "./files.mjs";
import { startSourceCheck } from "./sources.mjs";
import { startGuide } from "./guide.mjs";
import {
  planMcpAdoption, resumeMcpAdoption, prepareMcpAdoption, prepareMcpPilot, pilotRead,
} from "../../../packages/conformance/src/mcp-adoption.ts";

const limit = 4 * 1024 * 1024;
// Synthetic fixture. Neither the example nor a real review uses a network.
const sample = {
  manifestVersion: 1, id: "notes", name: "Notes", description: "Workspace notes.",
  homepage: "https://notes.example.org", publisher: { name: "Example", url: "https://example.org" },
  auth: {
    redirectUris: ["https://notes.example.org/callback"], backchannelLogoutUri: "https://notes.example.org/logout",
    scopes: ["openid", "context:read", "context:write"], agents: { scopes: ["context:read"] },
  },
  mcp: { url: "https://notes.example.org/mcp", tools: [
    { name: "get.note", effect: "read", output: "untrusted" }, { name: "create_note", effect: "write" },
  ] },
};
const exampleListing = sample.mcp.tools.map(({ name, effect }) => ({
  name, annotations: { readOnlyHint: effect === "read" }, _meta: { [MCP_TOOL_SCOPES_META]: ["context:" + effect] },
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
}));

export function startReview({ byId, fill, element }) {
  let work, current, buttons, candidate, report, unsaved, editing, upload, exportName;
  const selectGuide = startGuide({ byId, fill });
  const resetSources = startSourceCheck({ byId, fill, element, start: data => processFile("open", () => data) });
  const picker = byId("review-file");
  const pending = byId("review-pending");
  const filter = byId("review-filter");
  const button = (id, action) => byId(id).addEventListener("click", action);
  const visible = (id, show) => { byId(id).hidden = !show; };
  function announce(message) {
    fill("review-message", message);
    if (message) byId("review-message").focus();
  }
  function forgetCandidate() {
    selectGuide();
    report = candidate = exportName = undefined;
    fill("review-result", "");
    byId("review-errors").replaceChildren();
    visible("review-exports", false);
    visible("review-errors", false);
  }
  function close() {
    if ((unsaved || editing) && !window.confirm("Discard the unsaved changes in this tab?")) return;
    work = buttons = current = undefined;
    resetPilot();
    unsaved = editing = false;
    filter.value = "";
    pending.checked = false;
    announce("");
    forgetCandidate();
    visible("review-work", false);
    visible("review-start", true);
    resetSources(false);
    for (const id of ["index", "scope-options", "actor-options", "title", "digest", "protocol", "name",
      "consequence", "native", "status", "progress", "hint", "count", "locked"]) byId("review-" + id).replaceChildren();
    byId("open-plan").focus();
  }
  window.addEventListener("beforeunload", e => {
    if (editing || unsaved) { e.preventDefault(); e.returnValue = true; }
  });
  button("review-close", close);

  async function start(input, action) {
    let source, draft;
    if (action === "match") {
      source = input;
      draft = work.plan;
    } else if (action === "resume") {
      source = work.source;
      draft = input;
    } else if (input?.format === "admetos.mcp-plan/v1") {
      draft = input;
    } else {
      source = input;
      const created = await planMcpAdoption(input);
      if (!created.ok) return announce("Open a valid product manifest with MCP tools or an Admetos worksheet.");
      draft = created.plan;
    }
    const result = await resumeMcpAdoption(draft, source);
    if (!result.ok) return announce("The worksheet is invalid or the source differs. Use the exact original manifest and an unmodified worksheet structure.");
    if (action === "resume" && unsaved && !window.confirm("Replace this tab’s answers with the selected worksheet?")) return;
    unsaved = action === "match" && unsaved;
    work = { ...result, source, demo: action === "demo" };
    editing = false;
    pending.checked = false;
    filter.value = "";
    announce("");
    forgetCandidate();
    visible("review-start", false);
    resetSources(true);
    visible("review-work", true);
    fill("review-title", (work.demo ? "Example · " : "") + work.plan.app);
    fill("review-digest", work.plan.source);
    fill("review-protocol", (work.plan.currentProtocol ?? "Undeclared") + " → " + work.plan.targetProtocol);
    fill("review-status", work.demo ? "Two example tools. Follow the hints, then check the example listing." :
      work.verified ? "Source matched. Original access declarations are locked." :
        "Draft only. Match the original manifest before editing saved answers or checking a listing.");
    visible("review-attach", !work.demo);
    fill("review-attach", work.verified ? "Load saved answers" : "Match source");
    fill("review-validate", work.demo ? "Check example listing" : "Open combined listing");
    buttons = work.plan.tools.map((t, i) => {
      const b = element("button", "", "rounded-control");
      b.type = "button";
      b.append(element("code", t.tool), element("span", "", "small"));
      b.addEventListener("click", () => {
        if (current === i || (editing && !window.confirm("Discard the unrecorded changes to this tool?"))) return;
        selectTool(i, true);
      });
      return b;
    });
    byId("review-index").replaceChildren(...buttons);
    resetPilot();
    updateProgress();
    selectTool(Math.max(0, work.plan.tools.findIndex(t => !t.access)), false);
    byId("review-title").tabIndex = -1;
    byId("review-title").focus();
  }

  function updateProgress() {
    const list = work.plan.tools;
    const completed = list.filter(t => t.access).length;
    byId("review-bar").max = list.length;
    byId("review-bar").value = completed;
    fill("review-progress", completed + " of " + list.length + " answered" + (unsaved ? " · Unsaved changes" : ""));
    for (const [i, t] of list.entries()) {
      buttons[i].lastChild.textContent = t.effect + " · " + (work.locked[i] ? "Locked" : t.access ? "Recorded" : "Unanswered");
    }
    applyFilter();
  }

  function applyFilter() {
    const q = filter.value.trim().toLowerCase();
    let matches = 0;
    work.plan.tools.forEach((t, i) => {
      const match = (!pending.checked || !t.access) && (t.name + " " + (t.nativeName ?? "") + " " + t.effect).toLowerCase().includes(q);
      buttons[i].hidden = !match;
      if (match) matches++;
    });
    fill("review-count", matches + (matches === 1 ? " tool" : " tools") + " found");
    return buttons.findIndex(b => !b.hidden);
  }
  function findTool() {
    const first = applyFilter();
    // Never discard an edit by filtering. The editor keeps the active tool
    // until its answer is recorded, discarded or explicitly switched.
    if (!editing && (current < 0 || buttons[current].hidden)) selectTool(first, false);
  }
  filter.addEventListener("input", findTool);
  pending.addEventListener("change", findTool);

  function option(value, label, note, checked, disabled) {
    const row = element("label", "", "radio rounded-control");
    const input = element("input");
    input.type = "checkbox";
    input.value = value;
    input.checked = !!checked;
    input.disabled = disabled;
    const description = element("span");
    description.append(element("strong", label));
    if (note) description.append(element("span", note));
    row.append(input, description);
    return row;
  }
  const values = id => Array.from(byId(id).querySelectorAll("input:checked"), input => input.value);
  function choice() {
    const principals = values("review-actors");
    const scopes = values("review-scopes");
    return principals.includes("person") ? { scopes, principals, personRoles: values("review-roles").sort() } : { scopes, principals };
  }
  const same = (a, b) => a.length === b.length && b.every(v => a.includes(v));

  function selectTool(i, focus) {
    current = i;
    editing = false;
    buttons.forEach((b, j) => j === i ? b.setAttribute("aria-current", "true") : b.removeAttribute("aria-current"));
    visible("review-editor", i >= 0);
    visible("review-empty", i < 0);
    if (i < 0) { ready(); return; }
    const { plan, locked } = work;
    const t = plan.tools[i];
    fill("review-name", t.tool);
    fill("review-consequence", [t.effect[0].toUpperCase() + t.effect.slice(1),
      t.readTicket && (t.readTicket === "single-use" ? "Single-use tickets" : "Single-use tickets with exact arguments"),
      t.needsOperationKey && "Operation key required", t.issuesCredential && "Issues credentials"].filter(Boolean).join(" · "));
    fill("review-native", t.nativeName ? "Client name · " + t.nativeName : "No portable name. Address this in the manifest.");
    visible("review-locked", locked[i]);
    fill("review-locked", work.verified ? "The product declares this access. Change it in the source review." :
      "Match the original manifest to see if you can edit this answer.");
    visible("review-hint", work.demo);
    if (work.demo) fill("review-hint", t.effect === "read" ?
      "Example read. Choose Person, Member and Agent with context:read." : "Example write. Choose Person and Owner with context:write.");
    byId("review-roles").disabled = byId("review-actors").disabled = byId("review-scopes").disabled = locked[i];
    byId("review-actor-options").replaceChildren(
      option("person", "Person", "", t.access?.principals.includes("person"), false),
      option("agent", "Agent", plan.agentScopes.length ? "" : "Unavailable for this product",
        t.access?.principals.includes("agent"), !plan.agentScopes.length),
    );
    const roles = t.access?.principals.includes("person") ? t.access.personRoles ?? MemberRole.options : [];
    byId("review-role-options").replaceChildren(...MemberRole.options.map(r =>
      option(r, r[0].toUpperCase() + r.slice(1), "", roles.includes(r), false)));
    byId("review-scope-options").replaceChildren(...plan.installationScopes.map(s =>
      option(s, s, SCOPES[s] + (plan.agentScopes.includes(s) ? "" : " · People only"), t.access?.scopes.includes(s), false)));
    visible("review-controls", !locked[i]);
    updateChoice();
    const list = byId("review-index");
    const active = buttons[i];
    if (!active.hidden) {
      const delta = active.getBoundingClientRect().top - list.getBoundingClientRect().top;
      if (delta < 0 || delta + active.offsetHeight > list.clientHeight) list.scrollTop += delta;
    }
    if (focus) byId("review-name").focus();
  }
  function updateChoice() {
    const { scopes, principals, personRoles } = choice();
    visible("review-roles", !!personRoles);
    const prev = work.plan.tools[current].access;
    const previousRoles = prev?.principals.includes("person") ? prev.personRoles ?? MemberRole.options : [];
    editing = !same(prev?.scopes ?? [], scopes) || !same(prev?.principals ?? [], principals) ||
      !same(previousRoles, personRoles ?? []);
    const personOnly = principals.includes("agent") && scopes.some(s => !work.plan.agentScopes.includes(s));
    const reason = !principals.length || !scopes.length ? "Choose at least one principal and one scope." :
      personRoles?.length === 0 ? "Choose at least one workspace role for people." :
      personOnly ? "Agents cannot use the selected people-only scopes. Adjust the principals or scopes." : "";
    fill("review-advice", reason || (editing ? "Record this answer before saving your worksheet." : "Answer recorded."));
    byId("review-advice").classList.toggle("warning", personOnly);
    byId("review-apply").disabled = !editing || !!reason || work.locked[current];
    fill("review-undo", editing ? "Discard changes" : "Clear answer");
    visible("review-undo", editing || !!prev);
    if (editing) forgetCandidate();
    ready();
  }
  byId("tool-review").addEventListener("change", updateChoice);
  button("review-undo", () => {
    if (work.locked[current]) return;
    if (!editing) {
      work.plan.tools[current].access = null;
      resetPilot();
      unsaved = true;
      forgetCandidate();
      updateProgress();
    }
    selectTool(current, true);
  });
  button("review-apply", () => {
    if (work.locked[current] || byId("review-apply").disabled) return;
    const tools = work.plan.tools;
    tools[current].access = choice();
    resetPilot();
    unsaved = true;
    updateProgress();
    const unanswered = (_, i) => !buttons[i].hidden && !tools[i].access;
    const next = tools.findIndex((t, i) => i > current && unanswered(t, i));
    const other = next >= 0 ? next : tools.findIndex(unanswered);
    if (other < 0 && pending.checked) {
      pending.checked = false;
      applyFilter();
    }
    selectTool(other >= 0 ? other : buttons[current].hidden ? applyFilter() : current, true);
    if (tools.every(t => t.access)) byId(work.verified ? "review-validate" : "review-attach").focus();
  });

  function resetPilot() {
    // Selections never carry across worksheet changes. Explicit opt-in for
    // each checked read is separate from recording the underlying grants.
    const choices = [];
    if (work?.verified && work.plan.tools.length > 1 && !work.plan.currentProtocol && !work.locked.some(Boolean)) {
      for (const [i, entry] of work.plan.tools.entries()) {
        if (!pilotRead(entry, work.source.mcp.tools[i])) continue;
        const access = entry.access;
        choices.push(option(entry.tool, entry.tool, access.principals.map(p =>
          p === "person" && access.personRoles ? access.personRoles.join(" or ") : p).join(" and ") + " · " +
          access.scopes.join(" + "), false, false));
      }
    }
    byId("pilot-options").replaceChildren(...choices);
    byId("pilot-ticket").value = "fixed-single-use";
    byId("review-pilot").open = false;
    visible("review-pilot", choices.length > 0);
    fill("pilot-count", "");
    fill("pilot-check", work?.demo ? "Check example pilot" : "Open pilot listing");
  }
  const ticket = () => byId("pilot-ticket").value;
  function countPilot() {
    const exact = ticket() === "fixed-single-use";
    fill("pilot-ticket-help", ticket() === "none" ?
      "Other permissions still apply. A read can be available to ordinary OAuth clients." :
      "Use a shared ticket store. Personal keys need a grant limit" + (exact ? " and exact arguments." : ".") +
      " Agents need one ticket per selected tool with exact arguments. Ordinary OAuth clients cannot use these reads.");
    const count = values("pilot-options").length;
    const deferred = work.plan.tools.length - count;
    byId("pilot-selection").disabled = editing;
    byId("pilot-check").disabled = editing || !count || deferred < 1 || !work.verified;
    fill("pilot-count", editing ? "Record or discard the current edit first." :
      !deferred ? "For all tools use the complete listing above." : count + " included · " + deferred + " deferred");
  }
  byId("pilot-selection").addEventListener("change", () => {
    forgetCandidate();
    countPilot();
  });
  function ready() {
    countPilot();
    const complete = work.plan.tools.every(t => t.access);
    byId("review-download").disabled = editing;
    byId("review-attach").disabled = editing;
    byId("review-validate").disabled = !complete || !work.verified || editing;
    fill("review-next", editing ? "Record or discard the current edit first." :
      !complete ? "For a full release, answer each tool. You can save a partial worksheet at any time." :
        !work.verified ? "Match the original manifest above before checking the product listing." :
          work.demo ? "Compare the two answers with the example schemas and scope metadata." :
            "Open one local JSON file with the combined, deduplicated tool list for this product.");
  }
  async function validate(listing, pilot) {
    forgetCandidate();
    const result = pilot ? await prepareMcpPilot(work.source, work.plan, listing, values("pilot-options"),
      ticket() === "none" ? undefined : ticket()) :
      await prepareMcpAdoption(work.source, work.plan, listing);
    if (result.ok) {
      const output = encode(result.candidate);
      if (output.size > limit) return announce("The formatted candidate exceeds 4 MiB. Reduce the source size.");
      candidate = output;
      report = encode(result.report);
      exportName = work.plan.app + (pilot ? ".pilot" : "");
      const count = result.report.toolCount;
      const status = pilot ? "Pilot checks passed. " + count + " included, " + result.report.deferred.length + " deferred. " +
        (result.report.readTicket === "fixed-single-use" ? "Requires a single-use ticket and exact arguments." :
          result.report.readTicket ? "Requires a single-use ticket." : "No additional ticket requirement.") :
        "Static checks passed for " + count + (count === 1 ? " tool." : " tools.");
      fill("review-result", status + " Runtime access remains unverified.");
      fill("review-candidate", pilot ? "Save pilot candidate" : "Save candidate");
      selectGuide({ manifest: result.candidate, listing, stem: exportName, demo: work.demo });
      visible("review-exports", true);
    } else {
      // Only allow constrained messages about declared tools. A validator
      // can otherwise echo fields supplied by untrusted manifest content.
      const tools = new Set(work.plan.tools.map(t => t.tool));
      const problems = result.problems.filter(p => tools.has(p.split(" ")[0]) ||
        (p.startsWith("Missing from the combined fixture listing: ") && tools.has(p.split(" ").at(-1))) ||
        p === "A tool in the listing is duplicated or undeclared.");
      byId("review-errors").replaceChildren(...problems.slice(0, 10).map(p => element("li", p)));
      visible("review-errors", !!problems.length);
      const failure = pilot ? "Pilot checks failed. Supply only the selected reads, with matching scopes and read-only annotations. " :
        "Static checks failed. Review the manifest, scopes and listing together. ";
      fill("review-result", failure +
        (problems.length > 10 ? "Showing the first 10 tool issues. " : "") + "Use the local CLI for the full report.");
    }
    byId("review-result").focus();
  }

  async function processFile(action, task) {
    announce("");
    const checking = action === "validate" || action === "pilot";
    if (checking) forgetCandidate();
    const panel = byId("workbench");
    panel.inert = true;
    panel.setAttribute("aria-busy", "true");
    try {
      const data = await task();
      if (checking) await validate(data, action === "pilot");
      else await start(data, action);
    } catch {
      announce("Could not check this file. Use local UTF-8 JSON up to 4 MiB and a browser that supports Web Crypto.");
    } finally {
      panel.inert = false;
      panel.removeAttribute("aria-busy");
      if (!byId("review-message").textContent && work) {
        byId(checking ? "review-result" : "review-title").focus();
      }
    }
  }
  function open(action) {
    upload = action;
    picker.value = "";
    picker.click();
  }
  picker.addEventListener("change", () => {
    const file = picker.files[0];
    picker.value = "";
    if (file) void processFile(upload, () => readJson(file, limit));
  });
  button("open-plan", () => open("open"));
  button("review-demo", () => processFile("demo", () => sample));
  button("review-attach", () => open(work.verified ? "resume" : "match"));
  button("review-validate", () => work.demo ? processFile("validate", () => exampleListing) : open("validate"));
  button("pilot-check", () => {
    if (!work.demo) return open("pilot");
    const names = new Set(values("pilot-options"));
    return processFile("pilot", () => exampleListing.filter(t => names.has(t.name)));
  });
  button("review-download", () => {
    download(work.plan.app + ".plan.json", encode(work.plan));
    unsaved = false;
    updateProgress();
  });
  button("review-candidate", () => download(exportName + ".candidate.json", candidate));
  button("review-report", () => download(exportName + ".report.json", report));
}
