import {
  buildCompensatingCall,
  MCP_TOOL_SCOPES_META,
  mcpScopesMatch,
  canonicalJson,
  changedFields,
  declaredArguments,
  isIrreversibleEffect,
  observedValue,
  writtenFields,
  type AppManifest,
  type ToolCallTemplate,
  type ToolPolicyDeclaration,
} from "@admetos/contracts";
import type { Check } from "./check.js";
import type { AppUnderTest } from "./index.js";

/**
 * The policy plane (ADR 0025): what the gateway knows about a tool comes only
 * from the manifest, so every tool the app's MCP endpoint lists must be
 * declared there, and the declarations must not say less than the tools do.
 */

interface ListedTool {
  name: string;
  _meta?: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean };
  inputSchema?: { properties?: Record<string, { type?: string | string[] } | boolean> };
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

/** Declarations that read the call's arguments: what `policy.declarations-match-tools` holds against the listed input schemas. */
const readsArguments = (m: AppManifest) => (m.mcp?.tools ?? []).filter((d) => declaredArguments(d).length > 0 || typeof d.compensation === "object" || d.observe !== undefined);

/**
 * Words in a tool's name that say it acts on a deployed runtime: a deploy, a
 * rollback, a migration, infrastructure, an environment by name. Narrow on
 * purpose: `release` (a claim, a hold) and `provision` (an agent, a key) mean
 * other things in products that pass, so they are not on it.
 */
export const RUNTIME_WORDS = [
  "deploy", "deploys", "deployment", "deployments", "redeploy",
  "rollback", "rollbacks",
  "migrate", "migration", "migrations",
  "infra", "infrastructure", "cluster", "clusters",
  "production", "prod", "staging",
] as const;
/** The tool names that suggest a deployed runtime, read word by word (split on `_`, `.`, `-` and case). */
export function touchesRuntime(name: string): boolean {
  const words = name.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase().split(/[_.\-]+/);
  return words.some((w) => (RUNTIME_WORDS as readonly string[]).includes(w));
}

