import * as z from "zod";
import {
  AGENT_AUTHORITY_APP, AgentId, MCP_AUDIENCE, MandateId, OperationKey, RecordReceipt, TaintLabel,
  canonicalJson, hasScope, parseUrn, toolAction, type PolicyAction,
} from "@admetos/contracts";
import { verifyAgentToken, type AdmetosAuthOptions } from "./auth.js";
import type { Continuation, ContinueOptions, ReceiptReader } from "./continuations.js";
import { commitLog, type ReceiptTool, type Submission } from "./attempts.js";
import {
  freezeJson, validateShape, type Application, type InputOf, type ListedTool, type OutputOf, type ToolDefinition, type ToolDefinitions,
} from "./definition.js";
import { requireCatalogMatch } from "./discovery.js";
import { connectGateway, type GatewayOptions, type ToolOutcome } from "./gateway.js";
import { workspaceGraph } from "./graph.js";
import { prepareBrief, projectBrief, type BriefSource, type CheckedBrief } from "./agent-brief.js";
import { prepareModelTools, type ModelTurnOptions, type ModelTurn } from "./agent-model.js";
import { expectCommit, type ExpectedCommit } from "./receipts.js";
import type { AtomicStore } from "./storage.js";
import { AdmetosError, boundedInteger } from "./transport.js";

type Eligible<T extends ToolDefinitions, Effect extends "read" | "write"> = {
  [K in keyof T & string]: T[K] extends { agents: true; policy: { effect: Effect } }
    ? T[K]["policy"] extends { credential: true } | { irreversible: true } ? never : K
    : never
}[keyof T & string];
type Reader<T extends ToolDefinitions> = Eligible<T, "read">;
type Writer<T extends ToolDefinitions> = Eligible<T, "write"> & ReceiptTool<T>;
export type AgentTool<T extends ToolDefinitions> = Reader<T> | Writer<T>;

export interface AgentReview {
  readonly orgId: string;
  readonly agentId: string;
  readonly action: PolicyAction;
  readonly input: Readonly<Record<string, unknown>>;
  readonly untrusted?: TaintLabel;
  /** If the host requested Graph context, its exact source remains here even after later reads. */
  readonly brief?: BriefSource;
  readonly mandate?: string;
  /** Present on a proposed write. Compare with the host's intended action and new version. */
  readonly expected?: ExpectedCommit;
  /** The host's optional read key or its required record operation key. */
  readonly operation?: string;
}

/** Optional host condition on one read. Check the structured value before projecting it to a provider. */
export interface AgentReadBinding<Value = Record<string, unknown>> {
  readonly idempotencyKey: string;
  readonly accept: (request: AgentReview, value: Readonly<Value>) => boolean;
}

export interface AgentTurnOptions<K extends string>
  extends Omit<GatewayOptions, "mode" | "token">, Pick<AdmetosAuthOptions, "issuer" | "jwks"> {
  readonly orgId: string;
  readonly agentId: string;
  /** Return a gateway credential for this agent only. Reverified before every dispatch. */
  token(signal: AbortSignal): string | Promise<string>;
  /** Local tool names from a reviewed application contract. Keep this outside the model. */
  readonly allow: readonly K[];
  /** At setup compare 1–25 tool descriptors within durationMs. One page or an explicit read per tool. */
  readonly catalogCheck?: "page" | "individual";
  /** Synchronous review of the exact call by trusted host code. Only true permits a submission. */
  permit(request: AgentReview): boolean;
  /** A private, persistent log for this agent. Reuse it across process restarts. */
  readonly store: AtomicStore;
  /** Maximum attempted tool calls, 1–100. A single submission always ends the turn. */
  readonly maxCalls: number;
  /** Entire turn, including setup and time spent thinking, 1–120000 ms. */
  readonly durationMs: number;
  readonly signal?: AbortSignal;
  readonly traceparent?: string;
  readonly mandate?: string;
  /** Include any untrusted input already held by this turn, including model memory. */
  readonly untrusted?: TaintLabel;
}

export interface AgentTurn<T extends ToolDefinitions, K extends AgentTool<T>> {
  /** The reviewed local schemas. The service and gateway make the actual access decisions. */
  readonly catalog: readonly ListedTool[];
  read<N extends K & Reader<T>>(name: N, input: InputOf<T[N]>, binding?: AgentReadBinding<OutputOf<T[N]>>): Promise<ToolOutcome<OutputOf<T[N]>>>;
  /** One record submission at most. Supply the operation id independently of the proposed input. */
  submit<N extends K & Writer<T>>(name: N, input: InputOf<T[N]>, intent: {
    expectedVersion: number; idempotencyKey: string;
  }): Promise<Submission>;
  status(): { phase: "open" | "busy" | "closed"; remaining: number; untrusted?: TaintLabel };
  close(): void;
}

