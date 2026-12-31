import * as z from "zod";
import {
  OperationKey, RecordHold, RecordReceipt, TaintLabel, canonicalJson, recordHoldBinding,
  toolAction, type PolicyAction,
} from "@admetos/contracts";
import type { Attempt, ReceiptTool } from "./attempts.js";
import {
  freezeJson, validateShape, type Application, type InputOf, type OutputOf, type ToolDefinition, type ToolDefinitions,
} from "./definition.js";
import type { Gateway } from "./gateway.js";
import { compareReceipt, expectCommit, type CommitScope, type ExpectedCommit } from "./receipts.js";
import { AdmetosError, boundedInteger, type CallOptions } from "./transport.js";

export type ReceiptReader<T extends ToolDefinitions> = {
  [K in keyof T & string]: T[K] extends { policy: { effect: "read" } }
    ? OutputOf<T[K]> extends { receipt: RecordReceipt | null } ? K : never : never
}[keyof T & string];

export interface ContinuationReview {
  /** All fields are reconstructed in the host. A model has no continuation method. */
  readonly expected: ExpectedCommit;
  readonly input: Readonly<Record<string, unknown>>;
  readonly action: PolicyAction;
  readonly operation: string;
  readonly hold: RecordHold;
  /** The label the original host supplied with the proposed change, if any. */
  readonly proposalLabel?: TaintLabel;
  /** Most recent label in the caller's chain, including any receipt read. */
  readonly untrusted?: TaintLabel;
}

export interface ContinueOptions<T extends ToolDefinitions, R extends ReceiptReader<T>>
  extends CallOptions, Pick<CommitScope, "expectedVersion" | "idempotencyKey"> {
  /** Total budget across observation, review and continuation. Per-request timeouts still apply. */
  readonly durationMs?: number;
  /** The SDK supplies just the target and original operation. */
  readonly receipt: { readonly tool: R; readonly keyArgument: keyof InputOf<T[R]> & string };
  /** Trusted host code. A current, explicit decision about this exact change. */
  permit(request: ContinuationReview): boolean;
  /** Additional untrusted input already held by this host. */
  readonly untrusted?: TaintLabel;
}

export type HoldInspection =
  | { kind: "unknown" }
  | { kind: "observe"; attempt: Attempt }
  | { kind: "held"; attempt: Attempt; hold: RecordHold }
  | { kind: "discrepancy"; attempt: Attempt; reason: "binding" };

export type Continuation = HoldInspection
  | { kind: "conflict" }
  | { kind: "discrepancy"; attempt: Attempt; reason: "invalid" | "mismatch" }
  | { kind: "blocked"; attempt: Attempt; reason: "receipt" | "expired" | "declined" | "legacy" }
  | { kind: "indeterminate"; attempt: Attempt }
  | { kind: "confirmed"; attempt: Attempt; via: "receipt" | "resume"; receipt: RecordReceipt };

interface CallerLog extends Pick<CommitScope, "orgId" | "principal"> {
  client: Gateway;
  lookup(subject: string, operation: string): Attempt | null;
  claim(attempt: Attempt, operation: string): Attempt | null;
  remember(attempt: Attempt, operation: string, label: TaintLabel): Attempt;
}

function later(a?: TaintLabel, b?: TaintLabel): TaintLabel | undefined {
  return b && (!a || Date.parse(b.since) > Date.parse(a.since)) ? freezeJson(TaintLabel.parse(b)) : a;
}

