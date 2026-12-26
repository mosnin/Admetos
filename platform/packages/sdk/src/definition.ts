import { z } from "zod";
import {
  AppManifest, CLIENT_TOOL_NAME, MCP_TOOL_SCOPES_META, PERSON_SCOPES, Scope,
  ToolPolicyDeclaration, canonicalJson, declaredArguments, federatedToolName, isIrreversibleEffect,
} from "@admetos/contracts";
import { checkManifest } from "./manifest.js";
import { encodeJson, isObject } from "./transport.js";

/** The schema and the policy are portable. Keep handlers and credentials in the server entry point. */
export interface ToolDefinition {
  description: string;
  input: z.ZodObject;
  output: z.ZodObject;
  scopes: readonly Scope[];
  /** A second, per-tool opt-in in addition to manifest.auth.agents. */
  agents?: boolean;
  policy: Omit<z.input<typeof ToolPolicyDeclaration>, "name">;
  /** A normal argument can supply the key for MCP clients without custom metadata. */
  keyArgument?: string;
  /** Only declare this on an implementation that checks it atomically. */
  acceptsIfMatch?: boolean;
}
export type ToolDefinitions = Record<string, ToolDefinition>;
export type InputOf<T extends ToolDefinition> = z.input<T["input"]>;
export type OutputOf<T extends ToolDefinition> = z.output<T["output"]>;

export interface ListedTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema: Record<string, unknown>;
  readonly annotations: { readOnlyHint: boolean; destructiveHint: boolean; openWorldHint: boolean };
  readonly _meta: { [MCP_TOOL_SCOPES_META]: readonly Scope[] };
}

export interface Application<T extends ToolDefinitions = ToolDefinitions> {
  readonly manifest: AppManifest & { mcp: NonNullable<AppManifest["mcp"]> };
  readonly tools: T;
  /** Unfiltered local catalog for CI. On the wire each call sees just its own scopes. */
  readonly catalog: readonly ListedTool[];
}

export type ManifestInput = Omit<z.input<typeof AppManifest>, "mcp"> & { mcp: { url: string } };

export function freezeJson<T>(value: T): T {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeJson(child);
    Object.freeze(value);
  }
  return value;
}

function objectSchema(schema: z.ZodObject, io: "input" | "output"): Record<string, unknown> {
  const result = z.toJSONSchema(schema, { io });
  if (result.type !== "object" || !isObject(result.properties) ||
      ["oneOf", "anyOf", "allOf", "not", "enum"].some((key) => key in result)) {
    throw new TypeError("Tools require object schemas");
  }
  return { ...result, additionalProperties: false };
}

function validateTool(app: AppManifest, d: ToolPolicyDeclaration, spec: ToolDefinition): ListedTool {
  const { name, effect } = d;
  const problem = (detail: string): never => { throw new TypeError(`${name}: ${detail}`); };
  if (!CLIENT_TOOL_NAME.test(federatedToolName(app.id, name))) problem("invalid federated tool name");
  if (!spec.description?.trim() || spec.description.length > 2048) problem("expected a short description");
  if (spec.agents !== undefined && typeof spec.agents !== "boolean") problem("agents must be a boolean");
  if (!Array.isArray(spec.scopes) || !spec.scopes.length || new Set(spec.scopes).size !== spec.scopes.length) {
    problem("name each required scope once");
  }
  for (const scope of spec.scopes) {
    if (!app.auth.scopes.includes(scope) || (PERSON_SCOPES as readonly string[]).includes(scope)) {
      problem("scope unavailable to an installation: " + scope);
    }
    if (spec.agents && !app.auth.agents?.scopes.includes(scope)) problem("scope unavailable to an agent: " + scope);
  }
  if (isIrreversibleEffect(effect) && d.irreversible === false) problem("this effect is always irreversible");
  const inputSchema = objectSchema(spec.input, "input");
  const props = inputSchema.properties as Record<string, unknown>;
  for (const { argument, field } of declaredArguments(d)) {
    if (!Object.hasOwn(props, argument)) problem(field + " names a missing argument");
    const p = props[argument];
    if (field.startsWith("cardinality.") && (!isObject(p) || !["array", "integer"].includes(String(p.type)))) {
      problem(field + " requires an array or integer");
    }
  }
  if (spec.keyArgument !== undefined) {
    const key = props[spec.keyArgument];
    if (effect === "read" || !Object.hasOwn(props, spec.keyArgument) || !isObject(key) || key.type !== "string" ||
        !Array.isArray(inputSchema.required) || !inputSchema.required.includes(spec.keyArgument)) {
      problem("keyArgument must name a required string argument on a change");
    }
  }
  return {
    name, description: spec.description, inputSchema, outputSchema: objectSchema(spec.output, "output"),
    annotations: {
      readOnlyHint: effect === "read",
      destructiveHint: isIrreversibleEffect(effect) || d.irreversible === true,
      openWorldHint: effect === "external",
    },
    _meta: { [MCP_TOOL_SCOPES_META]: [...spec.scopes] },
  };
}

