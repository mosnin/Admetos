import { z } from "zod";
import { Slug } from "./ids.js";
import { mcpDigest } from "./mcp-digest.js";
import {
  FactName, FACT_DOMAIN_PATTERN, FACT_ENUM_PATTERN, MAX_TOOL_FACTS, Sha256Ref, ToolName, canonicalJson,
  type ToolPolicyDeclaration,
} from "./policy.js";

export const MCP_INPUT_LIMIT_COUNT = 32;
export const MCP_INPUT_LIMIT_BYTES = 16 * 1024;
export const MCP_INPUT_CHOICES = 8;
const target = { tool: ToolName, name: FactName };
const maximum = z.number().int().nonnegative();
const ordered = (a: string[]) => a.every((v, i) => !i || v > a[i - 1]!);
const choices = (pattern: RegExp, max: number) =>
  z.array(z.string().max(max).regex(pattern)).min(1).max(MCP_INPUT_CHOICES).refine(ordered);

/** Exact scalar inputs only. In particular, do not derive a domain from
 * free text, email addresses, URLs, case folding or arrays of recipients. */
export const McpToolLimit = z.discriminatedUnion("type", [
  z.strictObject({ ...target, type: z.literal("amount"), max: maximum }),
  z.strictObject({ ...target, type: z.literal("count"), max: maximum }),
  z.strictObject({ ...target, type: z.literal("enum"), allow: choices(FACT_ENUM_PATTERN, 64) }),
  z.strictObject({ ...target, type: z.literal("domain"), allow: choices(FACT_DOMAIN_PATTERN, 253) }),
]);
export type McpToolLimit = z.infer<typeof McpToolLimit>;

const key = (r: Pick<McpToolLimit, "tool" | "name">) => r.tool + "\0" + r.name;
export const compareMcpToolLimits = (a: McpToolLimit, b: McpToolLimit) => key(a) < key(b) ? -1 : key(a) === key(b) ? 0 : 1;
const rows = (n: number) => z.array(McpToolLimit).min(1).max(n).refine(a => ordered(a.map(key)));
export const McpInputLimits = z.array(z.strictObject({
  app: Slug.refine(v => v !== "admetos"), binding: Sha256Ref, rules: rows(MCP_INPUT_LIMIT_COUNT),
})).min(1).max(MCP_INPUT_LIMIT_COUNT).refine(entries =>
  ordered(entries.map(a => a.app)) && entries.reduce((n, a) => n + a.rules.length, 0) <= MCP_INPUT_LIMIT_COUNT &&
  new TextEncoder().encode(JSON.stringify(entries)).length <= MCP_INPUT_LIMIT_BYTES);
export type McpInputLimits = z.infer<typeof McpInputLimits>;
export function mcpInputRuleCount(limits?: McpInputLimits) {
  return limits?.reduce((count, app) => count + app.rules.length, 0) ?? 0;
}

/** A private directory entry can combine many separately bounded levels. */
export const McpEffectiveInputs = rows(2048);
export type McpEffectiveInputs = z.infer<typeof McpEffectiveInputs>;

const safeField = (v: string) => typeof v === "string" && /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(v) &&
  v !== "idempotencyKey" && v !== "prototype" && v !== "constructor";
const argument = z.string().refine(safeField);
export function mcpLimitFact(tool: ToolPolicyDeclaration, name: string) {
  if (tool.credential || tool.effect === "read" || !tool.access?.principals.length || !tool.access.scopes.length) return;
  const all = tool.facts ?? [], f = all.find(x => x.name === name);
  if (!f || !safeField(f.argument) || all.some(x => x !== f && (x.name === name || x.argument === f.argument))) return;
  return f.type === "count" || f.type === "amount" || f.type === "enum" || f.type === "domain" ? f : undefined;
}

export function mcpLimitFits(tool: ToolPolicyDeclaration, rule: McpToolLimit) {
  const fact = mcpLimitFact(tool, rule.name);
  return rule.tool === tool.name && fact?.type === rule.type &&
    (rule.type !== "enum" || rule.allow.every(value => fact.values?.includes(value)));
}

export function validMcpInputLimits(tools: readonly ToolPolicyDeclaration[], rules: readonly McpToolLimit[]) {
  const byName = new Map(tools.map(t => [t.name, t]));
  return byName.size === tools.length && rules.every(r => {
    const tool = byName.get(r.tool);
    return !!tool && mcpLimitFits(tool, r);
  });
}

