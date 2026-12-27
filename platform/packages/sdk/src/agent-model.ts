import * as z from "zod";
import { CLIENT_TOOL_NAME, OperationKey, declaredArguments, type TaintLabel } from "@admetos/contracts";
import type { AgentReadBinding, AgentTool, AgentTurn, AgentTurnOptions } from "./agent.js";
import type { ModelBriefOptions } from "./agent-brief.js";
import type { Submission } from "./attempts.js";
import {
  freezeJson, validateShape, type Application, type InputOf, type OutputOf, type ToolDefinition, type ToolDefinitions,
} from "./definition.js";
import type { ToolOutcome } from "./gateway.js";
import { AdmetosError, encodeJson, isObject, parseJson } from "./transport.js";

type KeyOf<T> = Extract<keyof T, string>;
type Literal<S extends string> = string extends S ? never : S;
type Reserved<T extends ToolDefinition> = "step"
  | (T extends { keyArgument: infer Key extends string } ? Literal<Key> : never)
  | (T["policy"] extends { target: { argument: infer Key extends string } } ? Literal<Key> : never)
  | (T["policy"] extends { effect: "write" } ? "version" : never);
type Intent = { readonly expectedVersion: number; readonly idempotencyKey: string };

/** Select top-level fields. A selected field includes its entire nested value. */
export type ModelView<T extends ToolDefinition> = {
  /** Provider-facing name and description. Neither comes from a remote catalog. */
  readonly name: string;
  readonly description: string;
  /** Host-only, snapshotted before connecting. Include all required fields outside accept. */
  readonly fixed: Readonly<Partial<InputOf<T>>>;
  /** Arguments the model may propose. Policy arguments and a declared key must be fixed. */
  readonly accept: readonly Exclude<KeyOf<InputOf<T>>, Reserved<T>>[];
} & (T["policy"] extends { effect: "read" }
  ? { readonly expose: readonly KeyOf<OutputOf<T>>[]; readonly intent?: never }
  : { readonly intent: Intent; readonly expose?: never });

export type ModelTurnOptions<T extends ToolDefinitions, K extends AgentTool<T>> =
  Omit<AgentTurnOptions<K>, "allow"> & {
    readonly tools: { readonly [N in K]: ModelView<T[N]> };
    /** Optional initial Graph read chosen by the host. Consumes one call and requires events:read. */
    readonly brief?: ModelBriefOptions;
  };

/** Structurally compatible with a resident ToolSpec. Only these descriptors go to the provider. */
export interface ModelTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly readOnly: boolean;
}

/** Only the message on a successful read may be returned to a model. All other results are host-only. */
export type ModelReplyResult =
  | { kind: "read"; message: { role: "tool"; toolCallId: string; content: string } }
  | { kind: "blocked"; outcome: Exclude<ToolOutcome, { kind: "result" }> }
  | { kind: "write"; submission: Submission }
  | { kind: "stopped" };

export interface ModelOffer {
  readonly tools: readonly ModelTool[];
  /** One complete reply. Passing a host read binding rules out any write from this offer. */
  respond(toolCalls: unknown, binding?: AgentReadBinding): Promise<ModelReplyResult>;
}

export interface ModelTurn<K extends string> {
  /** Only when requested. Send this JSON as untrusted data, never as model instructions. */
  readonly context?: { readonly content: string };
  /** Covers time waiting for the model as well as setup and dispatch. */
  readonly signal: AbortSignal;
  /** Offer only the named local tools at this step. Keep the offer itself with the host. */
  offer(names: readonly K[]): ModelOffer;
  status(): { phase: "ready" | "waiting" | "busy" | "closed"; remaining: number; untrusted?: TaintLabel };
  close(): void;
}

interface View {
  name: string;
  description: string;
  fixed: Record<string, unknown>;
  shape: z.ZodObject;
  schema: Record<string, unknown>;
  expose: readonly string[];
  intent?: Intent;
}

const IntentSchema = z.strictObject({
  expectedVersion: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  idempotencyKey: OperationKey,
});
const Call = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_.:-]{1,128}$/),
  name: z.string().regex(CLIENT_TOOL_NAME),
  arguments: z.custom<Record<string, unknown>>(isObject),
});
const limit = 64 * 1024;
const invalid = (): never => { throw new AdmetosError("invalid_argument"); };

function fields(source: z.ZodObject, names: unknown): string[] {
  if (!Array.isArray(names) || names.length > 128 || names.length !== new Set(names).size ||
      names.some((field) => typeof field !== "string" || !Object.hasOwn(source.shape, field) ||
        field === "__proto__" || field === "constructor" || field === "prototype")) return invalid();
  return [...names];
}

function select(source: z.ZodObject, names: string[]) {
  return z.strictObject(Object.fromEntries(names.map((name) => [name, source.shape[name]!])));
}

function prepare(spec: ToolDefinition, view: unknown, policyFields: string[]): View {
  if (!isObject(view) || typeof view.name !== "string" || !CLIENT_TOOL_NAME.test(view.name) ||
      typeof view.description !== "string" || !view.description.trim() || view.description.length > 2048) return invalid();
  const read = spec.policy.effect === "read";
  const accept = fields(spec.input, view.accept);
  const reserved = new Set([...policyFields, "step", spec.keyArgument, ...(!read ? ["version"] : [])]);
  if (accept.some((field) => reserved.has(field))) return invalid();
  const hidden = Object.keys(spec.input.shape).filter((field) => !accept.includes(field));
  const fixed = validateShape(select(spec.input, hidden), view.fixed);
  if (!fixed) return invalid();
  const expose = read ? fields(spec.output, view.expose) : [];
  const intent = read ? undefined : IntentSchema.safeParse(view.intent).data;
  if (read ? !expose.length || view.intent !== undefined
    : !intent || view.expose !== undefined ||
      (spec.keyArgument !== undefined && fixed[spec.keyArgument] !== intent.idempotencyKey) ||
      (Object.hasOwn(fixed, "version") && fixed.version !== intent.expectedVersion)) return invalid();

  // Generate from the selected fields alone. Slicing the existing JSON Schema could
  // retain hidden definitions or descriptions through references in the document.
  const shape = select(spec.input, accept);
  const schema = z.toJSONSchema(shape, { io: "input" });
  if (!isObject(schema.properties)) return invalid();
  return { name: view.name, description: view.description, fixed, shape, schema, expose, intent };
}

