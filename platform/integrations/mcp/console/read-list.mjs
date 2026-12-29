import {
  formatMcpReadList, mcpReadGroups, planMcpReadChecks, planMcpReadRuns,
  MCP_MIXED_READ_SCOPES, MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT,
  MCP_FIXED_INPUT_TOOLS, parseMcpReadInputs, MCP_TICKET_PLAN_MIN, MCP_TICKET_PLAN_LIMIT,
} from "../../../packages/contracts/src/index.ts";
import { readCoverage } from "./coverage.mjs";
import { download } from "./files.mjs";
import { workflows } from "../workflows.mjs";

// Keep the caller checklists in this page's memory. No client, workspace,
// binding, authority or tool arguments belong in the resulting text.
export function startReadBuilder({ byId, element, fill, toolName, tools }) {
  const actor = byId("read-person");
  const app = byId("read-app");
  const output = byId("read-output");
  const selections = new Map(Array.from(actor.options, o => [o.value, new Map()]));
  const principal = () => actor.value === "agent" ? "agent" : "person";
  const permitted = () => tools.filter(t => t.readList && t.audiences.includes(actor.value));
  const workflow = byId("workflow-picker");
  const selected = () => workflows.find(w => w.id === workflow.value);
  const use = byId("workflow-use");
  workflow.replaceChildren(...workflows.map(w => new Option(w.title, w.id)));

  // Never merge a partial template with an existing list. Recheck every
  // step against the exact inventory and caller before enabling a draft.
  function draft() {
    const w = selected();
    if (!w.audiences.includes(actor.value)) return { reason: "This caller cannot use every read." };
    if (!w.readList) return { reason: "Manual review required. A scope can also authorize spending." };
    if (selections.get(actor.value).size) return { reason: "Clear the current list before using a task." };
    const current = new Map(permitted().map(t => [t.name, t]));
    const rows = w.steps.map(({ name, scopes }) => ({ name, scopes }));
    for (const { name, scopes } of rows) {
      const match = current.get(name);
      if (!match || match.effect !== "read" || [...match.scopes].sort().join() !== scopes.join()) {
        return { reason: "Check the workflow against the current release." };
      }
    }
    formatMcpReadList({ principal: principal(), rows });
    return { rows, reason: "Start with these exact reads. Review before saving in Accounts." };
  }

  function updateDraft() {
    const { reason, rows } = draft();
    use.disabled = !rows;
    fill("workflow-status", reason);
  }

  function showWorkflow() {
    const w = selected();
    fill("workflow-question", w.question);
    fill("workflow-audiences", "Eligible callers at release — " + w.audiences.join(", ") + ".");
    byId("workflow-steps").replaceChildren(...w.steps.map(t => {
      const row = element("li");
      row.append(toolName("code", t.name), element("span", t.use),
        element("span", [t.scopes.join(" + "), t.output + " output", ...t.areas,
          ...(t.providerInput ? ["review provider input"] : [])].join(" · "), "small"));
      return row;
    }));
    fill("workflow-compare", w.compare);
    fill("workflow-caution", w.caution);
    fill("workflow-id", w.reviewId);
    showArguments();
    updateDraft();
  }

  function checkArguments(kind, mode, reads) {
    const choice = byId(kind).value;
    const status = {
      budget: "Require readCheck 3 and fits true. Check each group immediately before reading. Never add shared counts across groups. This reserves no tickets. If budget.requiredGroup appears or you require one debit, set requireAllTickets to true on the full group. Stop if unsupported or incomplete.",
      guards: "Require readCheck 2. Keep each private ifReadMatches with its name. For a limited key or a one-time approval, choose Check tickets and compare.",
      inspect: "Inspection only. Expect readCheck 1 with no comparison values. Never use this mode to retry a failed comparison.",
    };
    if (!Object.hasOwn(status, choice)) return "";
    fill(mode, status[choice]);
    return reads ? JSON.stringify({ reads, ...(choice === "budget" ? { includeReadBudget: true } :
      choice === "guards" ? { includeReadGuards: true } : {}) }) : "";
  }
  function showArguments() {
    byId("workflow-check").value = checkArguments("workflow-kind", "workflow-mode", selected().steps.map(t => t.name));
  }
  byId("workflow-kind").addEventListener("change", showArguments);
  workflow.addEventListener("change", showWorkflow);
  byId("workflow-select").addEventListener("click", () => {
    byId("workflow-check").focus();
    byId("workflow-check").select();
  });
  use.addEventListener("click", () => {
    const { rows } = draft();
    if (!rows) return updateDraft();
    selections.set(actor.value, new Map(rows.map(t => [t.name, t])));
    app.value = tools.find(t => t.name === rows[0].name).app;
    renderOptions();
    byId("comparison-plan").open = false;
    output.focus();
  });

  function renderCoverage(rows) {
    const { others, actions } = readCoverage(tools, actor.value, rows);
    const panel = byId("read-coverage");
    panel.hidden = !others.length;
    panel.open = false;
    const heading = others.length === 1 ? "1 other tool matches" : others.length + " other tools match";
    fill("coverage-title", heading + " these scopes" +
      (actions ? " · " + actions + (actions === 1 ? " action" : " actions") : ""));
    byId("coverage-list").replaceChildren(...others.map(t => {
      const row = element("li");
      row.append(toolName("code", t.name), element("span", t.effect, "effect " + t.effect));
      return row;
    }));
  }

  const picker = byId("read-check-group");
  const args = byId("read-check-args");
  const next = byId("read-check-next");
  const labels = new Map(tools.map(t => [t.name, t.app]));
  const kind = byId("read-check-kind");
  const planOption = byId("read-ticket-option");
  let requests = [], checkNames = [], listings = 0;
  const count = (n, label) => n + " " + label + (n === 1 ? "" : "s");
  function showGroup() {
    const whole = kind.value === "plan";
    const group = requests[picker.selectedIndex];
    const selected = whole ? planOption.disabled ? undefined : checkNames : group?.reads;
    if (whole) {
      args.value = selected ? JSON.stringify({ ticketReads: selected }) : "";
      fill("read-check-mode", selected
        ? "Use only with limited tickets and ticketReads support. Require readCheck 4 with complete and fits both true. Keep all names. Set requireAllTickets for each group of two or three. Nothing is reserved. Stop on any failure or incomplete group."
        : "A single ticket check needs 7 to 12 reads. Review your selection before continuing.");
    } else {
      args.value = checkArguments("read-check-kind", "read-check-mode", selected);
    }
    const summary = whole ? "1 request · 2 rate units" : count(requests.length, "request");
    fill("read-check-summary", selected ? summary + " · " + count(listings, "app listing") +
      " with all reads available and an empty cache." : "");
    fill("read-check-apps", selected ? [...new Set(selected.map(name => labels.get(name)))].join(" · ") : "");
    byId("read-check-picker").hidden = next.hidden = whole || requests.length < 2;
    byId("read-check-select").disabled = !args.value;
    next.disabled = whole || !group || picker.selectedIndex === requests.length - 1;
  }
  kind.addEventListener("change", showGroup);
  picker.addEventListener("change", showGroup);
  next.addEventListener("click", () => {
    if (next.disabled) return;
    picker.selectedIndex++;
    showGroup();
    args.focus();
  });
  byId("read-check-select").addEventListener("click", () => {
    args.focus();
    args.select();
    args.scrollTop = 0;
  });
  function renderChecks(rows) {
    checkNames = rows.map(row => row.name);
    const plan = checkNames.length ? planMcpReadChecks(checkNames) : undefined;
    requests = plan?.groups ?? [];
    listings = plan?.productListings ?? 0;
    if (!checkNames.length) kind.value = "guards";
    planOption.disabled = checkNames.length < MCP_TICKET_PLAN_MIN || checkNames.length > MCP_TICKET_PLAN_LIMIT;
    byId("read-checks").open = false;
    picker.replaceChildren(...requests.map((group, i) =>
      new Option((i + 1) + " of " + requests.length + " · " + count(group.reads.length, "read"), String(i))));
    showGroup();
  }

  const delivery = byId("read-delivery");
  const cap = byId("read-group-cap");
  const parallel = byId("read-wave-parallel");
  const inFlight = byId("read-wave-reads");
  const choice = byId("read-group-plan");
  const members = byId("read-group-members");
  let plans = [], feasible = [], deliveryNames = [];
  function showDelivery() {
    const plan = feasible[choice.selectedIndex];
    byId("wave-comparison").hidden = !plan;
    members.replaceChildren();
    members.scrollTop = 0;
    fill("wave-count", String(plan?.waveCount ?? ""));
    fill("wave-requests", String(plan?.peakGroups ?? ""));
    fill("wave-peak", String(plan?.peakReads ?? ""));
    if (!plan) {
      fill("read-group-summary", deliveryNames.length < 2 ? "" : !plans.length
        ? "No plan fits. A two-read limit needs an even number of reads."
        : "No plan fits this mixing limit. Check whether each app can form its own pairs or triples.");
      return;
    }
    const reads = plan.groups.reduce((total, group) => total + group.names.length, 0);
    fill("read-group-summary", feasible.length > 1
      ? count(reads - plan.requests, "fewer request") + (reads > plan.productListings
        ? " and " + count(reads - plan.productListings, "fewer app listing") : " and the same number of app listings") +
        " than " + reads + " separate reads."
      : count(plan.requests, "request") + " · " + count(plan.productListings, "app listing") + " · " + plan.mixedGroups + " mixed");
    for (const [i, wave] of plan.waves.entries()) {
      for (const position of wave.groups) {
        const group = plan.groups[position];
        const apps = [...new Set(group.names.map(name => labels.get(name)))];
        const item = element("li", apps.join(" + "));
        const label = element("span", "Wave " + (i + 1));
        label.className = "wave-label";
        item.prepend(label);
        item.append(...group.names.map(name => toolName("code", name)));
        members.append(item);
      }
    }
  }
  function constrainDelivery() {
    feasible = plans.filter(p => p.mixedGroups <= Number(cap.value));
    choice.replaceChildren(...feasible.map((p, i) => new Option(
      count(p.requests, "request") + " · " + count(p.waveCount, "wave") + " · " +
        count(p.productListings, "listing") + " · " + p.mixedGroups + " mixed", String(i))));
    byId("read-group-picker").hidden = feasible.length < 2;
    showDelivery();
  }
  function scheduleDelivery() {
    const maxParallelGroups = Number(parallel.value);
    const selectedCap = Number(cap.value);
    const selectedReads = inFlight.value;
    const bound = 3 * maxParallelGroups;
    // Keep a previously chosen hard read cap even if it exceeds the
    // new physical maximum. Restoring parallelism never loses the cap.
    const end = Math.max(bound, Number(selectedReads));
    inFlight.replaceChildren(new Option("Auto · " + bound, ""),
      ...Array.from({ length: end - 1 }, (_, i) => new Option("Up to " + (i + 2), String(i + 2))));
    inFlight.value = selectedReads;
    plans = deliveryNames.length < 2 ? [] : planMcpReadRuns(deliveryNames, {
      maxMixedGroups: 32, maxParallelGroups, ...(selectedReads ? { maxInFlightReads: Number(selectedReads) } : {}),
    });
    const counts = [...new Set([...plans.map(p => p.mixedGroups), selectedCap].filter(Boolean))].sort((a, b) => a - b);
    cap.replaceChildren(new Option("Keep apps separate", "0"),
      ...counts.map(n => new Option("Up to " + count(n, "mixed request"), String(n))));
    cap.value = String(selectedCap);
    constrainDelivery();
  }
  function renderDelivery(rows) {
    delivery.open = false;
    delivery.hidden = rows.length < 2;
    deliveryNames = rows.map(row => row.name);
    cap.value = "0";
    parallel.value = "1";
    inFlight.value = "";
    scheduleDelivery();
  }
  parallel.addEventListener("change", scheduleDelivery);
  inFlight.addEventListener("change", scheduleDelivery);
  cap.addEventListener("change", constrainDelivery);
  choice.addEventListener("change", showDelivery);

  // Keep arguments separate from the public checklist and all downloads.
  // A null placeholder cannot be approved as an empty argument object.
  const editor = byId("read-arguments");
  const privateJson = byId("read-argument-json");
  const select = byId("argument-select");
  let subject = "", names = [];
  function clearInputs() {
    privateJson.value = "";
    editor.open = false;
    select.disabled = true;
    fill("argument-feedback", "");
  }
  function updateInputs() {
    const valid = editor.open && !editor.hidden && parseMcpReadInputs(privateJson.value, names);
    select.disabled = !valid;
    fill("argument-feedback", valid ?
      "The tool names and JSON format match. Check every value and required field in your host." :
      "Use one object per read. Check field names, whole numbers, text and the 8 KiB limit.");
    return valid;
  }
  function resetInputs() {
    privateJson.value = JSON.stringify(Object.fromEntries(names.map(n => [n, null])), null, 2);
    updateInputs();
  }
  function renderInputs(rows) {
    const ids = rows.map(r => r.name);
    const fingerprint = JSON.stringify([actor.value, ids]);
    if (subject === fingerprint) return;
    clearInputs();
    subject = fingerprint;
    editor.hidden = principal() !== "person" || !ids.length || ids.length > MCP_FIXED_INPUT_TOOLS;
    names = editor.hidden ? [] : ids;
  }
  select.addEventListener("click", () => {
    const valid = updateInputs();
    if (!valid) return;
    privateJson.value = JSON.stringify(valid);
    privateJson.focus();
    privateJson.select();
  });
  privateJson.addEventListener("input", updateInputs);
  byId("argument-reset").addEventListener("click", resetInputs);
  editor.addEventListener("toggle", () => editor.open && !editor.hidden ? resetInputs() : clearInputs());
  window.addEventListener("pagehide", clearInputs);
  window.addEventListener("hashchange", clearInputs);

  function renderPlan() {
    const rows = [...selections.get(actor.value).values()].sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    const list = { principal: principal(), rows };
    const groups = mcpReadGroups(list);
    const text = rows.length ? formatMcpReadList(list) : "";
    byId("read-reset").disabled = !rows.length;
    byId("read-plan").hidden = !rows.length;
    fill("read-count", rows.length + (rows.length === 1 ? " read" : " reads") + " · " +
      groups.length + (groups.length === 1 ? " app" : " apps"));
    byId("read-scopes").replaceChildren(...groups.map(g => {
      const block = element("div");
      block.append(element("dt", g.app), element("dd", g.scopes.join(" + ")));
      return block;
    }));
    const mixed = [...new Set(groups.flatMap(g => g.scopes.filter(s => MCP_MIXED_READ_SCOPES.includes(s))))];
    byId("read-mixed").hidden = !mixed.length;
    fill("read-mixed", mixed.length ? "These scopes also cover actions. Keep the exact tool selection for " + mixed.join(", ") + "." : "");
    renderCoverage(rows);
    renderChecks(rows);
    renderDelivery(rows);
    renderInputs(rows);
    output.value = text;
    updateDraft();
  }

  function renderOptions() {
    const chosen = selections.get(actor.value);
    byId("read-options").replaceChildren(...permitted().filter(t => t.app === app.value).map(t => {
      const label = element("label", "", "check");
      const input = element("input");
      input.type = "checkbox";
      input.value = t.name;
      input.checked = chosen.has(t.name);
      const description = element("span");
      description.append(toolName("strong", t.name), element("span", t.scopes.join(" + ")));
      label.append(input, description);
      input.addEventListener("change", () => {
        if (input.checked) chosen.set(t.name, { name: t.name, scopes: t.scopes });
        else chosen.delete(t.name);
        try {
          renderPlan();
        } catch {
          chosen.delete(t.name);
          input.checked = false;
          renderPlan();
          fill("read-count", `Selection unchanged. Choose up to ${MCP_READ_LIST_LIMIT} reads across ${MCP_READ_LIST_APPS} apps.`);
        }
      });
      return label;
    }));
    renderPlan();
  }

  function renderApps() {
    const current = app.value;
    const apps = [...new Set(permitted().map(t => t.app))].sort();
    app.replaceChildren(...apps.map(name => new Option(name, name)));
    if (apps.includes(current)) app.value = current;
    renderOptions();
  }

  app.addEventListener("change", renderOptions);
  actor.addEventListener("change", renderApps);
  byId("read-reset").addEventListener("click", () => {
    selections.get(actor.value).clear();
    renderOptions();
    app.focus();
  });
  byId("read-select").addEventListener("click", () => {
    output.focus();
    output.select();
  });
  byId("read-save").addEventListener("click", () => {
    if (output.value) download("admetos-reads-" + principal() + ".txt",
      new Blob([output.value], { type: "text/plain;charset=UTF-8" }));
  });
  showWorkflow();
  renderApps();
}