/** Conservative even during a pause. Renewing a binding is a new grant. */
export function relaxesMcpInputLimits(before?: McpInputLimits, after?: McpInputLimits) {
  if (!before?.length) return false;
  if (!after?.length) return true;
  const apps = new Map(after.map(row => [row.app, row]));
  return before.some(prior => {
    const next = apps.get(prior.app);
    if (!next || prior.binding !== next.binding) return true;
    const limits = new Map(next.rules.map(r => [key(r), r]));
    return prior.rules.some(a => {
      const b = limits.get(key(a));
      if (a.type !== b?.type) return true;
      return "max" in a ? !("max" in b) || b.max > a.max : !("allow" in b) || b.allow.some(v => !a.allow.includes(v));
    });
  });
}

interface Merged {
  binding: string;
  blocked: Set<string>;
  rules: Map<string, McpToolLimit>;
  sources: McpToolLimit[];
}

/** Compiled once per authority snapshot. A disagreement on one binding
 * makes the entire product unavailable. A disjoint choice set only removes
 * its tool. Nothing here adds a tool, a scope or an installation. */
export function mcpInputLimitIndex(levels: readonly { inputLimits?: McpInputLimits }[]) {
  const apps = new Map<string, Merged>();
  for (const { inputLimits } of levels) for (const row of inputLimits ?? []) {
    let joint = apps.get(row.app);
    if (!joint) {
      joint = { binding: row.binding, blocked: new Set(), rules: new Map(), sources: [] };
      apps.set(row.app, joint);
    }
    if (joint.binding !== row.binding) joint.binding = "";
    for (const b of row.rules) {
      joint.sources.push(b);
      const id = key(b), a = joint.rules.get(id);
      if (!a) joint.rules.set(id, b);
      else if (a.type !== b.type) joint.binding = "";
      else if ("max" in b && "max" in a) joint.rules.set(id, { ...a, max: Math.min(a.max, b.max) });
      else if ("allow" in a && "allow" in b) {
        const allow = a.allow.filter(v => b.allow.includes(v));
        if (!allow.length) joint.blocked.add(a.tool);
        joint.rules.set(id, { ...a, allow });
      }
    }
  }
  return apps;
}

export function mcpVisibleInputLimits(joint: Merged, tools: readonly ToolPolicyDeclaration[]) {
  const visible = new Set(tools.map(t => t.name));
  const limits = [...joint.rules.values()].filter(r => visible.has(r.tool) && !joint.blocked.has(r.tool));
  return limits.length ? limits.sort(compareMcpToolLimits) : undefined;
}

export function mcpInputsFor(rules: readonly McpToolLimit[] | undefined, name: string) {
  return rules?.filter(r => r.tool === name) ?? [];
}

function scalar(args: unknown, field: string) {
  if (!args || typeof args !== "object" || Array.isArray(args)) return;
  const property = Object.getOwnPropertyDescriptor(args, field);
  const value = property?.enumerable && "value" in property ? property.value : undefined;
  return typeof value === "string" || typeof value === "number" ? value : undefined;
}

/** Private gateway-to-issuer ordinals for choices and exact integers for
 * ceilings. Never include alternatives, domains or other call arguments. */
export const McpInputSelection = z.array(maximum).min(1).max(MAX_TOOL_FACTS);
export type McpInputSelection = z.infer<typeof McpInputSelection>;
export function mcpInputSelection(tool: ToolPolicyDeclaration, rules: readonly McpToolLimit[], args: unknown) {
  const selected: number[] = [];
  for (const r of rules) {
    if (!mcpLimitFits(tool, r)) return;
    const f = tool.facts!.find(x => x.name === r.name)!;
    const value = scalar(args, f.argument);
    if ("max" in r) {
      if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > r.max) return;
      selected.push(value);
    } else {
      const i = typeof value === "string" ? r.allow.indexOf(value) : -1;
      if (i < 0) return;
      selected.push(i);
    }
  }
  return selected;
}

/** A product gets field names and a single digest. Both the identity
 * of the signed request and the order of the projection are bound. */
