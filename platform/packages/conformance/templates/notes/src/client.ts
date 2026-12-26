import type { Gateway } from "@admetos/sdk/gateway";
import { compareReceipt, expectCommit, type CommitScope } from "@admetos/sdk/records";
import { notes } from "./contract.js";

/** The host gets this from its trusted session for this gateway, before calling the tool. */
export type Caller = Pick<CommitScope, "orgId" | "principal">;

/** An agent and a person use the same contract with their own gateway tokens. */
export async function saveNote(client: Gateway, caller: Caller, urn: string, text: string, requestId: string) {
  const read = await client.call(notes, "get", { urn });
  if (read.kind !== "result") return read;
  const input = { urn, version: read.value.version, value: { text }, requestId };
  const expected = await expectCommit(notes, "save", input, { ...caller, expectedVersion: input.version });
  // In a durable workflow save 'expected' and requestId before sending.
  const saved = await client.call(notes, "save", input, { untrusted: read.untrusted });
  if (saved.kind === "result") {
    const evidence = compareReceipt(expected, saved.value);
    if (evidence.kind !== "match") return { kind: "discrepancy" as const, evidence, untrusted: saved.untrusted };
    return saved;
  }
  if (saved.kind !== "indeterminate") return saved;
  // Only a read follows uncertainty. An absent receipt is inconclusive.
  const check = await client.call(notes, "receipt", { urn, requestId }, { untrusted: read.untrusted });
  const evidence = check.kind === "result" ? compareReceipt(expected, check.value.receipt) : undefined;
  return { kind: "reconciliation" as const, saved, check, expected, evidence };
}