const typesOf = (p: { type?: string | string[] } | boolean | undefined) => (p && typeof p === "object" && p.type !== undefined ? [p.type].flat() : null);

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
      if (missing.length) return `listed but not in mcp.tools: ${missing.join(", ")}`;
      if (new Set(tools.map(t => t.name)).size !== tools.length) return "Duplicate MCP tool name";
      const mismatch = tools.filter(t => !mcpScopesMatch(declared.get(t.name)!, t._meta?.[MCP_TOOL_SCOPES_META]));
      return mismatch.length ? "Listed scopes differ from the approved contract for " + mismatch.map(t => t.name).join(", ") : null;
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
  {
    // ADR 0025's production rule reads the environment a tool declares. A tool whose name says it acts on a
    // deployed runtime and declares none is the rule asleep: say production, staging or development, or name
    // the argument that picks one (frontier F1, ADR 0031).
    id: "policy.environment-declared",
    needs: [],
    notFor: noMcp,
    async run(_app, _iss, _appId, m) {
      const missing = (m.mcp?.tools ?? []).filter((d) => d.effect !== "read" && d.environment === undefined && touchesRuntime(d.name)).map((d) => d.name);
      return missing.length ? `act on a deployed runtime but declare no environment: ${missing.join(", ")}` : null;
    },
  },
  {
    // A fact, a count, a target or a call template names arguments; each must be one the tool takes, and a
    // count must be read from an array or an integer. An inverse or observing call's parameters must be the
    // named tool's own.
    id: "policy.declarations-match-tools",
    needs: ["mcpTools"],
    notFor: (m) => noMcp(m) ?? (readsArguments(m).length ? null : "no declaration in mcp.tools reads an argument or names another tool"),
    required: (m) => (m.mcp && readsArguments(m).length ? "declares tools that read arguments" : null),
    async run(app, _iss, _appId, m) {
      const tools = await listedTools(app);
      if (typeof tools === "string") return tools;
      const listed = new Map(tools.map((t) => [t.name, t]));
      const problems: string[] = [];
      for (const d of readsArguments(m)) {
        const tool = listed.get(d.name);
        if (!tool) {
          problems.push(`${d.name}: reads arguments but tools/list does not list it`);
          continue;
        }
        const props = tool.inputSchema?.properties ?? {};
        for (const { field, argument } of declaredArguments(d)) {
          if (!Object.hasOwn(props, argument)) {
            problems.push(`${d.name}.${field}: ${argument} is not an argument of ${d.name}`);
            continue;
          }
          const types = typesOf(props[argument]);
          if (field.startsWith("cardinality.") && types && !types.some((t) => t === "array" || t === "integer")) problems.push(`${d.name}.${field}: ${argument} is ${types.join(" or ")}, not an array or an integer`);
        }
        // The gateway sends a fact only when the argument holds a value of its type (ADR 0031 decision 2): a fact
        // read from an argument that can never hold one is a fact that never reaches policy.
        for (const f of d.facts ?? []) {
          const types = typesOf(props[f.argument]);
          if (!types || !Object.hasOwn(props, f.argument)) continue;
          const numeric = f.type === "count" || f.type === "amount";
          const fits = numeric ? types.includes("integer") || types.includes("number") : types.includes("string") || types.includes("array");
          if (!fits) problems.push(`${d.name}.facts.${f.name}: ${f.argument} is ${types.join(" or ")}, not ${numeric ? "an integer" : "a string or an array of them"}`);
        }
        for (const [field, t] of [["compensation", d.compensation], ["observe", d.observe]] as const) {
          if (!t || typeof t !== "object") continue;
          const other = listed.get(t.tool);
          if (!other) {
            problems.push(`${d.name}.${field}: tools/list does not list ${t.tool}`);
            continue;
          }
          const theirs = other.inputSchema?.properties ?? {};
          for (const param of Object.keys(t.arguments)) if (!Object.hasOwn(theirs, param)) problems.push(`${d.name}.${field}: ${param} is not an argument of ${t.tool}`);
        }
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
  {
    // The gateway labels a caller after any tool not declared `output: "trusted"` answers it, and holds its
    // external, destructive, auth and secrets calls for a while (ADR 0040). A tool the app itself annotates
    // open-world reaches content from outside the org, so its output is never trusted.
    id: "policy.untrusted-output-declared",
    needs: ["mcpTools"],
    notFor: (m) => noMcp(m) ?? ((m.mcp?.tools ?? []).some((d) => d.output === "trusted") ? null : "no tool in mcp.tools declares output: trusted"),
    async run(app, _iss, _appId, m) {
      const tools = await listedTools(app);
      if (typeof tools === "string") return tools;
      const declared = declarations(m);
      const trusted = tools.filter((t) => t.annotations?.openWorldHint === true && declared.get(t.name)?.output === "trusted").map((t) => t.name);
      return trusted.length ? `annotated openWorldHint but declared output: trusted: ${trusted.join(", ")}; content from outside the org is untrusted (ADR 0040)` : null;
    },
  },
  {
    // A declared inverse must restore the record (ADR 0032 decision 8): call, observe, take back, observe. A record
    // that existed before the call must read as it did before, in the fields the call wrote; a record the call made
    // must be gone, or no longer as the call left it. The observing tool must show what the call wrote, or the
    // gateway's check before an undo (decision 5) compares nothing true.
    id: "policy.compensation-round-trip",
    needs: ["roundTrip"],
    notFor: (m) => noMcp(m) ?? (compensable(m).length ? null : "no tool in mcp.tools declares an inverse call"),
    async run(app, _iss, _appId, m) {
      const problems: string[] = [];
      const rt = app.roundTrip!;
      for (const d of compensable(m)) {
        const inverse = d.compensation as ToolCallTemplate;
        if (!d.observe) {
          problems.push(`${d.name}: declares an inverse but no observe, so nothing shows it restores the record`);
          continue;
        }
        const args = await rt.arguments(d.name);
        if (!args) {
          problems.push(`${d.name}: roundTrip.arguments gave no arguments`);
          continue;
        }
        const read = async (template: ToolCallTemplate, call: { arguments: Record<string, unknown>; result?: unknown }) => {
          const built = buildCompensatingCall(template, call);
          return built.ok ? resultOf(await rt.call(built.call.tool, built.call.arguments)) : undefined;
        };
        // A record that exists before the call can be read before it: its observe needs nothing from the result.
        const before = buildCompensatingCall(d.observe, { arguments: args }).ok ? await read(d.observe, { arguments: args }) : undefined;
        const made = resultOf(await rt.call(d.name, args));
        if (made.isError) {
          problems.push(`${d.name}: the call failed, so there is nothing to take back`);
          continue;
        }
        const call = { arguments: args, result: made.structuredContent };
        const after = await read(d.observe, call);
        if (!after || after.isError) {
          problems.push(`${d.name}: ${d.observe.tool} could not read the record the call wrote`);
          continue;
        }
        const written = writtenFields(d.observe, call);
        const shown = changedFields(written, after.structuredContent, (f, now) => canonicalJson(f.value) === canonicalJson(now));
        if (shown.length) problems.push(`${d.name}: ${d.observe.tool} does not show what the call wrote at ${shown.join(", ")}`);
        const back = buildCompensatingCall(inverse, call);
        if (!back.ok) {
          problems.push(`${d.name}: the inverse's ${back.unresolved} names nothing in the call`);
          continue;
        }
        const undone = resultOf(await rt.call(back.call.tool, back.call.arguments));
        if (undone.isError) {
          problems.push(`${d.name}: ${back.call.tool} failed on the record the call wrote`);
          continue;
        }
        const final = await read(d.observe, call);
        if (before && !before.isError) {
          const differs = written.filter((f) => canonicalJson(observedValue(f.at, before.structuredContent) ?? null) !== canonicalJson(observedValue(f.at, final?.structuredContent) ?? null)).map((f) => f.at);
          if (!final || final.isError) problems.push(`${d.name}: after ${back.call.tool} the record that existed before the call cannot be read`);
          else if (differs.length) problems.push(`${d.name}: ${back.call.tool} did not restore ${differs.join(", ")}`);
        } else if (final && !final.isError && changedFields(written, final.structuredContent, (f, now) => canonicalJson(f.value) === canonicalJson(now)).length === 0) {
          problems.push(`${d.name}: after ${back.call.tool} the record still reads as the call left it`);
        }
      }
      return problems.length ? problems.join("; ") : null;
    },
  },
];

/** Declarations whose inverse is a call: what the round trip proves. */
function compensable(m: AppManifest): ToolPolicyDeclaration[] {
  return (m.mcp?.tools ?? []).filter((d) => d.effect !== "read" && typeof d.compensation === "object");
}

/** A `tools/call` result as the round trip reads it. */
function resultOf(raw: unknown): { isError: boolean; structuredContent?: unknown } {
  const r = raw && typeof raw === "object" ? (raw as { isError?: unknown; structuredContent?: unknown }) : {};
  return { isError: r.isError === true, structuredContent: r.structuredContent };
}
