import { MCP_SELECTION_REASONS } from "../../../packages/contracts/src/index.ts";
import { compareMcpReceipts, verifyMcpReceipt, MCP_RECEIPT_BYTES } from "../../../packages/conformance/src/mcp-receipts.ts";

function minimum(limit) {
  if (!limit) return "no added minimum";
  return (limit.people === 1 ? "1 person" : limit.people + " people") +
    (limit.admins ? (limit.admins === 1 ? " including 1 admin" : " including " + limit.admins + " admins") : "");
}

const messages = {
  invalid_earlier: "Check the earlier file and its audit fingerprint. Use the unmodified receipt from Accounts.",
  invalid_later: "Check the later file and its audit fingerprint. Use the unmodified receipt from Accounts.",
  different_target: "Choose two revisions for the same setting in the same workspace.",
  immutable_key: "A fixed key has only one revision. Use Verify a saved receipt.",
  missing_commitment: "This file lacks the per-tool scope fingerprint. Only use the older or editable key option if a grouped comparison is sufficient.",
  different_assignment: "The exact list differs. Check the scope assignment for each tool, workspace and key.",
  missing_inputs: "This key restricts arguments. Choose exact fixed reads and include the original JSON.",
  different_inputs: "The read arguments differ. Check the restrictions and values for every selected tool.",
  invalid_receipt: "Could not verify this receipt. Check the original file and its independent audit fingerprint.",
  invalid_expectation: "Check the read list, caller, grant count and any argument JSON. Use none for a key with no grant limit.",
  different_kind: "The receipt covers another kind of connection.",
  different_limit: "The saved grant limit differs from the expected limit.",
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
  const list = byId("check-read-list");
  const inputs = byId("check-inputs");
  const status = byId("check-saved-status");
  const details = byId("check-saved-details");
  let request = 0;

  function reset() {
    request++;
    const audit = kind.value === "audit";
    const key = kind.value === "key" || kind.value === "grouped-key";
    byId("check-grants-field").hidden = !key;
    byId("check-list-field").hidden = audit;
    byId("check-inputs-field").hidden = kind.value !== "key";
    fill("check-list-help", kind.value === "key" ?
      "Check every tool and its own scopes against the fixed key’s original list. Enter none for a key with no grant limit." :
      "Check all apps, tools and each app’s combined scopes with graph access off. Grouped checks cannot detect a scope swap within one app.");
    check.disabled = !file.files.length || !digest.value.trim() || (!audit && !list.value) || (key && !grants.value);
    fill("check-saved-status", "");
    status.removeAttribute("data-result");
    details.replaceChildren();
    details.hidden = true;
  }
  function clear() {
    file.value = digest.value = list.value = inputs.value = grants.value = "";
    kind.value = "audit";
    reset();
  }
  for (const field of [file, digest, list, inputs, grants]) field.addEventListener(field === file ? "change" : "input", reset);
  kind.addEventListener("change", () => {
    list.value = inputs.value = grants.value = "";
    reset();
  });
  byId("clear-saved").addEventListener("click", clear);
  panel.addEventListener("toggle", () => { if (!panel.open) clear(); });
  window.addEventListener("pagehide", clear);
  window.addEventListener("hashchange", clear);

  function show(result) {
    status.dataset.result = result.ok ? "verified" : "failed";
    if (!result.ok) return fill("check-saved-status", messages[result.problem]);
    fill("check-saved-status", result.checked === "audit" ? "Receipt matches the supplied fingerprint." :
      result.checked === "audit_and_exact_reads" ? (result.hasFixedInputs ?
        "Fingerprint, exact reads, arguments and grant limit match." : "Fingerprint, exact reads and grant limit match.") :
        "Fingerprint and grouped read selection match.");
    const rows = element("dl");
    const add = (label, value) => {
      const row = element("div");
      row.append(element("dt", label), element("dd", String(value)));
      rows.append(row);
    };
    add("Setting", result.kind === "client" ? "OAuth" : result.kind);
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
    if (result.kind === "key") add("Lifetime read grants", result.readGrantLimit ?? "Unset");
    if (result.kind === "key") add("Argument restrictions", result.hasFixedInputs ? "Set" : "Unset");
    if (result.mode === "custom") {
      add("Selected apps", result.selectedApps);
      add("Selected tools", result.selectedTools);
      add("Scopes across apps", result.selectedScopes);
      add("Graph reads", result.graphReads);
    }
    if (result.hasClientRules) add("Saved client reviews", result.savedReviews);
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
      const target = grouped ? "key" : kind.value;
      const intent = target === "audit" ? undefined : { target, readList: list.value };
      if (target === "key") {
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

  function show({ before, after, relation, skippedRevisions, mayExpand, mayReduce, underlying, changeInputs }) {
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
