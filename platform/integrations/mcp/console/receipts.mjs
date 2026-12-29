import { MCP_SELECTION_REASONS } from "../../../packages/contracts/src/index.ts";
import { verifyMcpOAuthTicketReceipt, compareMcpReceipts, verifyMcpAgentReceipts, verifyMcpReceipt, MCP_RECEIPT_BYTES } from "../../../packages/conformance/src/mcp-receipts.ts";

function minimum(limit) {
  if (!limit) return "no added minimum";
  return (limit.people === 1 ? "1 person" : limit.people + " people") +
    (limit.admins ? (limit.admins === 1 ? " including 1 admin" : " including " + limit.admins + " admins") : "");
}

const selections = { inherit: "Inherited", custom: "Selected apps", off: "Off" };
const rules = {
  inherit: "Follow workspace", off: "Block agents", general: "General agent access",
  selected: "Selected reads", fixed: "Exact inputs", once: "One ticket per tool",
};

const messages = {
  different_agent_rule: "The saved rule on this agent differs from the expected rule.",
  invalid_workspace_receipt: "Check the workspace receipt and its independent audit fingerprint.",
  invalid_agent_receipt: "Check the agent receipt and its independent audit fingerprint.",
  unrelated_receipts: "Use distinct agent and workspace receipts from the same workspace.",
  different_combined_rule: "The two credential rules do not give the expected combined rule.",
  outside_workspace_selection: "The workspace selection does not cover the saved agent list. Check the app grants, versions, tools and scopes.",
  invalid_earlier: "Check the earlier file and its audit fingerprint. Use the unmodified receipt from Accounts.",
  invalid_later: "Check the later file and its audit fingerprint. Use the unmodified receipt from Accounts.",
  different_target: "Choose two revisions for the same setting in the same workspace.",
  immutable_key: "A fixed key has only one revision. Use Verify a saved receipt.",
  missing_commitment: "This file lacks the per-tool scope fingerprint. Only use the older or editable key option if a grouped comparison is sufficient.",
  different_assignment: "The exact list differs. Check the scope assignment for each tool and the original connection.",
  missing_inputs: "This key restricts arguments. Choose exact fixed reads and include the original JSON.",
  different_inputs: "The read arguments differ. Check the restrictions and values for every selected tool.",
  invalid_receipt: "Could not verify this receipt. Check the original file and its independent audit fingerprint.",
  invalid_expectation: "Check the read list, caller, grant count and any argument JSON. Use none for a key with no grant limit.",
  different_kind: "The receipt covers another kind of connection.",
  different_limit: "The saved grant limit differs from the expected limit.",
  different_group: "The required group differs. Check whether the original approval required all tickets in one request.",
  different_allocation: "The ticket rule differs. Check whether the key uses a shared limit or one ticket per tool.",
  different_selection: "The saved selection differs. Check graph access, every app, tool name and scope.",
  revision_order: "Choose two distinct revisions. Put the lower revision number first.",
};
const headings = {
  equivalent: "The limits are equivalent.", narrower: "The later limits are narrower.",
  broader: "The later limits are broader.", mixed: "Some limits change in each direction.",
};

async function readReceipt({ file, digest }) {
  const f = file.files[0];
  if (f.size < 2 || f.size > MCP_RECEIPT_BYTES) throw Error();
  const expected = digest.value.trim();
  const bytes = new Uint8Array(await f.arrayBuffer());
  if (bytes.length !== f.size) throw Error();
  return { bytes, expected };
}

