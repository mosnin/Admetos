import { isIrreversibleEffect, type AppManifest, type ToolPolicyDeclaration } from "@admetos/contracts";
import type { Check } from "./check.js";
import type { AppUnderTest } from "./index.js";

/**
 * The policy plane (ADR 0025): what the gateway knows about a tool comes only
 * from the manifest, so every tool the app's MCP endpoint lists must be
 * declared there, and the declarations must not say less than the tools do.
 */

interface ListedTool {
  name: string;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
}

/** The tools from an MCP `tools/list` result, or the array of them; a problem as text when it is neither. */
async function listedTools(app: AppUnderTest): Promise<ListedTool[] | string> {
  const raw = await app.mcpTools!();
  const tools = Array.isArray(raw) ? raw : (raw as { tools?: unknown } | null)?.tools;
  if (!Array.isArray(tools)) return "mcpTools must resolve to a tools/list result ({ tools: [...] }) or its tools array";
  const bad = tools.findIndex((t) => typeof (t as ListedTool | null)?.name !== "string");
  return bad === -1 ? (tools as ListedTool[]) : `mcpTools: tools[${bad}] has no name`;
}

const declarations = (m: AppManifest) => new Map((m.mcp?.tools ?? []).map((d) => [d.name, d]));
const irreversible = (d: ToolPolicyDeclaration) => isIrreversibleEffect(d.effect) || d.irreversible === true;
const noMcp = (m: AppManifest) => (m.mcp ? null : "the manifest declares no mcp");

export const POLICY_CHECKS: Check[] = [
  {
    // An undeclared tool is treated as destructive and irreversible at the gateway; a conforming app declares them all.
    id: "policy.tools-declared",
    needs: ["mcpTools"],
    notFor: noMcp,
    required: (m) => (m.mcp ? "declares mcp" : null),
    async run(app, _iss, _appId, m) {
      const tools = await listedTools(app);
      if (typeof tools === "string") return tools;
      const declared = declarations(m);
      const missing = tools.filter((t) => !declared.has(t.name)).map((t) => t.name);
      return missing.length ? `listed but not in mcp.tools: ${missing.join(", ")}` : null;
    },
  },
  {
    // Destructive and external are irreversible; a tool the app itself marks destructive is declared so,
    // and one it marks open-world (it reaches past the app: a search engine, a URL) is not declared a read.
    id: "policy.irreversible-declared",
    needs: [],
    notFor: noMcp,
    async run(app, _iss, _appId, m) {
      const problems: string[] = [];
      for (const d of m.mcp?.tools ?? []) {
        if (isIrreversibleEffect(d.effect) && d.irreversible === false) problems.push(`${d.name}: ${d.effect} is always irreversible, so irreversible: false contradicts it`);
      }
      if (app.mcpTools) {
        const tools = await listedTools(app);
        if (typeof tools === "string") return tools;
        const declared = declarations(m);
        for (const t of tools) {
          const d = declared.get(t.name);
          if (!d) continue;
          // Only an explicit true: MCP reads an absent openWorldHint as true, and most tools leave it out.
          if (t.annotations?.openWorldHint === true && d.effect === "read") problems.push(`${t.name}: annotated openWorldHint but declared read; a tool that reaches past the app is external (ADR 0025)`);
          if (t.annotations?.destructiveHint !== true || t.annotations.readOnlyHint === true) continue;
          if (!irreversible(d)) problems.push(`${t.name}: annotated destructiveHint but declared ${d.effect} and reversible; declare it destructive, or irreversible: true`);
        }
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // A tool that spends money leaves the org and touches billing: effect external, area billing.
    id: "policy.spend-declared",
    needs: ["spendingTools"],
    notFor: noMcp,
    async run(app, _iss, _appId, m) {
      const declared = declarations(m);
      const problems = app.spendingTools!.flatMap((name) => {
        const d = declared.get(name);
        if (!d) return [`${name}: spends but is not in mcp.tools`];
        const wrong: string[] = [];
        if (d.effect !== "external") wrong.push(`effect is ${d.effect}, not external`);
        if (!(d.areas ?? []).includes("billing")) wrong.push("areas lacks billing");
        return wrong.length ? [`${name}: ${wrong.join(", ")}`] : [];
      });
      return problems.length ? problems.join("; ") : null;
    },
  },
];