/**
 * A bounded agent host for a single reviewed app. Run serial reads and at most one
 * receipt-producing change. No discovery of other products, credential tools,
 * approvals, raw invocation or automatic continuation is exposed on this port.
 */
export async function openAgentTurn<T extends ToolDefinitions, const K extends AgentTool<T>>(
  app: Application<T>, options: AgentTurnOptions<K>,
): Promise<AgentTurn<T, K>> {
  return (await startTurn(app, options)).turn;
}

export type { ModelBriefOptions, BriefSource } from "./agent-brief.js";
export type { ModelTurnOptions, ModelTool, ModelOffer, ModelReplyResult, ModelTurn, ModelView } from "./agent-model.js";

/** Give a model a separate, one-use projection of a reviewed agent turn. */
export async function openModelTurn<T extends ToolDefinitions, const K extends AgentTool<T>>(
  app: Application<T>, options: ModelTurnOptions<T, K>,
): Promise<ModelTurn<K>> {
  const views = prepareModelTools(app, options.tools);
  const brief = options.brief === undefined ? undefined : prepareBrief(options.brief);
  const { turn, signal, context } = await startTurn<T, K>(app, { ...options, allow: views.allow }, brief);
  return views.attach(turn, signal, context);
}

type HostOptions<K extends string> = Omit<AgentTurnOptions<K>, "maxCalls" | "permit" | "untrusted" | "mandate">;

async function startHost<T extends ToolDefinitions, K extends AgentTool<T>>(
  app: Application<T>, options: HostOptions<K>, needsGraph: boolean, mode: "turn" | "recovery" = "turn",
) {
  const { orgId, agentId, slug, issuer, jwks, store, token, signal: parent, traceparent, catalogCheck: check } = options;
  const duration = boundedInteger(options.durationMs, 120_000);
  if (!AgentId.safeParse(agentId).success || typeof orgId !== "string" || !orgId || orgId.length > 128 ||
      typeof token !== "function" || typeof store?.transaction !== "function" ||
      !Array.isArray(options.allow) || !options.allow.length || (check !== undefined && check !== "page" && check !== "individual") ||
      (check && options.allow.length > 25)) throw new AdmetosError("invalid_argument");
  const selection = [...options.allow];
  const names = new Set<string>(selection);
  const catalog = Object.freeze(app.catalog.filter((entry) => names.has(entry.name)));
  if (catalog.length !== selection.length) throw new AdmetosError("invalid_argument");
  for (const item of catalog) {
    const tool = app.tools[item.name]!;
    const { effect, irreversible, credential, target } = tool.policy;
    // Recovery can still read an earlier receipt after deployment policy
    // changes. Its independent continuation check below must refuse a write.
    if (mode === "turn" && effect !== "read" && tool.policy.environment === "production") {
      throw new AdmetosError("forbidden");
    }
    if (tool.agents !== true || credential || irreversible || (effect !== "read" && effect !== "write") ||
        (effect === "write" && (!target || canonicalJson(item.outputSchema) !== canonicalJson(z.toJSONSchema(RecordReceipt))))) {
      throw new AdmetosError("forbidden");
    }
  }

  const started = Date.now();
  const until = started + duration;
  const stop = new AbortController();
  const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(duration), ...(parent ? [parent] : [])]);
  const ended = () => signal.aborted || Date.now() < started || Date.now() >= until;
  const close = () => stop.abort();
  const ensureLive = () => {
    if (ended()) throw new AdmetosError(Date.now() >= until ? "deadline_exceeded" : "aborted");
  };
  const client = await connectGateway({
    slug, mode: "all", mcp: options.mcp, baseUrl: options.baseUrl, timeoutMs: options.timeoutMs, fetch: options.fetch, onRequest: options.onRequest,
    async token(requestSignal, required) {
      const raw = await token(requestSignal);
      let scope: string;
      try {
        if (typeof raw !== "string" || !raw || raw.length > 16_384) throw new Error();
        const claims = await verifyAgentToken(raw, { issuer, jwks, audience: MCP_AUDIENCE });
        scope = claims.scope;
        const now = Math.floor(Date.now() / 1000);
        if (claims.org.id !== orgId || claims.org.slug !== slug || claims.agent.id !== agentId ||
            claims.app !== AGENT_AUTHORITY_APP || claims.exp <= now || claims.iat > now + 30 || claims.iat >= claims.exp) {
          throw new Error();
        }
      } catch {
        throw new AdmetosError("unauthenticated");
      }
      if ((needsGraph && !hasScope(scope, "events:read")) ||
          required?.some((s) => !hasScope(scope, s))) throw new AdmetosError("forbidden");
      ensureLive();
      return raw;
    },
  }, { signal, traceparent });
  if (check) {
    await requireCatalogMatch(client, app, selection, { mode: check, signal, traceparent });
    ensureLive();
  }
  const log = commitLog(app, { orgId, client, store, principal: { kind: "agent", id: agentId } });
  return { catalog, names, client, log, signal, ended, ensureLive, close };
}