function startSingle({ byId, element, fill }) {
  const panel = byId("receipt-check");
  const check = byId("check-saved");
  const file = byId("saved-receipt");
  const digest = byId("saved-digest");
  const kind = byId("check-kind");
  const grants = byId("check-grants");
  const local = byId("check-local");
  const rule = byId("check-rule");
  const workspace = byId("check-workspace");
  const otherDigest = byId("check-workspace-digest");
  const list = byId("check-read-list");
  const inputs = byId("check-inputs");
  const status = byId("check-saved-status");
  const details = byId("check-saved-details");
  let request = 0;

  function reset() {
    request++;
    const audit = kind.value === "audit";
    const pair = kind.value === "pair";
    byId("check-pair-fields").hidden = !pair;
    byId("check-local-field").hidden = kind.value !== "agent";
    const task = kind.value === "task" || kind.value === "together-task";
    fill("check-file-label", pair ? "Agent receipt" : task ? "OAuth task receipt" : "Saved receipt");
    fill("check-digest-label", pair ? "Agent audit fingerprint" : "Audit fingerprint");
    fill("check-list-label", pair ? "Original agent read list (optional)" : "Original read list");
    check.textContent = pair ? "Verify agent rules" : "Verify receipt";
    fill("clear-saved", pair ? "Clear receipts" : "Clear receipt");
    const once = kind.value === "once-key" || kind.value === "together-key";
    const key = once || kind.value === "key" || kind.value === "grouped-key";
    byId("check-grants-field").hidden = !key;
    byId("check-list-field").hidden = audit;
    byId("check-inputs-field").hidden = !task && !once && kind.value !== "key";
    fill("check-inputs-label", task || once ? "Original arguments (required)" : "Original arguments, if restricted");
    fill("check-list-help", pair ?
      "Include the list to check every selected tool and the combined scopes for each app against both receipts. This cannot detect two tools swapping scopes inside one app." :
      kind.value === "together-task" ? "Supply the original OAuth task, list and arguments. Check that the two or three tickets must be issued together." :
      kind.value === "together-key" ? "Enter the number of tools (2 or 3), list and original arguments. Require every ticket in one request." :
      task ? "Use the task receipt, the original person list and the exact arguments. Get the fingerprint from the task approval in Audit log. Editable OAuth settings have a separate receipt." :
      once ? "Enter the number of selected tools, the original list and the exact reviewed arguments. Require one ticket per tool." :
      kind.value === "key" ?
      "Check every tool and its own scopes against the fixed key’s original list. Enter none for a key with no grant limit." :
      "Check all apps, tools and each app’s combined scopes with graph access off. Grouped checks cannot detect a scope swap within one app.");
    check.disabled = !file.files.length || !digest.value.trim() || (!audit && !pair && !list.value) ||
      ((task || once) && !inputs.value) || (key && !grants.value) || (pair && (!rule.value || !workspace.files.length || !otherDigest.value.trim()));
    fill("check-saved-status", "");
    status.removeAttribute("data-result");
    details.replaceChildren();
    details.hidden = true;
  }
  function clear() {
    file.value = digest.value = list.value = inputs.value = grants.value = "";
    local.value = rule.value = workspace.value = otherDigest.value = "";
    kind.value = "audit";
    reset();
  }
  for (const field of [file, workspace, local, rule]) field.addEventListener("change", reset);
  for (const field of [digest, list, inputs, grants, otherDigest]) field.addEventListener("input", reset);
  kind.addEventListener("change", () => {
    list.value = inputs.value = grants.value = "";
    local.value = rule.value = workspace.value = otherDigest.value = "";
    reset();
  });
  byId("clear-saved").addEventListener("click", clear);
  panel.addEventListener("toggle", () => { if (!panel.open) clear(); });
  window.addEventListener("pagehide", clear);
  window.addEventListener("hashchange", clear);

  function show(result) {
    status.dataset.result = result.ok ? "verified" : "failed";
    if (!result.ok) return fill("check-saved-status", messages[result.problem]);
    const pair = result.format === "admetos.mcp.agent-receipts/v1";
    fill("check-saved-status", pair ? result.checked === "credential_rules_and_grouped_reads"
      ? "Both fingerprints, the combined rule and grouped reads match." : "Both fingerprints and the combined rule match." :
      result.kind === "task" ? "Task fingerprint, exact reads and arguments match." :
      result.checked === "audit" ? "Receipt matches the supplied fingerprint." :
      result.checked === "audit_and_exact_reads" ? (result.hasFixedInputs ?
        "Fingerprint, exact reads, arguments and grant limit match." : "Fingerprint, exact reads and grant limit match.") :
        "Fingerprint and grouped read selection match.");
    const rows = element("dl");
    const add = (label, value) => {
      const row = element("div");
      row.append(element("dt", label), element("dd", String(value)));
      rows.append(row);
    };
    if (result.kind === "task") {
      add("Selected apps", result.apps);
      add("Selected tools", result.tools);
      add("Tickets", result.issueTogether ? "All required together" : "One per selected tool");
      add("Argument restrictions", "Set");
      add("Selection deadline", "Set");
      details.append(rows, element("p",
        "This verifies the original task. Check current access and issued tickets in Accounts.", "warning"));
      details.hidden = false;
      return;
    }
    if (pair) {
      add("Combined rule", rules[result.rule]);
      for (const [title, item] of [["Workspace", result.workspace], ["Agent", result.agent]]) {
        add(title + " · revision " + item.revision, rules[item.rule]);
        add(title + " selection", selections[item.mode]);
        if (item.safety) add(title + " safety", item.safety);
        if (item.hasSelectionDeadline) add(title + " deadline", "Set");
      }
      if (result.requiresSelection) add("Individual selection", "Required");
      add("Workspace covers saved app choices", result.coversAgentApps === null ? "No saved app list" : result.coversAgentApps ? "Yes" : "No");
      details.append(rows, element("p",
        "These settings may come from different times. A pause, deadline or other rule can still block a request. Check live access in Accounts.", "warning"));
      details.hidden = false;
      return;
    }
    add("Setting", result.kind === "client" ? "OAuth" : result.kind);
    if (result.agentRule) add("Agent credentials", rules[result.agentRule]);
    add("Revision", result.revision);
    add("Rule", result.mode);
    if (result.requireChangeReview || result.changeApproval) add("Change preview", "Required");
    if (result.changeApproval) {
      add("Ordinary writes", minimum(result.changeApproval.changes));
      add("Irreversible actions", minimum(result.changeApproval.irreversible));
    }
    if (result.inputRules) {
      add("Change input limits", result.inputRules);
      add("Apps with limits", result.limitedProducts);
    }
    if (result.safety) {
      add("Safety limit", result.safety);
      add("Graph reads without this limit", result.savedGraphReads);
    }
    if (result.kind === "key") {
      add("Lifetime read grants", result.readGrantLimit ?? "Unset");
      if (result.readGrantLimit) add("Tickets", result.issueTogether ? "All required together" : result.oncePerTool ? "One per selected tool" : "Shared limit");
    }
    if (result.kind === "key") add("Argument restrictions", result.hasFixedInputs ? "Set" : "Unset");
    if (result.mode === "custom") {
      add("Selected apps", result.selectedApps);
      add("Selected tools", result.selectedTools);
      add("Scopes across apps", result.selectedScopes);
      add("Graph reads", result.graphReads);
    }
    if (result.hasClientRules) add("Saved client reviews", result.savedReviews);
    if (result.requireOAuthTickets) add("OAuth tasks", "One ticket per selected tool required");
    if (result.requireKeyTickets) add("Access keys", "One ticket per selected tool required");
    if (result.requiresSelection) add("Individual selection", "Required");
    if (result.hasSelectionDeadline) add("Selection deadline", "Set");
    details.append(rows);
    if (result.changeApproval) details.append(element("p",
      "Changes require a matching preview. Other settings and policy can raise the approval requirements. A saved setting cannot confirm who approved an action.", "warning"));
    else if (result.requireChangeReview) details.append(element("p",
      "Changes require a matching preview. An agent can request its own preview. Check human approval policy separately.", "warning"));
    if (result.inputRules) details.append(element("p",
      "Each affected app requires a preview for all changes. This report omits the values and app names.", "warning"));
    if (result.safety) details.append(element("p", result.safety === "paused" ?
      "A pause blocks new product and graph access. The counts describe saved choices." :
      "Only qualifying product reads can pass this setting. Saved choices can include other actions.", "warning"));
    if (result.mode === "inherit") details.append(element("p", "An inherited setting can allow access without explicit tool choices."));
    if (result.readGrantLimit) details.append(element("p", "Check Access keys for the remaining allowance. The receipt records the original limit."));
    details.hidden = false;
  }

  check.addEventListener("click", async () => {
    reset();
    if (check.disabled) return;
    const id = request;
    check.disabled = true;
    fill("check-saved-status", "Checking receipt…");
    try {
      const grouped = kind.value === "grouped-key";
      const once = kind.value === "once-key" || kind.value === "together-key";
      const together = kind.value === "together-key" || kind.value === "together-task";
      const target = grouped || once ? "key" : together ? "task" : kind.value;
      if (target === "pair") {
        const wanted = { rule: rule.value, ...(list.value && { readList: list.value }) };
        const [parent, agent] = await Promise.all([readReceipt({ file: workspace, digest: otherDigest }), readReceipt({ file, digest })]);
        if (id !== request) return;
        const result = await verifyMcpAgentReceipts(parent, agent, wanted);
        if (id === request) show(result);
        return;
      }
      if (target === "task") {
        const wanted = { readList: list.value, readInputs: inputs.value, ...(together && { issueTogether: true }) };
        const input = await readReceipt({ file, digest });
        if (id !== request) return;
        const result = await verifyMcpOAuthTicketReceipt(input, wanted);
        if (id === request) show(result);
        return;
      }
      const intent = target === "audit" ? undefined : { target, readList: list.value };
      if (target === "agent" && local.value) intent.agentRule = local.value;
      if (target === "key") {
        if (once) intent.oncePerTool = true;
        if (together) intent.issueTogether = true;
        if (grouped) intent.allowGrouped = true;
        else if (inputs.value) intent.readInputs = inputs.value;
        intent.readGrantLimit = grants.value === "none" ? null
          : /^[1-9][0-9]{0,4}$/.test(grants.value) ? Number(grants.value) : NaN;
      }
      const input = await readReceipt({ file, digest });
      if (id !== request) return;
      const result = await verifyMcpReceipt(input, intent);
      if (id === request) show(result);
    } catch {
      if (id !== request) return;
      status.dataset.result = "failed";
      fill("check-saved-status", "Use a local JSON receipt up to 544 KiB.");
    } finally {
      if (id === request) check.disabled = false;
    }
  });
  clear();
}