/** Build the v1 manifest and MCP catalog from one declaration. Fails at startup on drift. */
export function defineApp<const T extends ToolDefinitions>(app: { manifest: ManifestInput; tools: T }): Application<T> {
  if (app.manifest.mcp && "tools" in app.manifest.mcp) throw new TypeError("Declare tools in tools only");
  const names = Object.keys(app.tools).sort();
  if (!names.length || names.length > 500) throw new TypeError("Expected 1 to 500 tools");
  const declarations = names.map((name) => {
    const policy = app.tools[name]!.policy;
    const parsed = ToolPolicyDeclaration.strict().parse({ ...policy, name });
    if (canonicalJson({ ...policy, name }) !== canonicalJson(parsed)) {
      throw new TypeError(name + ": policy contains unrecognized or transformed fields");
    }
    return parsed;
  });
  const checked = checkManifest({ ...app.manifest, mcp: { url: app.manifest.mcp?.url, tools: declarations } });
  if (!checked.ok) throw new TypeError(checked.problems.join("\n"));
  const manifest = checked.manifest as Application<T>["manifest"];
  const url = new URL(manifest.mcp.url);
  if (url.username || url.password || url.hash || url.search) throw new TypeError("Expected a clean MCP URL");
  const catalog = declarations.map((d) => validateTool(manifest, d, app.tools[d.name]!));
  const tools = Object.fromEntries(declarations.map(({ name, ...policy }) => {
    const spec = app.tools[name]!;
    return [name, Object.freeze({ ...spec, policy: freezeJson(policy), scopes: Object.freeze([...spec.scopes]) })];
  }));
  for (const d of declarations) {
    for (const link of [d.compensation, d.observe]) {
      if (!link || typeof link !== "object") continue;
      for (const parameter of Object.keys(link.arguments)) {
        if (!Object.hasOwn(app.tools[link.tool]!.input.shape, parameter)) {
          throw new TypeError(`${d.name}: ${link.tool} has no argument ${parameter}`);
        }
      }
    }
    if (d.observe?.precondition === "etag" && typeof d.compensation === "object" &&
        !app.tools[d.compensation.tool]!.acceptsIfMatch) {
      throw new TypeError(d.name + ": the inverse must honor If-Match");
    }
  }
  return Object.freeze({ manifest: freezeJson(manifest), tools: Object.freeze(tools) as T, catalog: freezeJson(catalog) });
}

/** A policy sees the wire arguments. Never strip, coerce or default a field behind its back. */
export function validateShape(schema: z.ZodObject, raw: unknown): Record<string, unknown> | undefined {
  if (!isObject(raw) || Object.keys(raw).some((key) => !Object.hasOwn(schema.shape, key))) return;
  const wire = JSON.parse(encodeJson(raw, 1024 * 1024)) as Record<string, unknown>;
  const before = canonicalJson(wire);
  const result = schema.safeParse(wire);
  if (!result.success || before !== canonicalJson(result.data)) return;
  encodeJson(result.data, 1024 * 1024);
  return result.data;
}