export function continuations<T extends ToolDefinitions>(app: Application<T>, log: CallerLog) {
  const { orgId, principal, client, lookup } = log;

  async function inspect(subject: string, operation: string, options: CallOptions = {}): Promise<HoldInspection> {
    const prior = lookup(subject, operation);
    if (!prior) return { kind: "unknown" };
    if (!prior.approval) return { kind: "observe", attempt: prior };
    if (!client.recordHold) throw new AdmetosError("unavailable");
    const state = RecordHold.safeParse(await client.recordHold(prior.approval, options));
    if (!state.success) throw new AdmetosError("invalid_response");
    const hold = freezeJson(state.data);
    const { tool, argumentsHash } = prior.expected;
    if (hold.id !== prior.approval || (prior.attemptVersion === 2 && prior.approvalExpiresAt !== hold.expiresAt) ||
        hold.binding !== await recordHoldBinding({
      id: prior.approval, expiresAt: hold.expiresAt, orgId, principal, subject, tool, argumentsHash, idempotencyKey: operation,
    })) return { kind: "discrepancy", attempt: prior, reason: "binding" };
    const current = lookup(subject, operation);
    if (!current || current.approval !== prior.approval || current.approvalExpiresAt !== prior.approvalExpiresAt ||
        canonicalJson(current.expected) !== canonicalJson(prior.expected)) return { kind: "unknown" };
    return { kind: "held", attempt: current, hold };
  }

  /**
   * One explicit host request, never a polling loop. Read the receipt first.
   * Only a matching, ready hold may reach review and the atomic claim. Once
   * claimed, every later invocation can observe evidence but cannot send.
   */
  async function resume<K extends ReceiptTool<T>, R extends ReceiptReader<T>>(
    name: K, input: InputOf<T[K]>, options: ContinueOptions<T, R>,
  ): Promise<Continuation> {
    const { receipt, permit, expectedVersion, traceparent, timeoutMs, signal: parent } = options;
    const start = Date.now(), duration = boundedInteger(options.durationMs ?? 30_000, 120_000);
    const deadline = AbortSignal.timeout(duration);
    const signal = parent ? AbortSignal.any([parent, deadline]) : deadline;
    const live = () => {
      if (parent?.aborted) throw new AdmetosError("aborted");
      if (deadline.aborted || Date.now() < start || Date.now() >= start + duration) throw new AdmetosError("deadline_exceeded");
    };
    live();
    const writer = Object.hasOwn(app.tools, name) && app.tools[name];
    const { tool, keyArgument } = receipt ?? {};
    const reader = Object.hasOwn(app.tools, tool) && app.tools[tool];
    if (!writer || writer.policy.effect !== "write" || !writer.policy.target ||
        writer.policy.irreversible || writer.policy.credential ||
        canonicalJson(z.toJSONSchema(writer.output)) !== canonicalJson(z.toJSONSchema(RecordReceipt)) ||
        !reader || reader.policy.effect !== "read" || !reader.policy.target || reader.policy.credential ||
        reader.policy.irreversible || (principal.kind === "agent" && !reader.agents) ||
        typeof keyArgument !== "string" || keyArgument === reader.policy.target.argument ||
        !Object.hasOwn(reader.input.shape, keyArgument) || typeof permit !== "function") {
      throw new AdmetosError("invalid_argument");
    }
    const args = validateShape(writer.input, input);
    if (!args) throw new AdmetosError("invalid_argument");
    const key = OperationKey.safeParse(options.idempotencyKey ?? (writer.keyArgument && args[writer.keyArgument])).data;
    if (!key) throw new AdmetosError("invalid_argument");
    const supplied = options.untrusted === undefined ? undefined : freezeJson(TaintLabel.parse(options.untrusted));
    const expected = await expectCommit(app, name, args as InputOf<T[K]>, { orgId, principal, expectedVersion, idempotencyKey: key });
    const { subject } = expected;
    const prior = lookup(subject, key);
    if (!prior) return { kind: "unknown" };
    if (canonicalJson(expected) !== canonicalJson(prior.expected)) return { kind: "conflict" };
    const query = validateShape(reader.input, { [reader.policy.target.argument]: subject, [keyArgument]: key });
    if (!query) throw new AdmetosError("invalid_argument");
    const labels = later(prior.untrusted, supplied);
    const opts = { signal, traceparent, timeoutMs };
    live();
    // The selected entry was checked above. Narrow the effect for the gateway overload.
    type Reads = Record<string, ToolDefinition & { policy: { effect: "read" } }>;
    const result = await client.call<Reads, string>(app as Application<Reads>, tool, query, { ...opts, untrusted: labels });
    const fromRead = result.untrusted ?? (result.kind === "result" && reader.policy.output !== "trusted"
      ? { since: new Date().toISOString(), app: app.manifest.id, tool } : undefined);
    const next = later(labels, fromRead);
    let attempt = next && next !== prior.untrusted ? log.remember(prior, key, next) : prior;
    if (result.kind !== "result") return { kind: "blocked", attempt, reason: "receipt" };
    const data = validateShape(reader.output, result.value);
    const found = compareReceipt(expected, data?.receipt);
    if (found.kind === "match") return { kind: "confirmed", attempt, via: "receipt", receipt: found.receipt };
    if (found.kind !== "missing") return { kind: "discrepancy", attempt, reason: found.kind };
    if (!attempt.approval || attempt.continuation) return { kind: "observe", attempt };
    if (attempt.attemptVersion !== 2) return { kind: "blocked", attempt, reason: "legacy" };

    live();
    const seen = await inspect(subject, key, opts);
    if (seen.kind !== "held") return seen;
    const { hold } = seen;
    attempt = seen.attempt;
    if (attempt.attemptVersion !== 2 || attempt.approval !== prior.approval || attempt.continuation) return { kind: "observe", attempt };
    if (hold.status !== "approved") return seen;
    const declaration = app.manifest.mcp.tools.find((item) => item.name === name)!;
    const action = await toolAction(app.manifest.id, name, declaration, args);
    const expires = Date.parse(hold.expiresAt);
    live();
    if (Date.now() >= expires) return { kind: "blocked", attempt, reason: "expired" };
    if (permit(freezeJson({
      input: args, action, operation: key, expected, hold, proposalLabel: attempt.proposalLabel, untrusted: attempt.untrusted,
    })) !== true) {
      return { kind: "blocked", attempt, reason: "declined" };
    }
    live();
    if (Date.now() >= expires) return { kind: "blocked", attempt, reason: "expired" };
    const claimed = log.claim(attempt, key);
    if (!claimed) {
      const current = lookup(subject, key);
      return current ? { kind: "observe", attempt: current } : { kind: "unknown" };
    }

    // A stop here or a lost reply is deliberately never retried. The durable
    // caller claim is independent of the gateway's own waitpoint.
    attempt = claimed;
    try {
      live();
      if (Date.now() >= expires) return { kind: "blocked", attempt, reason: "expired" };
      const outcome = await client.resume(hold.id, opts);
      const label = outcome.kind === "approval" ? undefined : outcome.untrusted;
      if (label) attempt = log.remember(attempt, key, label);
      // Only a validated matching receipt can confirm a change. Discard
      // opaque content, including status-shaped app answers and errors.
      if (outcome.kind === "result") {
        const evidence = compareReceipt(expected, outcome.value);
        if (evidence.kind === "match") return { kind: "confirmed", via: "resume", attempt, receipt: evidence.receipt };
        return { kind: "discrepancy", attempt, reason: evidence.kind === "missing" ? "invalid" : evidence.kind };
      }
    } catch {
      // Do not expose a provider error or infer whether the app was reached.
    }
    return { kind: "indeterminate", attempt };
  }
  return { inspect, resume };
}
