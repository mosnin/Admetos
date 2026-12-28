import { MCP_SELECTION_REASONS } from "../../../packages/contracts/src/index.ts";
import { compareMcpReceipts, MCP_RECEIPT_BYTES } from "../../../packages/conformance/src/mcp-receipts.ts";

const messages = {
  invalid_earlier: "Check the earlier file and its audit fingerprint. Use the unmodified receipt from Accounts.",
  invalid_later: "Check the later file and its audit fingerprint. Use the unmodified receipt from Accounts.",
  different_target: "Choose two revisions for the same setting in the same workspace.",
  revision_order: "Choose two distinct revisions. Put the lower revision number first.",
};
const headings = {
  equivalent: "The limits are equivalent.", narrower: "The later limits are narrower.",
  broader: "The later limits are broader.", mixed: "Some limits change in each direction.",
};

export function startReceiptReview({ byId, element, fill }) {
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

  function show({ before, after, relation, skippedRevisions, mayExpand, mayReduce }) {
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
    if (before.readGrantLimit !== undefined || after.readGrantLimit !== undefined) {
      const row = element("div");
      row.append(element("dt", "Lifetime read grants"),
        element("dd", (before.readGrantLimit ?? "Unset") + " → " + (after.readGrantLimit ?? "Unset")));
      rows.append(row);
    }
    if (skippedRevisions) details.append(element("p", "Intermediate revisions omitted · " + skippedRevisions, "warning"));
    const reasons = keys => keys.map(k => MCP_SELECTION_REASONS[k]).join(", ");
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
      const [earlier, later] = await Promise.all(sides.map(async ({ file, digest }) => {
        const f = file.files[0];
        if (f.size < 2 || f.size > MCP_RECEIPT_BYTES) throw Error();
        const expected = digest.value.trim();
        const bytes = new Uint8Array(await f.arrayBuffer());
        if (bytes.length !== f.size) throw Error();
        return { bytes, expected };
      }));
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
