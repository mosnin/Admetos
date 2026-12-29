import { AppManifest, MCP_CORE_TOOL_NAMES, mcpDigest, mcpReadRow, scrubText, toolOutput, type ToolPolicyDeclaration } from "@admetos/contracts";
import { record } from "@admetos/sdk/mcp-wire";
import { reviewedListingDigest, reviewMcpProduct } from "./mcp-review.js";

export const MCP_GUIDE_BYTES = 16 * 1024;
export const GUIDE_REFERENCE = "\n## Release reference\n";
const encoder = new TextEncoder();
const code = (s: string) => "`" + s + "`";
const order = (a: { name: string }, b: { name: string }) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
const effects = ["read", "write", "destructive", "external"] as const;
const intro = [
  "", "Use the live connection to confirm availability and arguments. This reference grants no access.",
  "Read list indicates eligibility for a portable permission request. An inverse needs its own authorization.", "",
];
const columns = [
  "| Name on the gateway | Effect | Required scopes | Principal | Output | Special handling | Read list |",
  "| --- | --- | --- | --- | --- | --- | --- |",
];

/** @internal Use only after product review. Share the same projection
 * with the inventory. Never copy descriptions, schema strings or URLs. */
export function guideTool(app: string, t: ToolPolicyDeclaration) {
  const access = t.access!;
  const notes = [...(t.areas ?? []), ...(t.irreversible ? ["irreversible"] : []), ...(t.credential ? ["issues a credential"] : []),
    ...(t.readTicket ? [t.readTicket === "single-use" ? "single-use ticket" : "single-use ticket with exact arguments"] : []),
    ...(t.compensation === "manual" ? ["manual undo"] : typeof t.compensation === "object" ? ["inverse"] : [])];
  const actors = access.principals.map(p => p === "person" && access.personRoles
    ? "person (" + access.personRoles.join(" or ") + ")" : p);
  const selectable = access.principals.some(actor => mcpReadRow(app, t, actor));
  const name = app + "_" + t.name;
  const fields = [t.effect, access.scopes.map(code).join(" + "), actors.join(", "), toolOutput(t),
    notes.join(", ") || "—", selectable ? "Yes" : "—"];
  const summary = fields.join(" | ");
  return { name, notes, selectable, summary, row: "| " + code(name) + " | " + summary + " |" };
}

export const guideColumns = () => [...columns];
const invalid = () => new TypeError("Check the product guide's front matter, instructions, names and byte budget.");

/** @internal Called after review, with trusted operator text. Keep the
 * entire workflow. Never publish a truncated reference or partial row. */