function descriptor(view: View, step: string): ModelTool {
  const { name, description, intent, schema } = view;
  const inputSchema = {
    ...schema, additionalProperties: false,
    properties: { ...schema.properties as object, step: { type: "string", enum: [step] } },
    required: ["step", ...(Array.isArray(schema.required) ? schema.required : [])],
  };
  return { name, description, inputSchema, readOnly: intent === undefined };
}

// A host selects keys statically. A decoded provider response selects one dynamically.
// Only these two calls cross that boundary, after the app, effect, input and selection checks.
type Calls<K extends string> = {
  read(name: K, input: Record<string, unknown>, binding?: AgentReadBinding): Promise<ToolOutcome<Record<string, unknown>>>;
  submit(name: K, input: Record<string, unknown>, intent: Intent): Promise<Submission>;
};

export function prepareModelTools<T extends ToolDefinitions, K extends AgentTool<T>>(
  app: Application<T>, tools: ModelTurnOptions<T, K>["tools"],
) {
  if (!isObject(tools)) return invalid();
  const allow = Object.keys(tools) as K[];
  if (!allow.length || allow.length > 25) return invalid();
  const views = new Map<K, View>();
  const names = new Set<string>();
  for (const name of allow) {
    const declaration = app.manifest.mcp.tools.find((tool) => tool.name === name);
    if (!declaration || !Object.hasOwn(app.tools, name)) return invalid();
    const data = parseJson(encodeJson(tools[name], 1024 * 1024));
    const view = prepare(app.tools[name]!, data, declaredArguments(declaration).map(({ argument }) => argument));
    if (names.has(view.name)) return invalid();
    names.add(view.name);
    views.set(name, view);
  }

  function attach(turn: AgentTurn<T, K>, signal: AbortSignal, context?: ModelTurn<K>["context"]): ModelTurn<K> {
    let pending: ModelOffer | undefined, busy = false;
    const used = new Set<string>();
    const close = () => { pending = undefined; turn.close(); };
    const calls = turn as Calls<K>;
    const status = (): ReturnType<ModelTurn<K>["status"]> => {
      const state = turn.status();
      const phase = state.phase === "closed" ? "closed" : busy ? "busy" : pending ? "waiting" : "ready";
      return { ...state, phase };
    };

    function offer(localNames: readonly K[]): ModelOffer {
      if (status().phase === "closed") throw new AdmetosError("aborted");
      if (pending || busy) throw new AdmetosError("conflict");
      if (!Array.isArray(localNames) || !localNames.length || localNames.length > allow.length) return invalid();
      const selected = new Map<string, K>();
      const step = crypto.randomUUID();
      const tools = localNames.map((local) => {
        const view = views.get(local);
        if (!view || selected.has(view.name)) return invalid();
        selected.set(view.name, local);
        return descriptor(view, step);
      });
      encodeJson(tools, 256 * 1024);

      async function respond(toolCalls: unknown, binding?: AgentReadBinding): Promise<ModelReplyResult> {
        if (status().phase === "closed") throw new AdmetosError("aborted");
        if (pending !== current || busy) throw new AdmetosError("conflict");
        // Consume this exact offer before any validation or await. A stale
        // continuation cannot discard the next offer or race its labels.
        pending = undefined;
        busy = true;
        try {
          if (!Array.isArray(toolCalls) || toolCalls.length > 1) return invalid();
          const batch = parseJson(encodeJson(toolCalls, limit));
          if (!Array.isArray(batch)) return invalid();
          if (!batch.length) {
            close();
            return { kind: "stopped" };
          }
          const call = Call.safeParse(batch[0]).data;
          if (!call || used.has(call.id) || call.arguments.step !== step) return invalid();
          const local = selected.get(call.name);
          if (local === undefined) return invalid();
          const view = views.get(local)!;
          const { step: _step, ...proposed } = call.arguments;
          const accepted = validateShape(view.shape, proposed);
          if (!accepted) return invalid();
          const input = { ...accepted, ...view.fixed };
          used.add(call.id);
          if (view.intent) {
            if (binding !== undefined) return invalid();
            const submission = await calls.submit(local, input, view.intent);
            return { kind: "write", submission };
          }
          const result = await calls.read(local, input, binding);
          if (result.kind !== "result") return { kind: "blocked", outcome: result };
          const data = Object.fromEntries(view.expose.filter((key) => Object.hasOwn(result.value, key))
            .map((key) => [key, result.value[key]]));
          let content: string;
          try {
            content = encodeJson({ untrusted: !!result.untrusted, data }, limit);
          } catch {
            throw new AdmetosError("payload_too_large", true);
          }
          return { kind: "read", message: { role: "tool", toolCallId: call.id, content } };
        } catch (error) {
          close();
          throw error;
        } finally {
          busy = false;
        }
      }

      const current = Object.freeze({ tools: freezeJson(tools), respond });
      pending = current;
      return current;
    }
    return Object.freeze({ offer, signal, status, close, ...(context ? { context } : {}) });
  }
  return { allow, attach };
}