export type AgentContinuationOptions<
  T extends ToolDefinitions, K extends Writer<T>, R extends Reader<T> & ReceiptReader<T>,
> = Omit<HostOptions<K | R>, "allow"> & Pick<ContinueOptions<T, R>, "receipt" | "permit" | "untrusted"> & {
  readonly tool: K;
  readonly input: InputOf<T[K]>;
  readonly expectedVersion: number;
  readonly idempotencyKey: string;
};

/**
 * A new trusted host decision, outside the original turn. The only allowed
 * tools are the original writer and its receipt reader. Check both against
 * the installed descriptions and verify every new gateway credential.
 */
export async function resumeAgentChange<
  T extends ToolDefinitions, K extends Writer<T>, R extends Reader<T> & ReceiptReader<T>,
>(app: Application<T>, options: AgentContinuationOptions<T, K, R>): Promise<Continuation> {
  const { tool, permit, expectedVersion, idempotencyKey, traceparent, durationMs } = options;
  const spec = Object.hasOwn(app.tools, tool) && app.tools[tool];
  const input = spec && validateShape(spec.input, options.input);
  if (!input || typeof permit !== "function" || !OperationKey.safeParse(idempotencyKey).success) {
    throw new AdmetosError("invalid_argument");
  }
  const receipt = { ...options.receipt };
  const untrusted = options.untrusted === undefined ? undefined : freezeJson(TaintLabel.parse(options.untrusted));
  const { log, signal, ensureLive, close } = await startHost<T, K | R>(app, {
    ...options, allow: [tool, receipt.tool], catalogCheck: options.catalogCheck ?? "individual",
  }, false, "recovery");
  try {
    return await log.resume<K, R>(tool, input as InputOf<T[K]>, {
      signal, durationMs, traceparent, receipt, untrusted, expectedVersion, idempotencyKey,
      permit(request) {
        ensureLive();
        if (request.action.environment === "production") return false;
        const decision = permit(request);
        ensureLive();
        return decision;
      },
    });
  } finally {
    close();
  }
}

