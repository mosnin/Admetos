import type { Gateway, ToolOutcome } from "@admetos/sdk/gateway";
import { commitLog, compareReceipt, type Attempt, type CommitScope, type RecordReceipt } from "@admetos/sdk/records";
import type { AtomicStore } from "@admetos/sdk/storage";
import { notes } from "./contract.js";

/** Derive from the trusted session for this gateway. Bind the caller's private log across restarts. */
export type Caller = Pick<CommitScope, "orgId" | "principal"> & { store: AtomicStore };

async function observe(client: Gateway, attempt: Attempt, requestId: string, saved?: ToolOutcome<RecordReceipt>) {
  // Observe the original attempt. Never repeat a write or resume a held call automatically.
  const { expected, untrusted } = attempt;
  const check = await client.call(notes, "receipt", { urn: expected.subject, requestId }, { untrusted });
  const evidence = check.kind === "result" ? compareReceipt(expected, check.value.receipt) : undefined;
  return { kind: "reconciliation" as const, saved, check, attempt, evidence };
}

/** Safe after restarting. A missing receipt can mean a pending call, lost access or a lost request. */
export async function recoverNote(client: Gateway, caller: Caller, urn: string, requestId: string) {
  const attempt = commitLog(notes, { ...caller, client }).lookup(urn, requestId);
  return attempt ? observe(client, attempt, requestId) : { kind: "unknown" as const };
}

/** An agent and a person use the same contract with their own gateway tokens. */
export async function saveNote(client: Gateway, caller: Caller, urn: string, text: string, requestId: string) {
  const log = commitLog(notes, { ...caller, client });
  const prior = log.lookup(urn, requestId);
  let version, untrusted;
  if (prior) {
    version = prior.expected.version - 1;
    untrusted = prior.untrusted;
  } else {
    const read = await client.call(notes, "get", { urn });
    if (read.kind !== "result") return read;
    version = read.value.version;
    untrusted = read.untrusted;
  }
  const input = { urn, version, value: { text }, requestId };
  const submitted = await log.submit("save", input, { expectedVersion: version, untrusted });
  if (submitted.kind === "observe") return observe(client, submitted.attempt, requestId);
  if (submitted.kind !== "attempted") return submitted;
  const { outcome, attempt } = submitted;
  if (outcome.kind === "indeterminate") return observe(client, attempt, requestId, outcome);
  return outcome;
}