export const McpInputGuard = z.strictObject({
  fields: z.array(argument).min(1).max(MAX_TOOL_FACTS).refine(a => new Set(a).size === a.length),
  digest: Sha256Ref,
});
export type McpInputGuard = z.infer<typeof McpInputGuard>;
function bind(request: string, fields: string[], values: (number | string)[]) {
  return mcpDigest(["admetos.mcp-change-inputs/v1", request, fields, values]);
}
export async function mcpInputGuard(tool: ToolPolicyDeclaration, rules: readonly McpToolLimit[], request: string, selected: McpInputSelection) {
  if (!rules.length || rules.length !== selected.length || !McpInputSelection.safeParse(selected).success) return;
  const fields: string[] = [], values: (number | string)[] = [];
  for (const [i, r] of rules.entries()) {
    if (!mcpLimitFits(tool, r)) return;
    const f = tool.facts!.find(x => x.name === r.name)!;
    const n = selected[i]!;
    const value = "max" in r ? n <= r.max ? n : undefined : r.allow[n];
    if (value === undefined) return;
    fields.push(f.argument);
    values.push(value);
  }
  if (new Set(fields).size !== fields.length) return;
  return { fields, digest: await bind(request, fields, values) };
}

/** Called at the product with the signed permit and actual input object. */
export async function matchesMcpInputGuard(condition: McpInputGuard, request: string, args: unknown) {
  const values: (string | number)[] = [];
  for (const field of condition.fields) {
    const value = scalar(args, field);
    if (value === undefined) return false;
    values.push(value);
  }
  return condition.digest === await bind(request, condition.fields, values);
}

/** Reconstruct the exact attested values from the issuer's own live rules. */
export async function matchesMcpInputSelection(
  tool: ToolPolicyDeclaration, rules: readonly McpToolLimit[], request: string, condition?: McpInputGuard, selected?: McpInputSelection,
) {
  if (!rules.length) return condition === undefined && selected === undefined;
  if (!condition || !selected) return false;
  const guard = await mcpInputGuard(tool, rules, request, selected);
  return !!guard && canonicalJson(condition) === canonicalJson(guard);
}

/** Safe to display. Reveal which arguments require explicit values,
 * never the saved ceilings, allowed destinations or number of choices. */
export const McpInputFields = z.array(z.strictObject({
  argument, type: z.enum(["amount", "count", "enum", "domain"]),
})).min(1).max(MAX_TOOL_FACTS).refine(a => new Set(a.map(f => f.argument)).size === a.length);
export type McpInputFields = z.infer<typeof McpInputFields>;

export function mcpInputFields(rules?: readonly McpToolLimit[], tool?: ToolPolicyDeclaration): McpInputFields | undefined {
  if (!rules || !tool) return;
  const matched = mcpInputsFor(rules, tool.name);
  if (matched.length) return fieldHints(matched, tool);
}

/** A single bounded, request-local pass for a whole product listing.
 * Do not cache a previous subject’s rules on a shared tool definition. */
export function mcpInputFieldLookup(rules?: readonly McpToolLimit[]) {
  if (!rules?.length) return;
  if (rules.length === 1) {
    const row = rules[0]!;
    return (tool?: ToolPolicyDeclaration) => tool && row.tool === tool.name ? [fieldHint(row, tool)] : undefined;
  }
  // One tool's worth or less. Avoid a map, empty batches and a new
  // array for every tool with no matching rules.
  if (rules.length <= MAX_TOOL_FACTS) return (tool?: ToolPolicyDeclaration) => {
    if (!tool) return;
    let fields: McpInputFields | undefined;
    for (const r of rules) {
      if (r.tool === tool.name) (fields ??= []).push(fieldHint(r, tool));
    }
    return fields;
  };
  const index = new Map<string, McpToolLimit[]>();
  for (const row of rules) {
    const batch = index.get(row.tool);
    if (batch) batch.push(row);
    else index.set(row.tool, [row]);
  }
  return (tool?: ToolPolicyDeclaration) => {
    const matched = tool && index.get(tool.name);
    if (tool && matched) return fieldHints(matched, tool);
  };
}

function fieldHints(matched: McpToolLimit[], tool: ToolPolicyDeclaration): McpInputFields {
  return matched.map(r => fieldHint(r, tool));
}

function fieldHint(r: McpToolLimit, tool: ToolPolicyDeclaration): McpInputFields[number] {
  const f = mcpLimitFact(tool, r.name);
  if (!f || f.type !== r.type) throw TypeError("Unresolved change input");
  return { argument: f.argument, type: r.type };
}

/** A private host can check presence and shape before disclosure. The
 * gateway and issuer must independently check actual permission. */
export function hasMcpInputFields(fields: McpInputFields, args: unknown) {
  return fields.every(f => {
    const value = scalar(args, f.argument);
    if (f.type === "enum" || f.type === "domain") {
      return typeof value === "string" && (f.type === "domain" ? FACT_DOMAIN_PATTERN : FACT_ENUM_PATTERN).test(value);
    }
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  });
}
