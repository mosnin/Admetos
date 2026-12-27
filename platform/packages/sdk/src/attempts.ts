import * as z from "zod";
import { ApprovalHandle, OperationKey, RecordReceipt, TaintLabel, canonicalJson, parseUrn } from "@admetos/contracts";
import { freezeJson, validateShape, type Application, type InputOf, type OutputOf, type ToolDefinitions } from "./definition.js";
import { continuations } from "./continuations.js";
import { personReceipts } from "./erasure.js";
import type { Gateway, InvokeOptions, ToolOutcome } from "./gateway.js";
import { Expected, compareReceipt, expectCommit, type CommitScope, type ReceiptComparison } from "./receipts.js";
import { storeKey, type AtomicStore, type StoreReader } from "./storage.js";
import { AdmetosError } from "./transport.js";

const Original = z.strictObject({
  attemptVersion: z.literal(1), expected: Expected,
  untrusted: TaintLabel.optional(), approval: ApprovalHandle.optional(),
  approvalExpiresAt: z.never().optional(), continuation: z.never().optional(),
});
const Held = Original.extend({
  attemptVersion: z.literal(2), approval: ApprovalHandle, approvalExpiresAt: z.string().datetime(),
  /** Preserve the source of the submitted edit even if a later read advances the live label. */
  proposalLabel: TaintLabel.optional(),
  /** A local continuation may have been sent. Never clear this marker. */
  continuation: z.literal("claimed").optional(),
});
const Entry = z.discriminatedUnion("attemptVersion", [Original, Held]);
export type Attempt = z.infer<typeof Entry>;

export interface CommitLogOptions extends Pick<CommitScope, "orgId" | "principal"> {
  /** Private transaction store for this caller's attempted writes, shared across restarts. */
  store: AtomicStore;
  /** The same caller in the same workspace, authenticated on every request. */
  client: Gateway;
}

export interface SubmitOptions extends InvokeOptions {
  expectedVersion: number;
}

export type Submission =
  | { kind: "conflict" }
  | { kind: "observe"; attempt: Attempt }
  | { kind: "discrepancy"; attempt: Attempt; evidence: Exclude<ReceiptComparison, { kind: "match" }> }
  | { kind: "attempted"; attempt: Attempt; outcome: ToolOutcome<RecordReceipt> };

export type ReceiptTool<T extends ToolDefinitions> = {
  [K in keyof T & string]: OutputOf<T[K]> extends RecordReceipt ? K : never
}[keyof T & string];

/**
 * Claim a record request before the gateway call. A repeated request can only
 * observe the original, even when the first process died BEFORE dispatch.
 * A caller's log records intentions. It cannot serve as proof of execution,
 * authorize a read, approve a call or refresh session credentials.
 */
