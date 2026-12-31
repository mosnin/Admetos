import * as z from "zod";
import { AppManifest, manifestProblems } from "./manifest.js";
import { CLIENT_TOOL_NAME, federatedToolName } from "./mcp.js";
import { ToolName, declaredArguments, isIrreversibleEffect } from "./policy.js";
import { PERSON_SCOPES, Scope } from "./scopes.js";

// These are embedded JSON Schemas, not authority to load external schema URLs.
// A comparator can keep keywords it does not know and report an unresolved change.
const RecordSchema = z.looseObject({
  type: z.literal("object"),
  properties: z.record(z.string(), z.union([z.boolean(), z.record(z.string(), z.unknown())])),
  required: z.array(z.string()).optional(),
  additionalProperties: z.literal(false),
});

const LocalTool = z.strictObject({
  name: ToolName,
  description: z.string().min(1).max(2048),
  inputSchema: RecordSchema,
  outputSchema: RecordSchema,
  scopes: z.array(Scope).min(1),
  agents: z.boolean(),
  acceptsIfMatch: z.boolean(),
  keyArgument: z.string().optional(),
});

/**
 * Private build artifact for comparing the declared parts of two applications.
 * It contains the unfiltered catalog, including capabilities a given caller may
 * never see. Never serve it as discovery or accept it as an installation pin.
 */
export const AppContract = z.strictObject({
  contractVersion: z.literal(1),
  manifest: AppManifest.extend({ mcp: AppManifest.shape.mcp.unwrap() }),
  tools: z.array(LocalTool).min(1).max(500),
}).superRefine(({ manifest, tools }, ctx) => {
  const issue = (message: string) => ctx.addIssue({ code: "custom", message });
  // Semantic checks assume structurally valid URL templates and declarations.
  if (ctx.issues.length) return;
  if (manifestProblems(manifest).length) issue("Invalid manifest semantics");
  const url = new URL(manifest.mcp.url);
  if (url.username || url.password || url.hash || url.search) issue("Expected a clean MCP URL");
  const declared = manifest.mcp.tools;
  const byName = new Map(tools.map((t) => [t.name, t]));
  if (tools.length !== declared.length || byName.size !== tools.length) issue("Expected one entry per tool");
  for (const [i, tool] of tools.entries()) {
    const policy = declared[i];
    if (!policy || policy.name !== tool.name || (i > 0 && tools[i - 1]!.name >= tool.name)) {
      issue("Tool definitions and declarations must correspond in name order");
      continue;
    }
    if (!tool.description.trim() || !CLIENT_TOOL_NAME.test(federatedToolName(manifest.id, tool.name)) ||
        (isIrreversibleEffect(policy.effect) && policy.irreversible === false)) issue("Invalid tool definition");
    for (const shape of [tool.inputSchema, tool.outputSchema]) {
      const required = shape.required ?? [];
      if (new Set(required).size !== required.length || required.some((k) => !Object.hasOwn(shape.properties, k))) {
        issue("Required fields must occur once in the closed schema");
      }
      if (["oneOf", "anyOf", "allOf", "not", "enum"].some((k) => Object.hasOwn(shape, k))) issue("Expected a record schema");
    }
    if (new Set(tool.scopes).size !== tool.scopes.length || tool.scopes.some((scope) =>
      (PERSON_SCOPES as readonly string[]).includes(scope) || !manifest.auth.scopes.includes(scope) ||
      (tool.agents && !manifest.auth.agents?.scopes.includes(scope)))) issue("Invalid scope binding");
    const { properties, required } = tool.inputSchema;
    const typeOf = (key: string) => {
      const p = properties[key];
      return p && typeof p === "object" && "type" in p ? p.type : undefined;
    };
    const key = tool.keyArgument;
    if (key !== undefined && (policy.effect === "read" || !required?.includes(key) || typeOf(key) !== "string")) {
      issue("A change key must name a required string");
    }
    for (const { argument, field } of declaredArguments(policy)) {
      if (!Object.hasOwn(properties, argument) || (field.startsWith("cardinality.") &&
          typeOf(argument) !== "array" && typeOf(argument) !== "integer")) issue("Missing policy argument");
    }
    for (const link of [policy.compensation, policy.observe]) {
      if (!link || typeof link !== "object") continue;
      const target = byName.get(link.tool);
      if (!target || Object.keys(link.arguments).some((k) => !Object.hasOwn(target.inputSchema.properties, k))) {
        issue("Inconsistent cross-tool argument");
      }
    }
    if (policy.observe?.precondition === "etag" && typeof policy.compensation === "object" &&
        !byName.get(policy.compensation.tool)?.acceptsIfMatch) issue("The inverse must check If-Match");
  }
});
export type AppContract = z.infer<typeof AppContract>;