export function startReceiptReview({ byId, element, fill }) {
  startSingle({ byId, element, fill });
  const panel = byId("receipts");
  const compare = byId("compare-files");
  const status = byId("comparison-status");
  const details = byId("comparison-details");
  const sides = ["before", "after"].map(side => ({
    file: byId("receipt-" + side),
    digest: byId("digest-" + side),
  }));
  let request = 0;

  function reset() {
    request++;
    compare.disabled = sides.some(({ file, digest }) => !file.files.length || !digest.value.trim());
    fill("comparison-status", "");
    status.removeAttribute("data-result");
    details.replaceChildren();
    details.hidden = true;
  }
  function clear() {
    for (const { file, digest } of sides) file.value = digest.value = "";
    reset();
  }
  for (const { file, digest } of sides) {
    file.addEventListener("change", reset);
    digest.addEventListener("input", reset);
  }
  byId("clear-files").addEventListener("click", clear);
  panel.addEventListener("toggle", () => { if (!panel.open) clear(); });
  window.addEventListener("pagehide", clear);
  window.addEventListener("hashchange", clear);

  function show({ before, after, relation, skippedRevisions, mayExpand, mayReduce, underlying, changeInputs, agentCredentials, ticketRules }) {
    status.dataset.result = "verified";
    fill("comparison-status", "Both files match the supplied fingerprints. " + headings[relation]);
    const rows = element("dl");
    for (const [key, label] of [
      ["revision", "Revision"], ["mode", "Rule"], ["selectedApps", "Selected apps"],
      ["selectedTools", "Selected tools"], ["graphReads", "Graph reads"], ["selectedScopes", "Scopes across apps"], ["savedReviews", "Saved client reviews"],
    ]) {
      const row = element("div");
      row.append(element("dt", label), element("dd", before[key] + " → " + after[key]));
      rows.append(row);
    }
    if (before.agentRule && after.agentRule) {
      const line = "Agent credentials · " + rules[before.agentRule] + " → " + rules[after.agentRule];
      details.append(element("p", line));
      if (agentCredentials?.mayExpand) details.append(element("p",
        "The later rule accepts more agent credential types when access is enabled.", "warning"));
    }
    for (const [field, label] of [["requireOAuthTickets", "OAuth tickets"], ["requireKeyTickets", "Key tickets"]]) {
      if (before[field] || after[field]) {
        const state = x => x[field] ? "required" : "no ticket rule";
        details.append(element("p", label + " · " + state(before) + " → " + state(after)));
      }
    }
    if (ticketRules?.mayExpand.length) details.append(element("p",
      "More credentials may qualify if access is enabled · " + ticketRules.mayExpand.map(k => k === "oauth" ? "OAuth" : "keys").join(", "), "warning"));
    if (skippedRevisions) details.append(element("p", "Intermediate revisions omitted · " + skippedRevisions, "warning"));
    const reasons = keys => keys.map(k => MCP_SELECTION_REASONS[k]).join(", ");
    if (underlying) {
      details.append(element("p", "Safety limit · " + (before.safety ?? "none") + " → " + (after.safety ?? "none")));
      if (before.changeApproval || after.changeApproval) {
        for (const [key, label] of [["changes", "Ordinary writes"], ["irreversible", "Irreversible actions"]]) {
          details.append(element("p", label + " · " + minimum(before.changeApproval?.[key]) + " → " + minimum(after.changeApproval?.[key])));
        }
      }
      if (before.requireChangeReview || after.requireChangeReview || before.changeApproval || after.changeApproval) {
        const route = record => record.requireChangeReview || record.changeApproval ? "required" : "no extra requirement here";
        details.append(element("p", "Change preview · " + route(before) + " → " + route(after)));
      }
      if (changeInputs) {
        details.append(element("p", "Change input limits · " + (before.inputRules ?? 0) + " → " + (after.inputRules ?? 0)));
        if (changeInputs.mayExpand) details.append(element("p",
          "The later revision may allow new input values or a different app version, even after a pause.", "warning"));
        if (changeInputs.mayReduce) details.append(element("p",
          "Some values or app versions may become unavailable."));
      }
      if (underlying.relaxesSafety) details.append(element("p", "The later revision relaxes the safety limit.", "warning"));
      details.append(element("p", underlying.identical ? "Saved choices beneath the safety limit are identical." :
        "Saved choices beneath the safety limit differ. Without that limit, " + headings[underlying.relation].toLowerCase(),
        underlying.identical ? "" : "warning"));
      if (underlying.mayExpand.length) details.append(element("p",
        "Without the safety limit, may allow more · " + reasons(underlying.mayExpand), "warning"));
    }
    if (mayExpand.length) details.append(element("p", "May allow more · " + reasons(mayExpand), "warning"));
    if (mayReduce.length) details.append(element("p", "May allow less · " + reasons(mayReduce)));
    details.append(rows);
    details.append(element("p", "Counts cover explicit choices, including inactive ones. Inherit can allow access with zero selected tools."));
    details.hidden = false;
  }

  compare.addEventListener("click", async () => {
    reset();
    if (compare.disabled) return;
    const id = request;
    compare.disabled = true;
    fill("comparison-status", "Checking both receipts…");
    try {
      const [earlier, later] = await Promise.all(sides.map(readReceipt));
      if (id !== request) return;
      const result = await compareMcpReceipts(earlier, later);
      if (id !== request) return;
      if (result.ok) show(result);
      else {
        status.dataset.result = "failed";
        fill("comparison-status", messages[result.problem]);
      }
    } catch {
      if (id !== request) return;
      status.dataset.result = "failed";
      fill("comparison-status", "Use local JSON receipts up to 544 KiB each.");
    } finally {
      if (id === request) compare.disabled = false;
    }
  });
  clear();
}
