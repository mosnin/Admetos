import {
  formatMcpReadList, mcpReadGroups, MCP_MIXED_READ_SCOPES, MCP_READ_LIST_APPS, MCP_READ_LIST_LIMIT,
} from "../../../packages/contracts/src/index.ts";
import { readCoverage } from "./coverage.mjs";
import { download } from "./files.mjs";

// Keep the caller checklists in this page's memory. No client, workspace,
// binding, authority or tool arguments belong in the resulting text.
export function startReadBuilder({ byId, element, fill, toolName, tools }) {
  const actor = byId("read-person");
  const app = byId("read-app");
  const output = byId("read-output");
  const selections = new Map(Array.from(actor.options, o => [o.value, new Map()]));
  const principal = () => actor.value === "agent" ? "agent" : "person";
  const permitted = () => tools.filter(t => t.readList && t.audiences.includes(actor.value));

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
    output.value = text;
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
  renderApps();
}