export function compileGuide(manifest: AppManifest, instructions: string) {
  const id = manifest.id;
  const name = "admetos-app-" + id;
  // A product with a double hyphen can use the gateway and common
  // guides. It has no exact portable Agent Skills directory name.
  if (id.includes("--") || typeof instructions !== "string" || !instructions.endsWith("\n") || instructions.length > MCP_GUIDE_BYTES ||
      instructions.includes(GUIDE_REFERENCE) || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(instructions.replaceAll("\n", "")) ||
      scrubText(instructions).count || /\b(?:https?:\/\/|file:|data:[^\s,]+,|javascript:)/i.test(instructions)) {
    throw invalid();
  }
  const header = /^---\nname: ([^\n]+)\ndescription: ([^\n]+)\n---\n\n# ([^\n]+)\n\n(\S[\s\S]*)$/.exec(instructions);
  if (!header || /^---$/m.test(header[4]!) || header[1] !== name || !/^[A-Z][A-Za-z0-9, .'()-]{1,510}\.$/.test(header[2]!) ||
      header[3]!.length > 128 || !header[3]!.trim() || !manifest.mcp?.tools.length) throw invalid();
  const tools = [...manifest.mcp.tools].sort(order);
  const rows = tools.map(tool => guideTool(id, tool));
  const names = new Set([...MCP_CORE_TOOL_NAMES, ...rows.map(r => r.name)]);
  for (const match of instructions.matchAll(/`([a-z][a-z0-9-]*_[A-Za-z0-9_.-]+)`/g)) {
    if (!names.has(match[1]!)) throw invalid();
  }
  const prefix = instructions + GUIDE_REFERENCE;
  function fit(mode: "table" | "grouped" | "summary", reference: string[]) {
    const text = prefix + reference.join("\n") + "\n";
    const size = encoder.encode(text).length;
    if (size <= MCP_GUIDE_BYTES) return { mode, size, text };
  }
  const table = fit("table", [...intro, ...columns, ...rows.map(r => r.row)]);
  if (table) return table;

  // Group only identical displayed columns. Tool-specific arguments,
  // targets and checks still come from live discovery, never this table.
  const grouped = new Map<string, string[]>();
  for (const row of rows) {
    const block = grouped.get(row.summary) ?? [];
    block.push(code(row.name));
    grouped.set(row.summary, block);
  }
  const folded = fit("grouped", [...intro, "Tools are grouped by the columns shown. Check each exact definition.", "",
    ...columns, ...[...grouped].map(([summary, items]) => "| " + items.join(", ") + " | " + summary + " |")]);
  if (folded) return folded;
  const counts = effects.map(effect => [effect, tools.filter(t => t.effect === effect).length].join(" "));
  const summary = fit("summary", [
    "", "Summary only. This release has " + tools.length + " declarations (" + counts.join(", ") + ").",
    "This guide lists no permissions. Use " + code("admetos_search") + " with " + code("app") + " set to " + code(id) +
      ". Follow the cursor for additional results. Report partial results.",
    "Check each exact name using " + code("admetos_describe") + " before use. Verify the current effect, scopes, target, " +
      "cost, trust level and approval requirements. Stop on a mismatch. Never infer permission from these counts.",
  ]);
  if (!summary) throw invalid();
  return summary;
}

/** Prepare a local review candidate. Source instructions are trusted
 * editorial material, never model input or a field in a manifest. */
export async function prepareMcpGuide(input: unknown, options: { listing: unknown; instructions: string }) {
  try {
    // Take immutable input snapshots before asynchronous validation.
    const manifest = AppManifest.parse(input);
    const listing = structuredClone(options.listing);
    const instructions = options.instructions;
    const report = await reviewMcpProduct(manifest, { listing });
    const raw = record(listing) ? listing.tools : listing;
    if (report.ok && report.listingChecked && Array.isArray(raw)) {
      const { mode, size, text } = compileGuide(manifest, instructions);
      const bytes = await crypto.subtle.digest("SHA-256", encoder.encode(text));
      const digest = "sha256:" + Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2, "0")).join("");
      const entry = { app: report.app, registeredBinding: report.registeredBinding, listingDigest: await reviewedListingDigest(raw),
        tools: report.toolCount, mode, size, digest };
      const reviewId = await mcpDigest(["admetos.mcp-guide/v1", entry]);
      return { ok: true as const, approved: false as const, reviewId, entry, text };
    }
  } catch { /* Keep source and free text out of errors and logs. */ }
  return { ok: false as const, problems: ["Check the reviewed manifest, complete listing, guide name, workflow and size."] };
}

/** Rebuild the exact guide. A trusted reviewer supplies the expected ID
 * separately. A submitted file or its own report cannot establish trust. */
export async function verifyMcpGuide(input: unknown, options: {
  listing: unknown; instructions: string; candidate: Uint8Array; expect: string;
}) {
  const failed = { ok: false as const, problems: ["The guide or its release does not match the reviewed evidence."] };
  const { candidate, expect } = options;
  if (!(candidate instanceof Uint8Array) || !candidate.byteLength || candidate.byteLength > MCP_GUIDE_BYTES ||
      typeof expect !== "string" || !/^sha256:[0-9a-f]{64}$/.test(expect)) return failed;
  const supplied = new Uint8Array(candidate);
  const result = await prepareMcpGuide(input, options);
  if (!result.ok || result.reviewId !== expect || result.entry.size !== supplied.length) return failed;
  const { text, ...report } = result;
  if (!encoder.encode(text).every((value, i) => supplied[i] === value)) return failed;
  return { ...report, reproduced: true as const };
}