export function commitLog<T extends ToolDefinitions>(app: Application<T>, options: CommitLogOptions) {
  const { store, client } = options;
  const orgId = Expected.shape.orgId.parse(options.orgId);
  const principal = Expected.shape.principal.parse(options.principal);
  const appId = app.manifest.id;
  const schedule = principal.kind === "person" ? { queue: personReceipts(appId, orgId, principal.id), at: 0 } : undefined;
  const keyOf = (subject: string, operation: string) => {
    const target = parseUrn(subject);
    if (!target || target.app !== appId || !app.manifest.objects.some((o) => o.kind === target.kind) ||
        !OperationKey.safeParse(operation).success) throw new AdmetosError("invalid_argument");
    return storeKey("attempt", orgId, subject, principal.kind, principal.id, operation);
  };

  function prior(tx: StoreReader, subject: string, key: string): Attempt | null {
    const raw = tx.get(key);
    if (raw === undefined) return null;
    const attempt = Entry.parse(JSON.parse(raw));
    const e = attempt.expected;
    if (e.orgId !== orgId || e.subject !== subject || e.principal.id !== principal.id ||
        e.principal.kind !== principal.kind) throw new Error("Inconsistent attempt scope");
    return freezeJson(attempt);
  }

  function lookup(subject: string, operation: string): Attempt | null {
    return store.transaction((tx) => prior(tx, subject, keyOf(subject, operation)));
  }

  async function submit<K extends ReceiptTool<T>>(
    tool: K, input: InputOf<T[K]>, opts: SubmitOptions,
  ): Promise<Submission> {
    const spec = Object.hasOwn(app.tools, tool) ? app.tools[tool] : undefined;
    const args = spec && validateShape(spec.input, input);
    if (!spec || !args) throw new AdmetosError("invalid_argument");
    const keyArg = spec.keyArgument ? args[spec.keyArgument] : undefined;
    const operation = OperationKey.safeParse(opts.idempotencyKey ?? keyArg).data;
    if (!operation) throw new AdmetosError("invalid_argument");
    const { signal, traceparent, timeoutMs, mandate, expectedVersion } = opts;
    const untrusted = opts.untrusted && TaintLabel.parse(opts.untrusted);
    const expected = await expectCommit(app, tool, args as InputOf<T[K]>, {
      principal, orgId, expectedVersion, idempotencyKey: operation,
    });
    const { subject } = expected;
    const key = keyOf(subject, operation);
    const attempt = freezeJson(Entry.parse({ attemptVersion: 1, expected, untrusted }));
    if (signal?.aborted) throw new AdmetosError("aborted");
    const previous = store.transaction((tx) => {
      const existing = prior(tx, subject, key);
      if (!existing) tx.put(key, JSON.stringify(attempt), schedule);
      return existing;
    });
    if (previous) return canonicalJson(previous.expected) === canonicalJson(expected)
      ? { kind: "observe", attempt: previous } : { kind: "conflict" };

    // Even a thrown exception leaves the claim in place. Never retry for the caller.
    const call = { signal, traceparent, timeoutMs, mandate, untrusted, idempotencyKey: operation };
    const result = await client.call(app as Application, tool, args, call);
    const approval = result.kind === "pending_approval" ? result.pending.approval : undefined;
    const latest = result.untrusted && (!untrusted || Date.parse(result.untrusted.since) > Date.parse(untrusted.since))
      ? result.untrusted : untrusted;
    let saved: Attempt = attempt;
    if (approval || latest !== untrusted) {
      saved = freezeJson(Entry.parse({
        ...attempt, untrusted: latest,
        ...(approval ? { attemptVersion: 2, approval: approval.id, approvalExpiresAt: approval.expiresAt, proposalLabel: untrusted } : {}),
      }));
      // Erasure may have removed the local log while the call was in flight.
      // A lost follow-up write must never change a known result into a safe refusal.
      try {
        store.transaction((tx) => {
          const held = prior(tx, subject, key);
          if (held && !held.approval && !held.continuation && canonicalJson(held.expected) === canonicalJson(expected)) {
            tx.put(key, JSON.stringify(saved), schedule);
          }
        });
      } catch {
        return { kind: "attempted", attempt, outcome: { kind: "indeterminate", reason: "unavailable", untrusted: latest } };
      }
    }
    if (result.kind !== "result") return { kind: "attempted", attempt: saved, outcome: result };
    const evidence = compareReceipt(expected, result.value);
    if (evidence.kind !== "match") return { kind: "discrepancy", attempt: saved, evidence };
    return { kind: "attempted", attempt: saved, outcome: { ...result, value: evidence.receipt } };
  }

  function claim(attempt: Attempt, operation: string): Attempt | null {
    const { subject } = attempt.expected;
    const key = keyOf(subject, operation);
    return store.transaction((tx) => {
      const current = prior(tx, subject, key);
      // A simultaneous label change requires a fresh review as well.
      if (current?.attemptVersion !== 2 || current.continuation || JSON.stringify(current) !== JSON.stringify(attempt)) return null;
      const claimed = freezeJson(Entry.parse({ ...current, continuation: "claimed" }));
      tx.put(key, JSON.stringify(claimed), schedule);
      return claimed;
    });
  }

  function remember(attempt: Attempt, operation: string, label: TaintLabel): Attempt {
    const { subject } = attempt.expected;
    const key = keyOf(subject, operation);
    return store.transaction((tx) => {
      const current = prior(tx, subject, key);
      if (!current || current.approval !== attempt.approval ||
          canonicalJson(current.expected) !== canonicalJson(attempt.expected)) {
        // Never recreate an erased attempt, including its secondary index.
        return freezeJson(Entry.parse({ ...attempt, untrusted: label }));
      }
      if (current.untrusted && Date.parse(current.untrusted.since) >= Date.parse(label.since)) return current;
      const updated = freezeJson(Entry.parse({ ...current, untrusted: label }));
      tx.put(key, JSON.stringify(updated), schedule);
      return updated;
    });
  }

  return { lookup, submit, ...continuations(app, { orgId, principal, client, lookup, claim, remember }) };
}