async function startTurn<T extends ToolDefinitions, K extends AgentTool<T>>(
  app: Application<T>, options: AgentTurnOptions<K>, brief?: CheckedBrief,
): Promise<{ turn: AgentTurn<T, K>; signal: AbortSignal; context?: ModelTurn<K>["context"] }> {
  const { orgId, agentId, issuer, permit, traceparent } = options;
  if (typeof permit !== "function") throw new AdmetosError("invalid_argument");
  const maximum = boundedInteger(options.maxCalls, 100);
  const mandate = options.mandate === undefined ? undefined : MandateId.parse(options.mandate);
  let source: BriefSource | undefined;
  if (brief && maximum < 2) throw new AdmetosError("invalid_argument");
  let label = options.untrusted === undefined ? undefined : freezeJson(TaintLabel.parse(options.untrusted));
  const { catalog, names, client, log, signal, ended, ensureLive, close } = await startHost(app, options, !!brief);
  let used = 0, busy = false;

  async function run<R>(last: boolean, work: () => Promise<R>): Promise<R> {
    ensureLive();
    if (busy) throw new AdmetosError("conflict");
    if (used >= maximum) throw new AdmetosError("capacity_exhausted");
    used++;
    busy = true;
    try {
      return await work();
    } catch (error) {
      close();
      throw error;
    } finally {
      busy = false;
      if (last || used >= maximum) close();
    }
  }

  async function review(
    name: string, input: unknown, intent?: { expectedVersion: number; idempotencyKey: string }, readKey?: string,
  ): Promise<AgentReview> {
    const spec = names.has(name) && app.tools[name];
    if (!spec || spec.policy.effect !== (intent ? "write" : "read")) throw new AdmetosError("forbidden");
    const args = validateShape(spec.input, input);
    if (!args || (readKey !== undefined && spec.keyArgument && args[spec.keyArgument] !== readKey)) {
      throw new AdmetosError("invalid_argument");
    }
    const declared = app.manifest.mcp.tools.find((item) => item.name === name)!;
    const action = await toolAction(app.manifest.id, name, declared, args);
    // toolAction also maps an invalid or absent declared environment
    // argument to production. A mandate cannot override this rule.
    if (action.effect !== "read" && action.environment === "production") throw new AdmetosError("forbidden");
    const target = action.target && parseUrn(action.target);
    if (declared.target && (!target || !app.manifest.objects.some((o) => o.kind === target.kind))) {
      throw new AdmetosError("invalid_argument");
    }
    const expected = intent && await expectCommit(app, name, args as InputOf<T[string]>, {
      orgId, principal: { kind: "agent", id: agentId }, ...intent,
    });
    ensureLive();
    const request = freezeJson({
      orgId, agentId, input: args, action, untrusted: label, mandate, expected, operation: intent?.idempotencyKey ?? readKey,
      ...(source ? { brief: source } : {}),
    });
    if (permit(request) !== true) throw new AdmetosError("forbidden");
    ensureLive();
    return request;
  }

  function remember(next?: TaintLabel) {
    if (next && (!label || Date.parse(next.since) > Date.parse(label.since))) label = freezeJson(TaintLabel.parse(next));
  }

  const turn = Object.freeze<AgentTurn<T, K>>({
    catalog, close,
    status: () => ({
      phase: ended() ? "closed" : busy ? "busy" : "open",
      remaining: ended() ? 0 : maximum - used, untrusted: label,
    }),
    read<N extends K & Reader<T>>(name: N, input: InputOf<T[N]>, binding?: AgentReadBinding<OutputOf<T[N]>>) {
      return run(false, async () => {
        const { idempotencyKey, accept } = binding ?? {};
        if (binding !== undefined && (typeof accept !== "function" || !OperationKey.safeParse(idempotencyKey).success)) {
          throw new AdmetosError("invalid_argument");
        }
        const request = await review(name, input, undefined, idempotencyKey);
        // review() checked the selected name and effect. Narrow that one entry for the gateway overload.
        type ReadContract = Record<string, ToolDefinition & { policy: { effect: "read" } }>;
        const reviewed = app as Application<ReadContract>;
        const result = await client.call<ReadContract, string>(reviewed, name, request.input, {
          signal, traceparent, mandate, untrusted: label, idempotencyKey,
        });
        // Even if an older gateway omitted its label, retain an untrusted read locally.
        const supplied = result.untrusted;
        if (!supplied && result.kind === "result" && app.tools[name]!.policy.output !== "trusted") {
          remember({ app: app.manifest.id, tool: name, since: new Date().toISOString() });
        } else remember(supplied);
        if (result.kind !== "result") close();
        else if (accept) {
          if (ended()) throw new AdmetosError("aborted", true);
          let accepted = false;
          try {
            accepted = accept(request, freezeJson(result.value) as OutputOf<T[N]>) === true;
          } catch {
            // A host comparison must never expose raw product fields in its error.
          }
          if (!accepted) throw new AdmetosError("invalid_response", true);
          if (ended()) throw new AdmetosError("aborted", true);
        }
        return { ...result, untrusted: label } as ToolOutcome<OutputOf<T[N]>>;
      });
    },
    submit<N extends K & Writer<T>>(name: N, input: InputOf<T[N]>, intent: { expectedVersion: number; idempotencyKey: string }) {
      return run(true, async () => {
        if (!OperationKey.safeParse(intent?.idempotencyKey).success) throw new AdmetosError("invalid_argument");
        const fixed = { idempotencyKey: intent.idempotencyKey, expectedVersion: intent.expectedVersion };
        const { input: args } = await review(name, input, fixed);
        const submission = await log.submit(name, args as InputOf<T[N]>, { ...fixed, signal, traceparent, mandate, untrusted: label });
        if (submission.kind !== "conflict") remember(submission.attempt.untrusted);
        if (submission.kind === "attempted") remember(submission.outcome.untrusted);
        return submission;
      });
    },
  });
  if (!brief) return { turn, signal };
  const context = await run(false, async () => {
    const before = Date.now();
    const result = await workspaceGraph(client, { issuer }).brief(brief.urn, { signal, traceparent });
    const projected = projectBrief(brief, result, before);
    ensureLive();
    remember(result.untrusted);
    source = projected.source;
    return projected.context;
  });
  return { turn, signal, context };
}
